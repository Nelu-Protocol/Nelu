import { qs, qsa, el, copyButton, toast } from './ui.js';
import { rpc } from './wallet.js';
import { normalizeHost } from './threats.js';
import {
  neonEnabled,
  dbSelect,
  dbInsert,
  loadPhishingList,
  loadNeluList,
} from './db.js';

const REGISTRY_ADDR = '0x7Ab1134F1594145f85CE74D223f4C60096B8Bcb8';
const ZERO_BYTES32 = '0x' + '0'.repeat(64);
const REPORT_PREFILL_KEY = 'nelu.report';
const REPORTS_STORAGE_KEY = 'nelu.reports';
const PAGE_SIZE = 50;

const SECRET_MESSAGE =
  'This looks like a secret. Never paste seed phrases or private keys anywhere.';
const SAVED_MESSAGE =
  'Saved on this device. Nelu does not receive reports yet, so nothing was sent.';

const KIND_CONFIG = {
  tx: {
    label: 'Transaction hash',
    placeholder: '0x... (64 hex characters)',
    pattern: /^0x[0-9a-fA-F]{64}$/,
  },
  address: {
    label: 'Address',
    placeholder: '0x... (40 hex characters)',
    pattern: /^0x[0-9a-fA-F]{40}$/,
  },
  site: {
    label: 'Link or host',
    placeholder: 'https://example.com or example.com',
    pattern: null,
  },
};

let neluRows = [];
let phishBlacklist = null;
let neluLoaded = false;
let phishLoaded = false;
let currentQuery = '';
let visibleLimit = PAGE_SIZE;
let searchTimer = null;

function formatRelativeDate(value) {
  if (!value) return '—';
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 30) return `${diffDays} days ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

function formatKindChip(rawKind) {
  const k = String(rawKind ?? '').trim().toLowerCase();
  if (k === 'address') return 'ADDRESS';
  if (k === 'domain') return 'DOMAIN';
  if (k === 'site' || k === 'host' || k === 'link') return 'SITE';
  if (k === 'tx' || k === 'transaction') return 'TX';
  return k ? k.toUpperCase() : 'SITE';
}

function normalizeNeluRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawKind = String(raw.kind ?? 'domain').trim().toLowerCase();
  const kind = rawKind === 'host' || rawKind === 'link' ? 'domain' : rawKind;
  const value = String(raw.value ?? '').trim().toLowerCase();
  if (!value) return null;
  const severity = String(raw.severity || 'block').trim().toLowerCase() === 'warn' ? 'warn' : 'block';
  return {
    kind,
    value,
    severity,
    reason: raw.reason ? String(raw.reason) : '—',
    source: raw.source ? String(raw.source) : 'nelu',
    verifiedAt: raw.verifiedAt || raw.verified_at || raw.created_at || null,
  };
}

function mergeNeluEntries(localEntries, neonRows) {
  const merged = [];
  const seen = new Set();

  const pushUnique = (entry) => {
    const norm = normalizeNeluRow(entry);
    if (!norm) return;
    const key = `${norm.kind}:${norm.value}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(norm);
  };

  for (const entry of localEntries) pushUnique(entry);
  for (const entry of neonRows) pushUnique(entry);

  return merged.sort((a, b) => {
    const aMs = Date.parse(String(a.verifiedAt || ''));
    const bMs = Date.parse(String(b.verifiedAt || ''));
    const safeA = Number.isFinite(aMs) ? aMs : 0;
    const safeB = Number.isFinite(bMs) ? bMs : 0;
    return safeB - safeA;
  });
}

function containsSecret(raw, allowTxHash = false) {
  const text = String(raw ?? '').trim();
  if (!text) return false;

  const words = text.split(/\s+/);
  if ((words.length === 12 || words.length === 24) && words.every((w) => /^[a-z]+$/.test(w))) {
    return true;
  }

  if (/\b(?:seed|mnemonic|recovery\s+phrase|private\s+key)\b/i.test(text)) {
    return true;
  }

  if (allowTxHash) {
    if (/^[0-9a-fA-F]{64}$/.test(text)) {
      return true;
    }
    return false;
  }

  if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(text)) {
    return true;
  }

  if (/(?:^|[^0-9a-fA-FxX])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(text)) {
    return true;
  }

  return false;
}

