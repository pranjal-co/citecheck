import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const EMBEDDING_DIM = 128;

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'of', 'to', 'in',
  'for', 'with', 'as', 'by', 'are', 'was', 'were', 'be', 'been', 'this', 'that',
  'it', 'from', 'can', 'will', 'how', 'what', 'when', 'where', 'who', 'why', 'do',
  'does', 'did', 'about', 'our', 'we', 'you', 'they', 'their', 'my', 'me', 'into',
]);

function hashStr(str, seed = 2166136261) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic 128-D dense vector embedding (unigrams + bigrams + char 3-grams).
 */
export function embedText(text) {
  const vec = new Float32Array(EMBEDDING_DIM);
  const cleaned = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\-_.\s]/g, ' ')
    .trim();

  if (!cleaned) return Array.from(vec);

  const tokens = cleaned.split(/\s+/).filter((t) => t.length > 1 && !STOPWORDS.has(t));
  const active = tokens.length > 0 ? tokens : cleaned.split(/\s+/).filter(Boolean);

  const add = (feat, weight) => {
    const idx = hashStr(feat) % EMBEDDING_DIM;
    const sign = (hashStr(feat, 97) & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < active.length; i++) {
    const tok = active[i];
    add(`w:${tok}`, 1.6);
    if (tok.length > 4) add(`s:${tok.slice(0, 4)}`, 0.9);
    if (i < active.length - 1) add(`b:${tok}_${active[i + 1]}`, 1.4);

    const padded = `^${tok}$`;
    for (let j = 0; j <= padded.length - 3; j++) {
      add(`c:${padded.slice(j, j + 3)}`, 0.4);
    }
  }

  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < EMBEDDING_DIM; i++) vec[i] /= norm;
  }
  return Array.from(vec);
}

export function cosineSimilarity(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Split document into overlapping chunks while preserving Markdown # section titles.
 */
export function chunkText(text, { maxChars = 450, overlapChars = 80 } = {}) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let sectionTitle = 'Overview';
  let buf = [];

  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      if (buf.join('\n').trim()) {
        sections.push({ sectionTitle, body: buf.join('\n').trim() });
      }
      sectionTitle = heading[1].trim();
      buf = [];
    } else {
      buf.push(line);
    }
  }
  if (buf.join('\n').trim()) {
    sections.push({ sectionTitle, body: buf.join('\n').trim() });
  }

  const chunks = [];
  let idx = 0;
  for (const sec of sections) {
    const paras = sec.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let current = '';

    for (const para of paras) {
      if ((current + '\n\n' + para).trim().length <= maxChars) {
        current = current ? `${current}\n\n${para}` : para;
      } else {
        if (current) {
          chunks.push({ chunkIndex: idx++, sectionTitle: sec.sectionTitle, content: current });
          const tail = current.slice(-overlapChars).trim();
          current = tail ? `${tail}\n\n${para}` : para;
        } else {
          current = para;
        }
        while (current.length > maxChars) {
          let splitAt = current.lastIndexOf('. ', maxChars);
          if (splitAt < maxChars * 0.4) splitAt = current.lastIndexOf(' ', maxChars);
          if (splitAt <= 0) splitAt = maxChars;
          chunks.push({
            chunkIndex: idx++,
            sectionTitle: sec.sectionTitle,
            content: current.slice(0, splitAt + 1).trim(),
          });
          current = current.slice(Math.max(splitAt + 1 - overlapChars, 1)).trim();
        }
      }
    }
    if (current) {
      chunks.push({ chunkIndex: idx++, sectionTitle: sec.sectionTitle, content: current });
    }
  }
  return chunks;
}

