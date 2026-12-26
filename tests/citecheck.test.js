import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createCiteCheckServer } from '../src/server.js';
import { verifyAnswerClaims } from '../src/verifier.js';

let server;
let baseUrl;

async function req(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

describe('CiteCheck RAG & Hallucination Verifier', () => {
  before(async () => {
    const app = createCiteCheckServer({ dbPath: ':memory:' });
    server = app.server;
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
  });

  it('seeds sample docs and lists them via GET /api/docs', async () => {
    const res = await req('/api/docs');
    assert.equal(res.status, 200);
    assert.equal(res.data.docs.length, 4);
  });

  it('returns SUPPORTED claims with high groundedness for factual queries', async () => {
    const res = await req('/api/ask', {
      method: 'POST',
      body: { query: 'What are the annual paid leave days and health insurance coverage?' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.refused, false);
    assert.ok(res.data.groundednessScore >= 80);
    assert.ok(res.data.counts.supported >= 1);
    assert.equal(res.data.counts.unsupported, 0);
  });

  it('flags injected hallucination as UNSUPPORTED in red', async () => {
    const res = await req('/api/ask', {
      method: 'POST',
      body: {
        query: 'What are the annual paid leave days?',
        simulateHallucination: true,
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.refused, false);
    assert.ok(res.data.counts.unsupported >= 1);
    assert.ok(res.data.groundednessScore < 100);
    const flagged = res.data.claims.find((c) => c.verdict === 'UNSUPPORTED');
    assert.ok(flagged);
    assert.match(flagged.sentence, /50,000/);
  });

  it('catches subtle numeric hallucinations directly in verifier', () => {
    const chunks = [
      {
        chunkId: 'c1',
        docId: 'd1',
        docTitle: 'HR Policy',
        sectionTitle: 'Leave',
        content: 'Full-time employees receive 22 days of annual paid leave.',
      },
    ];
    const check = verifyAnswerClaims(
      'Full-time employees receive 22 days of annual paid leave. Unused leave up to 45 days is paid out.',
      chunks
    );
    assert.equal(check.claims[0].verdict, 'SUPPORTED');
    assert.equal(check.claims[1].verdict, 'UNSUPPORTED');
    assert.match(check.claims[1].reason, /45/);
  });

  it('refuses out-of-scope questions instead of hallucinating', async () => {
    const res = await req('/api/ask', {
      method: 'POST',
      body: { query: 'What is the rocket launch schedule for Mars colonization?' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.refused, true);
    assert.equal(res.data.groundednessScore, 0);
  });

  it('allows indexing a new document and retrieving from it', async () => {
    const addRes = await req('/api/docs', {
      method: 'POST',
      body: {
        title: 'Remote Work Stipend',
        content: '# Home Office\nEmployees receive a one-time 25,000 INR home office desk setup stipend.',
      },
    });
    assert.equal(addRes.status, 201);

    const askRes = await req('/api/ask', {
      method: 'POST',
      body: { query: 'What is the home office desk setup stipend?' },
    });
    assert.equal(askRes.status, 200);
    assert.equal(askRes.data.refused, false);
    assert.match(askRes.data.answer, /25,000 INR/);
    assert.equal(askRes.data.counts.supported >= 1, true);
  });
});
