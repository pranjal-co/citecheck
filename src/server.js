import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CiteCheckStore } from './retriever.js';
import { generateAnswer } from './generator.js';
import { verifyAnswerClaims } from './verifier.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function loadEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnv();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export function createCiteCheckServer({ dbPath } = {}) {
  const resolvedDb = dbPath || path.resolve(ROOT_DIR, process.env.DB_PATH || './data/citecheck.db');
  const minConfidence = Number(process.env.MIN_CONFIDENCE_THRESHOLD || 0.24);
  const store = new CiteCheckStore(resolvedDb);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (!pathname.startsWith('/api/')) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const fullPath = path.resolve(PUBLIC_DIR, rel);
        if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
          return sendJson(res, 404, { error: 'Not found' });
        }
        res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(fullPath)] || 'text/plain' });
        return fs.createReadStream(fullPath).pipe(res);
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { status: 'ok', service: 'citecheck' });
      }

      if (req.method === 'GET' && pathname === '/api/docs') {
        return sendJson(res, 200, { docs: store.listDocuments() });
      }

      if (req.method === 'POST' && pathname === '/api/docs') {
        const { title, content } = await readJson(req);
        if (!title || !content || String(content).trim().length < 20) {
          return sendJson(res, 400, { error: 'Title and content (min 20 chars) are required' });
        }
        const doc = store.addDocument(title, content);
        return sendJson(res, 201, { doc });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/docs/')) {
        const docId = pathname.split('/').pop();
        const deleted = store.deleteDocument(docId);
        return deleted
          ? sendJson(res, 200, { deleted: true })
          : sendJson(res, 404, { error: 'Document not found' });
      }

      if (req.method === 'POST' && pathname === '/api/ask') {
        const start = performance.now();
        const { query, topK = 4, simulateHallucination = false, customAnswer = null } = await readJson(req);
        const cleanQuery = String(query || '').trim();
        if (!cleanQuery) {
          return sendJson(res, 400, { error: 'Query is required' });
        }

        const sources = store.retrieveTopK(cleanQuery, Math.min(Math.max(Number(topK) || 4, 1), 8));

        let gen;
        if (customAnswer) {
          gen = { refused: false, providerUsed: 'custom-answer', answer: String(customAnswer) };
        } else {
          gen = await generateAnswer({
            query: cleanQuery,
            chunks: sources,
            minConfidence,
            simulateHallucination: Boolean(simulateHallucination),
          });
        }

        const verification = gen.refused
          ? { groundednessScore: 0, counts: { supported: 0, partial: 0, unsupported: 0, total: 0 }, claims: [] }
          : verifyAnswerClaims(gen.answer, sources);

        return sendJson(res, 200, {
          query: cleanQuery,
          refused: gen.refused,
          providerUsed: gen.providerUsed,
          answer: gen.answer,
          ...verification,
          sources,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        });
      }

      return sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });

  return { server, store };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3001);
  const { server } = createCiteCheckServer();
  server.listen(port, () => {
    console.log(`CiteCheck running at http://localhost:${port}`);
  });
}
