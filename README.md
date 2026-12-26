# CiteCheck — RAG Hallucination Detector & Sentence-Level Fact Verifier

**CiteCheck** is a lightweight, zero-dependency Retrieval-Augmented Generation (RAG) system built in **Node.js** that solves the #1 reliability flaw of RAG in production: **unverified hallucinations**.

Instead of blindly displaying an LLM's output, CiteCheck runs a **post-generation fact-verification pass**, checking every sentence against the retrieved evidence chunks and labeling each claim:
- `SUPPORTED` (Green) — Backed by an exact quote & matching numbers/codes
- `PARTIAL` (Yellow) — Topic aligns, but exact details aren't fully confirmed
- `UNSUPPORTED` (Red) — Potential hallucination (missing numbers, codes, or unsupported facts)

---

## Architecture (4 Focused Files)

```text
Browser UI (public/) ──► src/server.js (REST API)
                            ├── src/retriever.js (Chunker + SQLite FTS5 BM25 + 128-D Vectors + RRF)
                            ├── src/generator.js (Guardrail Refusal + Local / Gemini / OpenAI + Demo Toggle)
                            └── src/verifier.js  (Sentence Splitter + Numeric/Code Check + Groundedness %)
```

---

## Quick Start (Runs Immediately on Your Laptop)

**Prerequisites:** Node.js `>= 22.0.0` (uses built-in `node:sqlite`, `node:http`, `node:test` — zero `npm install` or Python required).

```bash
# 1. Start the app (auto-seeds 4 sample documents)
npm start

# 2. Open in browser
# http://localhost:3001
```

### Run Automated Tests
```bash
npm test
```

### Optional: Connect Gemini or OpenAI
Copy `.env.example` to `.env` and set `LLM_PROVIDER=gemini` with `GEMINI_API_KEY=...`. Even when using a cloud LLM, `src/verifier.js` still fact-checks every sentence before showing it to the user.
