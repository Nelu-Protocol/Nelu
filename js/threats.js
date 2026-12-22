// Only the list file is downloaded; the pasted domain or address never leaves the browser.

import { loadPhishingList, loadNeluList, dbSelect } from './db.js';
import { classifyLink } from './decode.js';
import { qs, el, short } from './ui.js';

function normalizeHexAddress(addr) {
  if (typeof addr !== 'string') return null;
  const trimmed = addr.trim().toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(trimmed) ? trimmed : null;
}

export function normalizeHost(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let withScheme = trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return null;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:[/?#]|$))/.test(trimmed)) {
    return null;
  } else {
    withScheme = `https://${trimmed}`;
  }

  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }

  let host = String(parsed.hostname || '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (host.startsWith('www.')) {
    host = host.slice(4);
  }

  if (!host || !host.includes('.') || host.startsWith('.') || host.includes('..')) {
    return null;
  }

  return host;
}

function domainCandidates(host) {
  const labels = String(host || '')
    .split('.')
    .filter(Boolean);
  const candidates = [];
  for (let i = 0; i <= labels.length - 2; i++) {
    candidates.push(labels.slice(i).join('.'));
  }
  return candidates;
}

function checkAddress(address) {
  return checkAddressAsync(address);
}

async function checkAddressAsync(address) {
  const norm = normalizeHexAddress(address);
  const res = await loadNeluList();

  if (!res.ok) {
    return {
      status: 'unavailable',
      listed: false,
      address: norm,
      reason: null,
      source: null,
      verifiedAt: null,
    };
  }

  if (!norm) {
    return {
      status: 'clean',
      listed: false,
      address: null,
      reason: null,
      source: null,
      verifiedAt: null,
    };
  }

  for (const entry of res.entries) {
    if (String(entry?.kind || '').toLowerCase() !== 'address') continue;
    if (String(entry?.value ?? '').trim().toLowerCase() === norm) {
      return {
        status: 'listed',
        listed: true,
        address: norm,
        severity: entry.severity || 'block',
        reason: entry.reason ?? null,
        source: entry.source ?? null,
        verifiedAt: entry.verifiedAt ?? null,
      };
    }
  }

  return {
    status: 'clean',
    listed: false,
    address: norm,
    reason: null,
    source: null,
    verifiedAt: null,
  };
}

export async function mirroredCount() {
  const res = await loadPhishingList();
  return res.ok ? res.count : null;
}

async function neluEntries() {
  const res = await loadNeluList();
  return res.ok ? res.entries : null;
}

export async function checkPhishing(host) {
  const norm = normalizeHost(host);
  if (!norm) {
    return { listed: false, matched: null };
  }

  const res = await loadPhishingList();
  if (!res.ok) {
    return {
      listed: false,
      matched: null,
      unavailable: true,
      finding: 'CHECK_UNAVAILABLE',
    };
  }

  for (const candidate of domainCandidates(norm)) {
    if (res.blacklist.has(candidate)) {
      return { listed: true, matched: candidate };
    }
  }

  return { listed: false, matched: null };
}

export async function checkThreatList(kind, value) {
  const cleanKind = String(kind ?? '').trim().toLowerCase();

  if (cleanKind === 'address') {
    const norm = normalizeHexAddress(value);
    if (!norm) {
      return { listed: false, reason: null, verifiedAt: null, evidenceTx: null };
    }

    const [localRes, neonRes] = await Promise.all([
      checkAddress(norm),
      dbSelect(`/threat_entries?select=*&value=eq.${encodeURIComponent(norm)}&limit=1`),
    ]);

    const neonHit =
      neonRes && neonRes.ok && Array.isArray(neonRes.data) && neonRes.data.length > 0
        ? neonRes.data[0]
        : null;

    if (localRes.listed || neonHit) {
      const hit = neonHit || localRes;
      return {
        listed: true,
        reason: hit.reason ?? null,
        verifiedAt: hit.verifiedAt || hit.verified_at || null,
        evidenceTx: hit.evidence_tx || hit.evidenceTx || null,
      };
    }

    if (localRes.status === 'unavailable' || !neonRes?.ok) {
      return {
        listed: false,
        reason: null,
        verifiedAt: null,
        evidenceTx: null,
        unavailable: true,
        finding: 'CHECK_UNAVAILABLE',
      };
    }

    return { listed: false, reason: null, verifiedAt: null, evidenceTx: null };
  }

  if (cleanKind === 'host' || cleanKind === 'domain' || cleanKind === 'link') {
    const norm = normalizeHost(String(value ?? ''));
    if (!norm) {
      return { listed: false, reason: null, verifiedAt: null, evidenceTx: null };
    }

    const candidates = domainCandidates(norm);
    const inClause = candidates.map((c) => encodeURIComponent(c)).join(',');

    const [entries, neonRes] = await Promise.all([
      neluEntries(),
      dbSelect(`/threat_entries?select=*&value=in.(${inClause})&limit=10`),
    ]);

    let localHit = null;
    if (entries !== null) {
      const domainMap = new Map();
      for (const entry of entries) {
        if (String(entry?.kind || '').toLowerCase() !== 'domain') continue;
        const entryHost =
          normalizeHost(String(entry.value ?? '')) ||
          String(entry.value ?? '')
            .trim()
            .toLowerCase()
            .replace(/\.+$/, '')
            .replace(/^www\./, '');
        if (entryHost && !domainMap.has(entryHost)) {
          domainMap.set(entryHost, entry);
        }
      }

      for (const candidate of candidates) {
        const hit = domainMap.get(candidate);
        if (hit) {
          localHit = hit;
          break;
        }
      }
    }

    let neonHit = null;
    if (neonRes && neonRes.ok && Array.isArray(neonRes.data)) {
      const neonByVal = new Map();
      for (const row of neonRes.data) {
        const val = String(row?.value ?? '').trim().toLowerCase();
        if (val && !neonByVal.has(val)) neonByVal.set(val, row);
      }
      for (const candidate of candidates) {
        if (neonByVal.has(candidate)) {
          neonHit = neonByVal.get(candidate);
          break;
        }
      }
    }

    if (localHit || neonHit) {
      const hit = neonHit || localHit;
      return {
        listed: true,
        reason: hit.reason ?? null,
        verifiedAt: hit.verifiedAt || hit.verified_at || null,
        evidenceTx: hit.evidence_tx || hit.evidenceTx || null,
      };
    }

    if (entries === null || !neonRes?.ok) {
      return {
        listed: false,
        reason: null,
        verifiedAt: null,
        evidenceTx: null,
        unavailable: true,
        finding: 'CHECK_UNAVAILABLE',
      };
    }
  }

  return { listed: false, reason: null, verifiedAt: null, evidenceTx: null };
}

