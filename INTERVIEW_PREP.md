# CiteCheck — 5-Minute Interview Study Guide

## 1. File Map (Only 4 Backend Files!)
* `src/retriever.js` — Overlapping section-aware chunker (`chunkText`), deterministic 128-D vector embeddings (`embedText`), and **Hybrid Search** (`FTS5 BM25` + `Vector Cosine` merged via **RRF**).
* `src/generator.js` — Confidence guardrail (`< 0.24` refuses), answer synthesis (local extractive or Gemini/OpenAI), and `simulateHallucination` demo toggle.
* `src/verifier.js` — **Core differentiator**: splits the answer into sentences, extracts numbers/codes (`extractHardFacts`), compares each sentence against retrieved source sentences, and computes **Groundedness %**.
* `src/server.js` — Clean HTTP API (`/api/docs`, `/api/ask`, `/api/health`) serving `public/`.

---

## 2. Top 4 Interview Questions & Crisp Answers

1. **What problem does CiteCheck solve that basic RAG doesn't?**
   * Basic RAG stops right after the LLM generates an answer—so if the LLM invents a number (`"45 days"` instead of `"22 days"`) or adds outside facts, the user has no idea. CiteCheck adds a sentence-level verification layer that checks every claim against the retrieved chunks and computes a Groundedness Score.

2. **Why check numbers and codes explicitly in `src/verifier.js`?**
   * Semantic similarity alone is fooled by wrong numbers: *"Employees get 45 days of leave"* has very high cosine similarity to *"Employees get 22 days of leave"*. Extracting hard facts (numbers, percentages, codes like `SEC-409`) catches numeric hallucinations immediately.

3. **Why Hybrid Search (BM25 + Vector) instead of Vector-only?**
   * Vector search captures synonyms/meaning, while FTS5 BM25 catches exact terms and incident codes (`SEC-409`). Merging them with Reciprocal Rank Fusion (`1 / (60 + rank)`) boosts retrieval accuracy.

4. **How do you handle out-of-scope questions?**
   * If the top retrieved chunk's confidence is below `0.24`, `generateAnswer()` triggers the guardrail and refuses immediately without guessing.