function extractQueryTokens(query) {
  return String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\-_\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export const SAMPLE_DOCS = [
  {
    title: 'HR Leave & Benefits Policy 2026',
    content: `# Annual Paid Leave
Full-time employees receive 22 days of annual paid leave plus 10 public holidays per calendar year.
Unused earned leave up to 15 days can be carried forward to the next year.

# Health Insurance & Wellness
The company provides 7 Lakh INR family floater health insurance covering employee, spouse, children, and parents.
Annual preventive health checkups are reimbursed up to 3,500 INR per employee.`,
  },
  {
    title: 'Engineering API & Security Standards',
    content: `# Rate Limiting & Auth
All public REST APIs enforce a sliding-window rate limit of 100 requests per minute per IP address.
Authentication uses short-lived JWT access tokens expiring in 15 minutes paired with HTTP-only refresh cookies.

# Incident SEC-409 Protocol
If a signing secret leaks (code SEC-409), rotate JWT_SECRET within 15 minutes and revoke active Redis refresh tokens immediately.`,
  },
  {
    title: 'Campus Placement & Internship Guidelines',
    content: `# Eligibility Criteria
Students with a minimum CGPA of 7.5 and zero active backlogs are eligible for Tier-1 product drives.
Interns receive a monthly stipend of 35,000 INR paid on the last working day of each month.

# Pre-Placement Offer (PPO)
Interns who complete a 6-month internship with an Exceeds Expectations rating qualify for a full-time PPO at 12 LPA.`,
  },
  {
    title: 'Cloud SLA & Support Policy',
    content: `# Uptime Guarantee
Production API clusters guarantee 99.95% monthly uptime measured across all availability zones.
Severity-1 (P1) outages receive an engineering response within 15 minutes 24/7.`,
  },
];

export class CiteCheckStore {
  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        section_title TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_id UNINDEXED,
        doc_id UNINDEXED,
        content
      );
    `);

    if (this.listDocuments().length === 0) {
      for (const doc of SAMPLE_DOCS) {
        this.addDocument(doc.title, doc.content);
      }
    }
  }

  close() {
    this.db.close();
  }

  addDocument(title, content) {
    const docId = crypto.randomUUID();
    const pieces = chunkText(content);
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO documents (id, title, chunk_count, created_at) VALUES (?, ?, ?, ?)')
        .run(docId, String(title).trim(), pieces.length, now);

      const insChunk = this.db.prepare(
        'INSERT INTO chunks (id, doc_id, chunk_index, section_title, content, embedding_json) VALUES (?, ?, ?, ?, ?, ?)'
      );
      const insFts = this.db.prepare(
        'INSERT INTO chunks_fts (chunk_id, doc_id, content) VALUES (?, ?, ?)'
      );

      for (const p of pieces) {
        const chunkId = crypto.randomUUID();
        const vec = embedText(`${title}\n${p.sectionTitle}\n${p.content}`);
        insChunk.run(chunkId, docId, p.chunkIndex, p.sectionTitle, p.content, JSON.stringify(vec));
        insFts.run(chunkId, docId, p.content);
      }
      this.db.exec('COMMIT');
      return { id: docId, title, chunk_count: pieces.length, created_at: now };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listDocuments() {
    return this.db.prepare('SELECT * FROM documents ORDER BY created_at DESC').all();
  }

  deleteDocument(docId) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM chunks_fts WHERE doc_id = ?').run(docId);
      const info = this.db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
      this.db.exec('COMMIT');
      return info.changes > 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Hybrid Search: combines Dense Vector Cosine Similarity + FTS5 BM25 via RRF.
   */
  retrieveTopK(query, topK = 4) {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.doc_id, c.chunk_index, c.section_title, c.content, c.embedding_json, d.title AS doc_title
         FROM chunks c
         JOIN documents d ON d.id = c.doc_id`
      )
      .all();

    if (rows.length === 0) return [];

    const queryVec = embedText(query);
    const queryTokens = extractQueryTokens(query);
    const byId = new Map();

    const vectorList = rows.map((r) => {
      const vec = JSON.parse(r.embedding_json);
      const vectorScore = Math.max(0, cosineSimilarity(queryVec, vec));
      const item = {
        chunkId: r.id,
        docId: r.doc_id,
        docTitle: r.doc_title,
        sectionTitle: r.section_title,
        chunkIndex: r.chunk_index,
        content: r.content,
        vectorScore,
        bm25Score: 0,
        vectorRank: null,
        lexicalRank: null,
      };
      byId.set(r.id, item);
      return item;
    });

    vectorList.sort((a, b) => b.vectorScore - a.vectorScore);
    vectorList.forEach((it, i) => {
      it.vectorRank = i + 1;
    });

    if (queryTokens.length > 0) {
      const ftsQuery = queryTokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
      const ftsRows = this.db
        .prepare(
          `SELECT chunk_id, bm25(chunks_fts) AS raw_bm25
           FROM chunks_fts
           WHERE chunks_fts MATCH ?
           ORDER BY raw_bm25 ASC
           LIMIT 20`
        )
        .all(ftsQuery);

      ftsRows.forEach((r, i) => {
        const item = byId.get(r.chunk_id);
        if (!item) return;
        item.lexicalRank = i + 1;
        item.bm25Score = Number(Math.min(1, Math.max(0, -r.raw_bm25) / 8).toFixed(4));
      });
    }

    const K = 60;
    const merged = Array.from(byId.values()).map((item) => {
      const rrf = (item.vectorRank ? 1 / (K + item.vectorRank) : 0) +
                  (item.lexicalRank ? 1 / (K + item.lexicalRank) : 0);
      const haystack = `${item.docTitle} ${item.sectionTitle} ${item.content}`.toLowerCase();
      const hits = queryTokens.filter((t) => haystack.includes(t)).length;
      const coverage = queryTokens.length > 0 ? hits / queryTokens.length : 0;
      const confidence = Number((item.vectorScore * 0.5 + item.bm25Score * 0.25 + coverage * 0.25).toFixed(4));
      const hybridScore = Number((rrf * 30 + confidence * 0.5).toFixed(4));

      return {
        ...item,
        vectorScore: Number(item.vectorScore.toFixed(4)),
        rrfScore: Number(rrf.toFixed(5)),
        confidence,
        hybridScore,
      };
    });

    merged.sort((a, b) => b.hybridScore - a.hybridScore);
    return merged.slice(0, topK);
  }
}