function collectVisibleRows(query, limit) {
  const q = String(query || '').trim().toLowerCase();
  const rows = [];
  let hasMore = false;

  if (neluLoaded) {
    for (const entry of neluRows) {
      const val = String(entry.value ?? '');
      if (q && !val.toLowerCase().includes(q)) continue;
      if (rows.length < limit) {
        rows.push({
          kind: entry.kind,
          sourceChip: 'NELU',
          severity: entry.severity,
          value: val,
          reason: entry.reason || '—',
          confirmed: formatRelativeDate(entry.verifiedAt),
        });
      } else {
        hasMore = true;
        return { rows, hasMore };
      }
    }
  }

  if (phishLoaded && phishBlacklist) {
    for (const rawHost of phishBlacklist) {
      const host = String(rawHost ?? '');
      if (!host) continue;
      if (q && !host.toLowerCase().includes(q)) continue;
      if (rows.length < limit) {
        rows.push({
          kind: 'site',
          sourceChip: 'MIRRORED',
          severity: 'block',
          value: host,
          reason: "On MetaMask's public phishing list",
          confirmed: '—',
        });
      } else {
        hasMore = true;
        return { rows, hasMore };
      }
    }
  }

  return { rows, hasMore };
}

function renderListStateAndRows() {
  const tbody = qs('#threatTableBody');
  const tableWrap = qs('#tableWrap');
  const stateEl = qs('#tableState');
  const loadMoreBtn = qs('#loadMore');
  if (!tbody || !tableWrap || !stateEl) return;

  if (!neluLoaded && !phishLoaded) {
    tbody.replaceChildren();
    tableWrap.hidden = true;
    stateEl.replaceChildren(
      el('div', { class: 'panel threats-empty' }, 'Could not load the threat list right now.')
    );
    if (loadMoreBtn) loadMoreBtn.hidden = true;
    return;
  }

  const { rows, hasMore } = collectVisibleRows(currentQuery, visibleLimit);

  if (rows.length === 0) {
    tbody.replaceChildren();
    tableWrap.hidden = true;
    const emptyText = currentQuery
      ? 'Nothing on the list matches that.'
      : 'The list is new. The first confirmed report goes here.';
    stateEl.replaceChildren(el('div', { class: 'panel threats-empty' }, emptyText));
    if (loadMoreBtn) loadMoreBtn.hidden = true;
    return;
  }

  tableWrap.hidden = false;
  stateEl.replaceChildren();

  const trs = rows.map((row) => {
    const kindText = formatKindChip(row.kind);
    const kindClass = row.severity === 'warn' ? 'chip chip-warn' : 'chip chip-block';
    const sourceClass = row.sourceChip === 'NELU' ? 'chip chip-warn' : 'chip chip-allow';

    return el('tr', {}, [
      el(
        'td',
        { 'data-label': 'Kind' },
        el('div', { class: 'threat-kind-cell' }, [
          el('span', { class: kindClass }, kindText),
          el('span', { class: sourceClass }, row.sourceChip),
        ])
      ),
      el(
        'td',
        { 'data-label': 'Value' },
        el('div', { class: 'threat-val-cell' }, [
          el('code', { class: 'threat-val-text' }, row.value),
          copyButton(row.value),
        ])
      ),
      el('td', { 'data-label': 'Why' }, el('span', { class: 'threat-why' }, row.reason)),
      el('td', { 'data-label': 'Confirmed' }, el('span', { class: 'threat-date' }, row.confirmed)),
    ]);
  });

  tbody.replaceChildren(...trs);

  if (loadMoreBtn) {
    loadMoreBtn.hidden = !hasMore;
  }
}

