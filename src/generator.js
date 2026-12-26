function extractKeywords(query) {
  const stop = new Set([
    'what', 'which', 'where', 'when', 'who', 'how', 'why', 'the', 'is', 'are',
    'was', 'were', 'for', 'and', 'or', 'can', 'does', 'do', 'about', 'our', 'my',
    'tell', 'give', 'explain', 'show', 'list', 'please', 'with', 'from', 'that',
  ]);
  return String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\-_\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w));
}

function generateLocalDraft(query, chunks) {
  const keywords = extractKeywords(query);
  const candidates = [];

  for (const chunk of chunks) {
    const sentences = chunk.content
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.replace(/^[-*]\s*/, '').trim())
      .filter((s) => s.length >= 20);

    for (const s of sentences) {
      const lower = s.toLowerCase();
      let hits = 0;
      for (const kw of keywords) {
        if (lower.includes(kw)) hits += 1;
      }
      candidates.push({ sentence: s, score: hits * 2 + chunk.hybridScore });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const picked = [];
  for (const c of candidates) {
    if (seen.has(c.sentence)) continue;
    seen.add(c.sentence);
    picked.push(c.sentence.endsWith('.') ? c.sentence : `${c.sentence}.`);
    if (picked.length >= 3) break;
  }

  return picked.join(' ');
}

async function callGemini(query, chunks, model, apiKey) {
  const context = chunks
    .map((c, i) => `[Source ${i + 1}: ${c.docTitle} | ${c.sectionTitle}]\n${c.content}`)
    .join('\n\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text:
                `Answer the question concisely in 2 to 4 clear sentences using ONLY the context below.\n\n` +
                `Context:\n${context}\n\nQuestion: ${query}`,
            },
          ],
        },
      ],
      generationConfig: { temperature: 0.1, maxOutputTokens: 300 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini error ${res.status}`);
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
}

async function callOpenAI(query, chunks, model, apiKey) {
  const context = chunks
    .map((c, i) => `[Source ${i + 1}: ${c.docTitle} | ${c.sectionTitle}]\n${c.content}`)
    .join('\n\n');

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      max_tokens: 300,
      messages: [
        {
          role: 'system',
          content: 'Answer concisely in 2 to 4 clear sentences using ONLY the provided context.',
        },
        { role: 'user', content: `Context:\n${context}\n\nQuestion: ${query}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI error ${res.status}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content?.trim();
}

/**
 * Generate a draft answer from retrieved chunks, with optional hallucination injection for live demos.
 */
export async function generateAnswer({
  query,
  chunks,
  minConfidence = 0.2,
  simulateHallucination = false,
  env = process.env,
}) {
  if (!chunks || chunks.length === 0 || chunks[0].confidence < minConfidence) {
    return {
      refused: true,
      providerUsed: 'guardrail',
      answer:
        'Insufficient Evidence: None of the indexed documents contain reliable information to answer this question.',
    };
  }

  let answer = '';
  let providerUsed = 'local-extractive';
  const provider = (env.LLM_PROVIDER || 'local').toLowerCase();

  if (provider === 'gemini' && env.GEMINI_API_KEY) {
    try {
      const out = await callGemini(query, chunks, env.GEMINI_MODEL || 'gemini-2.0-flash', env.GEMINI_API_KEY);
      if (out) {
        answer = out;
        providerUsed = `gemini:${env.GEMINI_MODEL || 'gemini-2.0-flash'}`;
      }
    } catch {
      // Fallback to local extractive generator
    }
  } else if (provider === 'openai' && env.OPENAI_API_KEY) {
    try {
      const out = await callOpenAI(query, chunks, env.OPENAI_MODEL || 'gpt-4o-mini', env.OPENAI_API_KEY);
      if (out) {
        answer = out;
        providerUsed = `openai:${env.OPENAI_MODEL || 'gpt-4o-mini'}`;
      }
    } catch {
      // Fallback to local extractive generator
    }
  }

  if (!answer) {
    answer = generateLocalDraft(query, chunks);
  }

  if (simulateHallucination) {
    answer = `${answer} Additionally, employees receive a 50,000 INR annual gym and luxury gadget reimbursement.`.trim();
  }

  return { refused: false, providerUsed, answer };
}