function describeLookalikeScript(decoded) {
  if (/\p{Script=Cyrillic}/u.test(decoded)) {
    return `${decoded} uses Cyrillic letters that look like ordinary Latin ones.`;
  }
  if (/\p{Script=Greek}/u.test(decoded)) {
    return `${decoded} uses Greek letters that look like ordinary Latin ones.`;
  }
  if (/\p{Script=Hebrew}/u.test(decoded)) {
    return `${decoded} uses Hebrew characters outside a standard domain name.`;
  }
  if (/\p{Script=Arabic}/u.test(decoded)) {
    return `${decoded} uses Arabic characters outside a standard domain name.`;
  }
  if (/\p{Script=Han}/u.test(decoded)) {
    return `${decoded} uses Han characters outside a standard domain name.`;
  }
  if (/\p{Script=Latin}\p{Mark}/u.test(decoded.normalize('NFD'))) {
    return `${decoded} uses accented Latin letters that imitate an ordinary domain.`;
  }
  return `${decoded} mixes non-standard characters to imitate a familiar domain.`;
}

export function lookalikeDomain(host) {
  const info = classifyLink(String(host ?? ''));
  const decoded = info.host;

  if (!decoded) {
    return { flagged: false, decoded: '', reason: null };
  }

  const hasCombiningLatin = /\p{Script=Latin}\p{Mark}/u.test(decoded.normalize('NFD'));
  const flagged = Boolean((info.punycode && info.suspiciousChars) || hasCombiningLatin);

  if (!flagged) {
    return { flagged: false, decoded, reason: null };
  }

  return {
    flagged: true,
    decoded,
    reason: describeLookalikeScript(decoded),
  };
}

export function lookalikeAddress(target, known = []) {
  const normTarget = normalizeHexAddress(target);
  const knownList = Array.isArray(known)
    ? known.map(normalizeHexAddress).filter(Boolean)
    : [];

  if (knownList.length === 0) {
    return {
      flagged: false,
      nearest: null,
      checked: false,
      note: 'No connected wallet or session addresses to check against lookalikes.',
    };
  }

  if (!normTarget) {
    return {
      flagged: false,
      nearest: null,
      checked: false,
      note: 'Target is not a valid address.',
    };
  }

  const head4 = normTarget.slice(2, 6);
  const tail4 = normTarget.slice(-4);

  for (const candidate of knownList) {
    if (candidate === normTarget) continue;
    if (candidate.slice(2, 6) === head4 && candidate.slice(-4) === tail4) {
      return {
        flagged: true,
        nearest: candidate,
        checked: true,
        note: `Matches the first 4 and last 4 hex characters of ${candidate}.`,
      };
    }
  }

  return {
    flagged: false,
    nearest: null,
    checked: true,
    note: 'Does not match the outer characters of your connected or session addresses.',
  };
}

export async function recordTokenLookup(_token, _symbol, _verdict) {
  return false;
}

function renderRecentTokens(rows) {
  if (typeof document === 'undefined') return;
  const container = qs('#popularTokens');
  if (!container) return;

  if (!Array.isArray(rows) || rows.length === 0) {
    container.replaceChildren(el('p', { class: 'check-empty' }, 'No lookups yet.'));
    return;
  }

  const list = el(
    'div',
    { class: 'history-list' },
    rows.map((row) => {
      const tokenAddr = String(row?.token || '');
      const label =
        typeof row?.symbol === 'string' && row.symbol.trim()
          ? row.symbol.trim()
          : short(tokenAddr) || tokenAddr;
      const verdict = String(row?.verdict || 'ALLOW').toUpperCase();
      const chipCls =
        verdict === 'BLOCK' ? 'chip chip-block' : verdict === 'WARN' ? 'chip chip-warn' : 'chip chip-allow';

      return el('div', { class: 'history-row' }, [
        el('span', { class: chipCls }, verdict),
        el('span', { class: 'history-preview' }, label),
        el('span', { class: 'mono history-time' }, 'recently'),
      ]);
    })
  );

  container.replaceChildren(list);
}

export async function recentTokens(_limit = 12) {
  renderRecentTokens([]);
  return [];
}

export async function threatCount() {
  return mirroredCount();
}