async function loadCountsAndTable() {
  const phishEl = qs('#phishCount');
  const neluEl = qs('#neluCount');

  const [phishSettled, neluSettled, neonSettled] = await Promise.allSettled([
    loadPhishingList(),
    loadNeluList(),
    dbSelect('/threat_entries?select=*&order=verified_at.desc&limit=200'),
  ]);

  const phishRes = phishSettled.status === 'fulfilled' ? phishSettled.value : null;
  const neluRes = neluSettled.status === 'fulfilled' ? neluSettled.value : null;
  const neonRes = neonSettled.status === 'fulfilled' ? neonSettled.value : null;

  if (phishRes && phishRes.ok && typeof phishRes.count === 'number') {
    phishLoaded = true;
    phishBlacklist = phishRes.blacklist instanceof Set ? phishRes.blacklist : null;
    if (phishEl) {
      phishEl.textContent = phishRes.count.toLocaleString('en-US');
    }
  } else {
    phishLoaded = false;
    phishBlacklist = null;
    if (phishEl) phishEl.textContent = '—';
  }

  const localEntries = neluRes && neluRes.ok && Array.isArray(neluRes.entries) ? neluRes.entries : [];
  const neonEntries = neonRes && neonRes.ok && Array.isArray(neonRes.data) ? neonRes.data : [];

  if ((neluRes && neluRes.ok) || (neonRes && neonRes.ok)) {
    neluLoaded = true;
    neluRows = mergeNeluEntries(localEntries, neonEntries);
    if (neluEl) {
      neluEl.textContent = neluRows.length.toLocaleString('en-US');
    }
  } else {
    neluLoaded = false;
    neluRows = [];
    if (neluEl) neluEl.textContent = '—';
  }

  visibleLimit = PAGE_SIZE;
  renderListStateAndRows();
}

async function loadProofPanel() {
  const rootEl = qs('#registryRoot');
  const copyWrap = qs('#registryRootCopy');
  const versionEl = qs('#registryVersion');
  if (!rootEl || !versionEl) return;

  const [rootRes, verRes] = await Promise.allSettled([
    rpc('eth_call', [{ to: REGISTRY_ADDR, data: '0xebf0c717' }, 'latest']),
    rpc('eth_call', [{ to: REGISTRY_ADDR, data: '0x54fd4d50' }, 'latest']),
  ]);

  if (
    rootRes.status === 'fulfilled' &&
    typeof rootRes.value === 'string' &&
    /^0x[0-9a-fA-F]{64}$/.test(rootRes.value)
  ) {
    const rootHex = rootRes.value.toLowerCase();
    if (rootHex === ZERO_BYTES32) {
      rootEl.textContent =
        'No root published yet. It goes up when the first report is confirmed.';
      if (copyWrap) copyWrap.replaceChildren();
    } else {
      rootEl.textContent = rootHex;
      if (copyWrap) copyWrap.replaceChildren(copyButton(rootHex));
    }
  } else {
    rootEl.textContent = 'Could not read on-chain root right now.';
    if (copyWrap) copyWrap.replaceChildren();
  }

  if (
    verRes.status === 'fulfilled' &&
    typeof verRes.value === 'string' &&
    /^0x[0-9a-fA-F]+$/.test(verRes.value)
  ) {
    try {
      versionEl.textContent = BigInt(verRes.value).toString();
    } catch {
      versionEl.textContent = '—';
    }
  } else {
    versionEl.textContent = '—';
  }
}

