const askForm = document.getElementById('ask-form');
const queryInput = document.getElementById('query-input');
const simCheckbox = document.getElementById('sim-hallucination');
const resultArea = document.getElementById('result-area');
const emptyState = document.getElementById('empty-state');
const claimsList = document.getElementById('claims-list');
const sourcesList = document.getElementById('sources-list');
const scorePill = document.getElementById('score-pill');
const summaryBar = document.getElementById('summary-bar');
const docsList = document.getElementById('docs-list');
const docCountEl = document.getElementById('doc-count');

let lastResult = null;

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function renderSources(activeChunkId = null, proofQuote = null) {
  const sources = lastResult?.sources || [];
  sourcesList.innerHTML = sources
    .map((s) => {
      const isMatch = activeChunkId && s.chunkId === activeChunkId;
      let bodyHtml = esc(s.content);
      if (isMatch && proofQuote) {
        const escapedQuote = esc(proofQuote);
        bodyHtml = bodyHtml.replace(escapedQuote, `<mark class="proof">${escapedQuote}</mark>`);
      }
      return `
        <div class="source-card ${isMatch ? 'highlighted' : ''}" data-chunk="${esc(s.chunkId)}">
          <div class="source-meta">
            <span>${esc(s.docTitle)} &sect; ${esc(s.sectionTitle)}</span>
            <span>Vec: ${s.vectorScore} | BM25: ${s.bm25Score} | RRF: ${s.rrfScore}</span>
          </div>
          <div>${bodyHtml}</div>
        </div>
      `;
    })
    .join('');
}

function renderResult(res) {
  lastResult = res;
  emptyState.classList.add('hidden');
  resultArea.classList.remove('hidden');

  if (res.refused) {
    scorePill.textContent = 'REFUSED (No Evidence)';
    summaryBar.innerHTML = `<span class="tag red">GUARDRAIL TRIGGERED</span> <span class="tag blue">${res.latencyMs} ms</span>`;
    claimsList.innerHTML = `
      <div class="claim-card UNSUPPORTED">
        <div class="claim-text">${esc(res.answer)}</div>
        <div class="claim-reason">Top retrieved chunk confidence was below the threshold, preventing hallucination.</div>
      </div>
    `;
    renderSources();
    return;
  }

  scorePill.textContent = `Groundedness: ${res.groundednessScore}%`;
  summaryBar.innerHTML = `
    <span class="tag green">Supported: ${res.counts.supported}</span>
    <span class="tag yellow">Partial: ${res.counts.partial}</span>
    <span class="tag red">Unsupported: ${res.counts.unsupported}</span>
    <span class="tag blue">${esc(res.providerUsed)} &middot; ${res.latencyMs} ms</span>
  `;

  claimsList.innerHTML = res.claims
    .map((c) => {
      const badgeClass = c.verdict === 'SUPPORTED' ? 'green' : c.verdict === 'PARTIAL' ? 'yellow' : 'red';
      return `
        <div class="claim-card ${c.verdict}" data-idx="${c.index}">
          <div class="claim-top">
            <span class="tag ${badgeClass}">${c.verdict}</span>
            <span class="hint">Claim #${c.index} &middot; Conf: ${c.confidence}</span>
          </div>
          <div class="claim-text">${esc(c.sentence)}</div>
          <div class="claim-reason">${esc(c.reason)}</div>
        </div>
      `;
    })
    .join('');

  claimsList.querySelectorAll('.claim-card').forEach((card) => {
    card.addEventListener('click', () => {
      claimsList.querySelectorAll('.claim-card').forEach((el) => el.classList.remove('selected'));
      card.classList.add('selected');
      const claim = res.claims.find((c) => String(c.index) === card.dataset.idx);
      renderSources(claim?.chunkId || null, claim?.proofQuote || null);
      if (claim?.chunkId) {
        const target = sourcesList.querySelector(`[data-chunk="${claim.chunkId}"]`);
        target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  });

  const firstSupported = res.claims.find((c) => c.chunkId);
  renderSources(firstSupported?.chunkId || null, firstSupported?.proofQuote || null);
}

askForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = queryInput.value.trim();
  if (!query) return;

  const btn = document.getElementById('ask-btn');
  btn.disabled = true;
  try {
    const res = await api('/api/ask', {
      method: 'POST',
      body: JSON.stringify({
        query,
        simulateHallucination: simCheckbox.checked,
      }),
    });
    renderResult(res);
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    queryInput.value = btn.dataset.q;
    askForm.requestSubmit();
  });
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

async function loadDocs() {
  const { docs } = await api('/api/docs');
  docCountEl.textContent = docs.length;
  docsList.innerHTML = docs
    .map(
      (d) => `
      <div class="doc-row">
        <div>
          <strong>${esc(d.title)}</strong>
          <div class="hint">${d.chunk_count} chunks indexed</div>
        </div>
        <button class="btn-del" data-id="${esc(d.id)}">Delete</button>
      </div>
    `
    )
    .join('');

  docsList.querySelectorAll('.btn-del').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/docs/${btn.dataset.id}`, { method: 'DELETE' });
      await loadDocs();
    });
  });
}

document.getElementById('doc-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  document.getElementById('doc-content').value = await file.text();
  if (!document.getElementById('doc-title').value) {
    document.getElementById('doc-title').value = file.name.replace(/\.[^.]+$/, '');
  }
});

document.getElementById('doc-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('doc-title').value.trim();
  const content = document.getElementById('doc-content').value.trim();
  const statusEl = document.getElementById('doc-status');
  statusEl.textContent = 'Indexing...';
  try {
    await api('/api/docs', { method: 'POST', body: JSON.stringify({ title, content }) });
    e.target.reset();
    statusEl.textContent = 'Document chunked and indexed!';
    await loadDocs();
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  }
});

loadDocs();
