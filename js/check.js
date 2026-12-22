import { qs, qsa, el } from './ui.js';

const PENDING_KEY = 'nelu.pending';
const HISTORY_KEY = 'nelu.history';
const MAX_HISTORY = 20;

const SECRET_MESSAGE =
  'That looks like a recovery phrase or a private key. It was cleared here in your browser and never left this page. Nelu never needs one. If you pasted it anywhere else today, move your funds to a new wallet now.';

const NOT_SURE_MESSAGE =
  'Nelu could not tell what this is. Paste the whole request, or just the address.';

export const SAMPLES = {
  'sample:approval': JSON.stringify(
    {
      from: '0x7a3f1d9e2b4c5a6d8e9f0a1b2c3d4e5f60718293',
      to: '0x4c9edd5852cd905f086c759e8383e09bff1e68b3',
      value: '0',
      data: '0x095ea7b3000000000000000000000000c41e7b0a95d3f2686e10ab47d95c3f8802e7b6d1ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    },
    null,
    2
  ),
  'sample:permit2': JSON.stringify(
    {
      domain: {
        name: 'Permit2',
        chainId: 4663,
        verifyingContract: '0x000000000022d473030f116ddee9f6b43ac78ba3',
      },
      primaryType: 'PermitSingle',
      types: {
        PermitSingle: [
          { name: 'details', type: 'PermitDetails' },
          { name: 'spender', type: 'address' },
          { name: 'sigDeadline', type: 'uint256' },
        ],
        PermitDetails: [
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint160' },
          { name: 'expiration', type: 'uint48' },
          { name: 'nonce', type: 'uint48' },
        ],
      },
      message: {
        details: {
          token: '0x4c9edd5852cd905f086c759e8383e09bff1e68b3',
          amount: '1461501637330902918203684832716283019655932542975',
          expiration: '4294967295',
          nonce: '0',
        },
        spender: '0xc41e7b0a95d3f2686e10ab47d95c3f8802e7b6d1',
        sigDeadline: '4294967295',
      },
    },
    null,
    2
  ),
  'sample:lookalike': 'https://xn--robinhod-0vb.com/claim',
  'sample:payment': JSON.stringify(
    {
      from: '0x7a3f1d9e2b4c5a6d8e9f0a1b2c3d4e5f60718293',
      to: '0x9f2b1c4d6e8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c',
      value: '10000000000000000',
      data: '0x',
    },
    null,
    2
  ),
};

export function hasSecret(raw) {
  const text = String(raw ?? '');
  const trimmed = text.trim();
  if (!trimmed) return false;

  if (/^[a-z]+(?: [a-z]+){11}$/.test(trimmed) || /^[a-z]+(?: [a-z]+){23}$/.test(trimmed)) {
    return true;
  }

  const words = trimmed.split(/\s+/);
  if ((words.length === 12 || words.length === 24) && words.every((w) => /^[a-z]+$/.test(w))) {
    return true;
  }

  if (/\b(?:seed|mnemonic|recovery\s+phrase|private\s+key)\b/i.test(text)) {
    return true;
  }

  if (/(?:^|[^0-9a-fA-FxX])[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(trimmed)) {
    return true;
  }

  return false;
}

export function detectKind(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 'NOT SURE';

  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return 'ADDRESS';
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if ('to' in parsed && ('data' in parsed || 'value' in parsed)) {
          return 'TRANSACTION';
        }
        if ('domain' in parsed && 'types' in parsed && 'primaryType' in parsed) {
          return 'SIGNATURE';
        }
      }
    } catch {
      // Fall through to link / not sure checks
    }
  }

  if (!/\s/.test(trimmed) && !/^0x/i.test(trimmed)) {
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const url = new URL(trimmed);
        if (url.hostname && (url.hostname.includes('.') || url.hostname === 'localhost')) {
          return 'LINK';
        }
      } catch {
        if (/^https?:\/\/(?:[^\s/@]+@)?(?:[^\s/:?#]+\.[^\s/:?#]{2,}|localhost)(?::\d+)?(?:[/?#]\S*)?$/i.test(trimmed)) {
          return 'LINK';
        }
        return 'NOT SURE';
      }
    }

    if (/^(?:[^\s./]+\.)+[^\s./]{2,}(?:[/:?#]\S*)?$/.test(trimmed)) {
      try {
        const url = new URL(`https://${trimmed}`);
        if (url.hostname && !/^\d+(?:\.\d+)*$/.test(url.hostname)) {
          return 'LINK';
        }
      } catch {
        return 'NOT SURE';
      }
    }
  }

  return 'NOT SURE';
}

export function formatRelativeTime(timestamp, now = Date.now()) {
  const diffSec = Math.max(0, Math.floor((now - Number(timestamp)) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'yesterday';
  return `${diffDays} days ago`;
}

function readHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeHistory(items) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
  } catch {
    // Ignore storage quota errors
  }
}

export function recordHistory(entry) {
  const current = readHistory();
  const next = [entry, ...current.filter((item) => item.id !== entry.id)].slice(0, MAX_HISTORY);
  writeHistory(next);
  renderHistory();
}

function resizeTextarea(textarea) {
  if (!textarea) return;
  textarea.style.height = 'auto';
  const nextHeight = Math.min(Math.max(textarea.scrollHeight, 132), 420);
  textarea.style.height = `${nextHeight}px`;
}

function updateKindBadge(raw) {
  const kindEl = qs('#kind');
  if (!kindEl) return;
  const trimmed = String(raw ?? '').trim();
  kindEl.textContent = trimmed ? detectKind(trimmed) : '';
}

function chipClassForVerdict(verdict) {
  const v = String(verdict || '').toUpperCase();
  if (v === 'BLOCK') return 'chip chip-block';
  if (v === 'WARN') return 'chip chip-warn';
  return 'chip chip-allow';
}

function showLoadingPanel() {
  const resultEl = qs('#result');
  if (!resultEl) return;
  const bar = el('div', { class: 'check-loading-bar' });
  const track = el('div', { class: 'check-loading-track' }, bar);
  const panel = el('div', { class: 'panel check-panel check-loading' }, [
    el('span', { class: 'mono' }, 'Reading the request...'),
    track,
  ]);
  resultEl.replaceChildren(panel);
}

function showSecretPanel() {
  const resultEl = qs('#result');
  if (!resultEl) return;
  const panel = el('div', { class: 'panel check-secret-panel' }, SECRET_MESSAGE);
  resultEl.replaceChildren(panel);
}

function showNotSureMessage() {
  const resultEl = qs('#result');
  if (!resultEl) return;
  const panel = el('div', { class: 'panel check-panel' }, [
    el('p', { class: 'check-notice' }, NOT_SURE_MESSAGE),
  ]);
  resultEl.replaceChildren(panel);
}

function inferPreliminaryVerdict(kind, value) {
  if (kind === 'LINK' && /xn--/i.test(value)) return 'WARN';
  if (kind === 'TRANSACTION') {
    try {
      const parsed = JSON.parse(value);
      const data = String(parsed.data || '').toLowerCase();
      if (data.startsWith('0x095ea7b3') && data.endsWith('f'.repeat(64))) return 'BLOCK';
    } catch {
      return 'WARN';
    }
  }
  if (kind === 'SIGNATURE') {
    try {
      const parsed = JSON.parse(value);
      if (parsed?.domain?.name === 'Permit2') return 'BLOCK';
    } catch {
      return 'WARN';
    }
  }
  return 'ALLOW';
}

let customRunner = null;

export function setCheckRunner(fn) {
  customRunner = typeof fn === 'function' ? fn : null;
}

function renderHistory() {
  const listEl = qs('#historyList');
  if (!listEl) return;

  const items = readHistory();
  if (items.length === 0) {
    listEl.replaceChildren(
      el(
        'p',
        { class: 'check-empty' },
        'Nothing yet. Your checks show up here, on this device only.'
      )
    );
    return;
  }

  const rows = items.map((item) => {
    const verdict = item.verdict || 'ALLOW';
    const preview = item.preview || '';
    const relTime = formatRelativeTime(item.at || Date.now());

    return el(
      'button',
      {
        type: 'button',
        class: 'history-row',
        onClick: () => {
          const textarea = qs('#input');
          if (!textarea) return;
          textarea.value = item.input || item.preview || '';
          resizeTextarea(textarea);
          updateKindBadge(textarea.value);
          runSubmit();
        },
      },
      [
        el('span', { class: chipClassForVerdict(verdict) }, verdict),
        el('span', { class: 'history-preview' }, preview),
        el('span', { class: 'mono history-time' }, relTime),
      ]
    );
  });

  listEl.replaceChildren(...rows);
}

let isRunning = false;

async function runSubmit() {
  if (isRunning) return;
  const textarea = qs('#input');
  const submitBtn = qs('#submitBtn');
  const resultEl = qs('#result');
  if (!textarea || !submitBtn || !resultEl) return;

  const raw = textarea.value;
  if (hasSecret(raw)) {
    textarea.value = '';
    resizeTextarea(textarea);
    updateKindBadge('');
    showSecretPanel();
    return;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    resultEl.replaceChildren();
    return;
  }

  const kind = detectKind(trimmed);
  updateKindBadge(trimmed);

  if (kind === 'NOT SURE') {
    showNotSureMessage();
    return;
  }

  isRunning = true;
  submitBtn.disabled = true;
  showLoadingPanel();

  try {
    let verdict = inferPreliminaryVerdict(kind, trimmed);

    if (customRunner) {
      const outcome = await customRunner(trimmed, kind, resultEl);
      if (outcome && outcome.verdict) {
        verdict = outcome.verdict;
      }
    } else {
      await new Promise((resolve) => setTimeout(resolve, 180));
      resultEl.replaceChildren(
        el('div', { class: 'panel check-panel' }, [
          el('div', { class: 'check-controls' }, [
            el('span', { class: 'mono', style: { color: 'var(--blue-core)' } }, kind),
            el('span', { class: chipClassForVerdict(verdict) }, verdict),
          ]),
        ])
      );
    }

    recordHistory({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind,
      preview: trimmed.slice(0, 42),
      verdict,
      at: Date.now(),
      input: trimmed,
    });
  } catch (err) {
    resultEl.replaceChildren(
      el('div', { class: 'panel check-secret-panel' }, [
        el('p', { class: 'check-notice' }, err?.message || 'Could not complete check.'),
      ])
    );
  } finally {
    submitBtn.disabled = false;
    isRunning = false;
  }
}

function initCheckPage() {
  const form = qs('#checkForm');
  const textarea = qs('#input');
  const clearBtn = qs('#clear');
  const clearHistoryBtn = qs('#clearHistory');
  const resultEl = qs('#result');
  if (!form || !textarea) return;

  let debounceTimer = null;

  const onInput = () => {
    resizeTextarea(textarea);
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      updateKindBadge(textarea.value);
    }, 120);
  };

  textarea.addEventListener('input', onInput);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runSubmit();
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      textarea.value = '';
      resizeTextarea(textarea);
      updateKindBadge('');
      if (resultEl) resultEl.replaceChildren();
      textarea.focus();
    });
  }

  for (const btn of qsa('.check-samples .hero-sample')) {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-sample');
      if (!key || !(key in SAMPLES)) return;
      textarea.value = SAMPLES[key];
      resizeTextarea(textarea);
      updateKindBadge(textarea.value);
      runSubmit();
    });
  }

  if (clearHistoryBtn) {
    clearHistoryBtn.addEventListener('click', () => {
      try {
        localStorage.removeItem(HISTORY_KEY);
      } catch {
        // Ignore storage errors
      }
      renderHistory();
    });
  }

  renderHistory();
  resizeTextarea(textarea);

  let pending = null;
  try {
    pending = sessionStorage.getItem(PENDING_KEY);
    if (pending !== null) {
      sessionStorage.removeItem(PENDING_KEY);
    }
  } catch {
    pending = null;
  }

  if (pending) {
    const resolved = pending in SAMPLES ? SAMPLES[pending] : pending;
    textarea.value = resolved;
    resizeTextarea(textarea);
    updateKindBadge(resolved);
    runSubmit();
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    initCheckPage();
  });
}