async function downloadAllAsJson() {
  const btn = qs('#downloadList');
  const statusEl = qs('#downloadStatus');
  if (!btn) return;

  btn.disabled = true;
  try {
    if (!neluLoaded) {
      const neluRes = await loadNeluList();
      if (!neluRes?.ok || !Array.isArray(neluRes.entries)) {
        if (statusEl) statusEl.textContent = 'Could not download the threat list right now.';
        toast('Download unavailable right now.', 'error');
        return;
      }
      neluRows = mergeNeluEntries(neluRes.entries, []);
      neluLoaded = true;
    }

    const blob = new Blob([JSON.stringify(neluRows, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = el('a', {
      href: url,
      download: 'nelu-threat-list.json',
      style: { display: 'none' },
    });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    if (statusEl) {
      statusEl.textContent = `Downloaded ${neluRows.length} entries.`;
    }
  } catch {
    if (statusEl) statusEl.textContent = 'Could not download the threat list right now.';
    toast('Download unavailable right now.', 'error');
  } finally {
    btn.disabled = false;
  }
}

function getSelectedKind() {
  const checked = qs('input[name="reportKind"]:checked');
  return checked ? checked.value : 'tx';
}

function setSelectedKind(kind) {
  const radio = qs(`input[name="reportKind"][value="${kind}"]`);
  if (radio) radio.checked = true;
}

function isValidReportValue(kind, raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return false;
  if (containsSecret(trimmed, kind === 'tx')) return false;

  const cfg = KIND_CONFIG[kind];
  if (!cfg) return false;
  if (cfg.pattern) {
    return cfg.pattern.test(trimmed);
  }

  return normalizeHost(trimmed) !== null;
}

function normalizeReportValue(kind, raw) {
  const trimmed = String(raw ?? '').trim();
  if (kind === 'site') {
    return normalizeHost(trimmed) || trimmed.toLowerCase();
  }
  return trimmed.toLowerCase();
}

function syncReportFormControls() {
  const kind = getSelectedKind();
  const cfg = KIND_CONFIG[kind] || KIND_CONFIG.tx;
  const labelEl = qs('#reportValueLabel');
  const inputEl = qs('#reportValue');
  const submitBtn = qs('#reportSubmit');

  if (labelEl) labelEl.textContent = cfg.label;
  if (inputEl) {
    inputEl.placeholder = cfg.placeholder;
    if (cfg.pattern) {
      inputEl.setAttribute('pattern', cfg.pattern.source);
    } else {
      inputEl.removeAttribute('pattern');
    }
  }
  if (submitBtn && inputEl) {
    submitBtn.disabled = inputEl.value.trim().length === 0;
  }
}

function showReportError(message) {
  const errEl = qs('#reportError');
  if (!errEl) return;
  if (!message) {
    errEl.textContent = '';
    errEl.hidden = true;
    return;
  }
  errEl.textContent = message;
  errEl.hidden = false;
}

function showReceiptMessage(message) {
  const receiptEl = qs('#reportReceipt');
  if (!receiptEl) return;
  receiptEl.replaceChildren(el('div', { class: 'panel receipt-notice' }, message));
}

function readStoredReports() {
  try {
    const raw = localStorage.getItem(REPORTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.value === 'string'
    );
  } catch {
    return [];
  }
}

function writeStoredReports(items) {
  try {
    localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage errors
  }
}

function renderYourReports() {
  const container = qs('#yourReportsList');
  if (!container) return;

  const items = readStoredReports();
  if (items.length === 0) {
    container.replaceChildren(
      el('p', { class: 'check-empty' }, 'No reports saved on this device yet.')
    );
    return;
  }

  const nodes = items.map((item) => {
    const kindText = formatKindChip(item.kind);
    const valText = String(item.value || '');
    const dateText = formatRelativeDate(item.createdAt);

    return el('div', { class: 'panel your-report-row' }, [
      el('span', { class: 'chip chip-warn' }, kindText),
      el('span', { class: 'your-report-val' }, valText),
      el('span', { class: 'chip chip-allow' }, 'ON THIS DEVICE'),
      el('span', { class: 'threat-date' }, dateText),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn-compact',
          onClick: () => {
            const next = readStoredReports().filter((entry) => entry.id !== item.id);
            writeStoredReports(next);
            renderYourReports();
          },
        },
        'Remove'
      ),
    ]);
  });

  container.replaceChildren(...nodes);
}

async function handleReportSubmit(event) {
  event.preventDefault();
  showReportError('');

  const kind = getSelectedKind();
  const inputEl = qs('#reportValue');
  const noteEl = qs('#reportNote');
  const receiptEl = qs('#reportReceipt');
  const submitBtn = qs('#reportSubmit');
  if (!inputEl || !noteEl) return;

  const rawValue = inputEl.value;
  const note = noteEl.value.trim();

  if (containsSecret(rawValue, kind === 'tx') || containsSecret(note, false)) {
    inputEl.value = '';
    noteEl.value = '';
    const counter = qs('#noteCounter');
    if (counter) counter.textContent = '0 / 1000';
    if (receiptEl) receiptEl.replaceChildren();
    syncReportFormControls();
    showReportError(SECRET_MESSAGE);
    return;
  }

  if (!isValidReportValue(kind, rawValue)) {
    showReportError(`Please enter a valid ${KIND_CONFIG[kind]?.label.toLowerCase() || 'value'}.`);
    return;
  }

  const normValue = normalizeReportValue(kind, rawValue);
  if (submitBtn) submitBtn.disabled = true;

  let sent = false;
  if (neonEnabled) {
    try {
      const insertRes = await dbInsert(
        'reports',
        { kind, value: normValue, note },
        { Prefer: 'return=minimal' }
      );
      sent = Boolean(insertRes && insertRes.ok);
    } catch {
      sent = false;
    }
  }

  if (sent) {
    showReceiptMessage('Report sent.');
  } else {
    const reportEntry = {
      id:
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      value: normValue,
      note,
      createdAt: new Date().toISOString(),
    };
    const current = readStoredReports();
    writeStoredReports([reportEntry, ...current].slice(0, 50));
    showReceiptMessage(SAVED_MESSAGE);
    renderYourReports();
  }

  inputEl.value = '';
  noteEl.value = '';
  const counter = qs('#noteCounter');
  if (counter) counter.textContent = '0 / 1000';
  syncReportFormControls();
}

function applyPrefillFromCheck() {
  let raw = null;
  try {
    raw = sessionStorage.getItem(REPORT_PREFILL_KEY);
    if (raw !== null) sessionStorage.removeItem(REPORT_PREFILL_KEY);
  } catch {
    raw = null;
  }
  if (!raw) return;

  try {
    const prefill = JSON.parse(raw);
    const k = String(prefill?.kind || '').toLowerCase();
    const mappedKind = k === 'tx' ? 'tx' : k === 'address' ? 'address' : 'site';
    setSelectedKind(mappedKind);
    const inputEl = qs('#reportValue');
    if (inputEl && prefill?.value) {
      inputEl.value = String(prefill.value);
    }
    syncReportFormControls();
  } catch {
    // Ignore malformed prefill
  }
}

function initThreatsPage() {
  const searchEl = qs('#threatSearch');
  const loadMoreBtn = qs('#loadMore');
  const downloadBtn = qs('#downloadList');
  const reportForm = qs('#reportForm');
  const reportInput = qs('#reportValue');
  const reportNote = qs('#reportNote');
  const noteCounter = qs('#noteCounter');

  if (searchEl) {
    searchEl.addEventListener('input', () => {
      if (searchTimer !== null) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        currentQuery = searchEl.value.trim();
        visibleLimit = PAGE_SIZE;
        renderListStateAndRows();
      }, 250);
    });
  }

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', () => {
      visibleLimit += PAGE_SIZE;
      renderListStateAndRows();
    });
  }

  if (downloadBtn) {
    downloadBtn.addEventListener('click', downloadAllAsJson);
  }

  for (const radio of qsa('input[name="reportKind"]')) {
    radio.addEventListener('change', () => {
      showReportError('');
      syncReportFormControls();
    });
  }

  if (reportInput) {
    reportInput.addEventListener('input', () => {
      showReportError('');
      syncReportFormControls();
    });
  }

  if (reportNote && noteCounter) {
    reportNote.addEventListener('input', () => {
      noteCounter.textContent = `${reportNote.value.length} / 1000`;
    });
  }

  if (reportForm) {
    reportForm.addEventListener('submit', handleReportSubmit);
  }

  applyPrefillFromCheck();
  syncReportFormControls();

  loadCountsAndTable();
  loadProofPanel();
  renderYourReports();
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    initThreatsPage();
  });
}
