import { cosineSimilarity, embedText } from './retriever.js';

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'of', 'to', 'in',
  'for', 'with', 'as', 'by', 'are', 'was', 'were', 'be', 'been', 'this', 'that',
  'it', 'from', 'can', 'will', 'also', 'plus', 'per', 'each', 'all', 'up', 'into',
  'receive', 'receives', 'provided', 'additionally', 'company',
]);

export function splitSentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*•]\s*/, '').trim())
    .filter((s) => s.length >= 8);
}

/**
 * Extract numbers (normalized without commas) and technical codes (e.g. SEC-409, JWT_SECRET)
 * because numeric/code hallucinations are the #1 failure mode in RAG.
 */
function extractHardFacts(text) {
  const normalized = String(text || '').replace(/(\d),(\d)/g, '$1$2');
  const numbers = normalized.match(/\b\d+(?:\.\d+)?%?\b/g) || [];
  const codes = normalized.match(/\b[A-Z]{2,}[_-][A-Z0-9_-]+\b/g) || [];
  return [...new Set([...numbers, ...codes].map((x) => x.toLowerCase()))];
}

function extractContentWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\-_\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

/**
 * Sentence-Level Fact Verifier:
 * Checks every sentence in the generated answer against retrieved evidence chunks.
 * Labels each claim as SUPPORTED (green), PARTIAL (yellow), or UNSUPPORTED (red).
 */
export function verifyAnswerClaims(answerText, retrievedChunks) {
  const sentences = splitSentences(answerText);
  if (sentences.length === 0) {
    return {
      groundednessScore: 0,
      counts: { supported: 0, partial: 0, unsupported: 0, total: 0 },
      claims: [],
    };
  }

  // Pre-compute sentence candidates from all retrieved chunks
  const evidenceSentences = [];
  for (const chunk of retrievedChunks || []) {
    const chunkNorm = chunk.content.replace(/(\d),(\d)/g, '$1$2').toLowerCase();
    for (const srcSent of splitSentences(chunk.content)) {
      evidenceSentences.push({
        chunkId: chunk.chunkId,
        docId: chunk.docId,
        docTitle: chunk.docTitle,
        sectionTitle: chunk.sectionTitle,
        quote: srcSent,
        chunkNorm,
        quoteVec: embedText(srcSent),
        quoteWords: new Set(extractContentWords(srcSent)),
      });
    }
  }

  const claims = sentences.map((sentence, index) => {
    const hardFacts = extractHardFacts(sentence);
    const claimWords = extractContentWords(sentence);
    const claimVec = embedText(sentence);

    let bestMatch = null;
    let bestScore = -1;

    for (const ev of evidenceSentences) {
      const matchedWords = claimWords.filter((w) => ev.quoteWords.has(w)).length;
      const wordOverlap = claimWords.length > 0 ? matchedWords / claimWords.length : 0;
      const semantic = Math.max(0, cosineSimilarity(claimVec, ev.quoteVec));

      const missingFacts = hardFacts.filter((fact) => !ev.chunkNorm.includes(fact));
      const factPenalty = missingFacts.length > 0 ? 0.45 : 0;
      const combined = Math.max(0, wordOverlap * 0.5 + semantic * 0.5 - factPenalty);

      if (combined > bestScore) {
        bestScore = combined;
        bestMatch = {
          ev,
          wordOverlap,
          semantic,
          missingFacts,
        };
      }
    }

    if (!bestMatch) {
      return {
        index: index + 1,
        sentence,
        verdict: 'UNSUPPORTED',
        confidence: 0,
        reason: 'No retrieved source sentences available to verify this claim.',
        proofQuote: null,
        docTitle: null,
        sectionTitle: null,
        chunkId: null,
      };
    }

    const { ev, wordOverlap, semantic, missingFacts } = bestMatch;
    const confidence = Number(Math.min(1, wordOverlap * 0.55 + semantic * 0.45).toFixed(2));

    let verdict = 'UNSUPPORTED';
    let reason = '';

    if (missingFacts.length > 0) {
      verdict = 'UNSUPPORTED';
      reason = `Potential hallucination: numbers/codes [${missingFacts.join(', ')}] do not appear in retrieved sources.`;
    } else if (wordOverlap >= 0.45 || semantic >= 0.55) {
      verdict = 'SUPPORTED';
      reason = `Directly supported by ${ev.docTitle} (§ ${ev.sectionTitle}).`;
    } else if (wordOverlap >= 0.25 || semantic >= 0.35) {
      verdict = 'PARTIAL';
      reason = `Partially related to ${ev.docTitle}, but exact phrasing/details are not fully confirmed.`;
    } else {
      verdict = 'UNSUPPORTED';
      reason = 'Claim content is not grounded in any retrieved source chunk.';
    }

    return {
      index: index + 1,
      sentence,
      verdict,
      confidence,
      reason,
      proofQuote: verdict === 'UNSUPPORTED' ? null : ev.quote,
      docTitle: verdict === 'UNSUPPORTED' ? null : ev.docTitle,
      sectionTitle: verdict === 'UNSUPPORTED' ? null : ev.sectionTitle,
      chunkId: verdict === 'UNSUPPORTED' ? null : ev.chunkId,
    };
  });

  const supported = claims.filter((c) => c.verdict === 'SUPPORTED').length;
  const partial = claims.filter((c) => c.verdict === 'PARTIAL').length;
  const unsupported = claims.filter((c) => c.verdict === 'UNSUPPORTED').length;
  const total = claims.length;

  const groundednessScore = Number((((supported + 0.5 * partial) / total) * 100).toFixed(1));

  return {
    groundednessScore,
    counts: { supported, partial, unsupported, total },
    claims,
  };
}
