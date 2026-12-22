import { qs, el, copyButton } from './ui.js';
import { recordTokenLookup } from './threats.js';

const HISTORY_KEY = 'nelu.history';
const REPORT_KEY = 'nelu.report';
const MAX_HISTORY = 20;

// Add audited smart-account implementation addresses as they are confirmed on this chain.
const KNOWN_SMART_ACCOUNTS = Object.freeze([]);

export const FINDINGS = Object.freeze({
  APPROVAL_TO_EOA: Object.freeze({
    severity: 'block',
    title: 'Given to a personal wallet',
    message:
      'This hands a personal wallet, not an app contract, the right to move your tokens. This is what drainers ask for.',
  }),
  APPROVAL_TO_DELEGATED_EOA: Object.freeze({
    severity: 'warn',
    title: 'Given to a wallet that runs code',
    message:
      'The receiver is a personal wallet with contract code attached to it. There are honest uses, and few of them need your tokens.',
  }),
  UNLIMITED_APPROVAL: Object.freeze({
    severity: 'warn',
    title: 'No limit on the amount',
    message:
      'It covers everything you hold now and everything you add later. Edit the amount down to what you actually need.',
  }),
  APPROVAL_FOR_ALL: Object.freeze({
    severity: 'warn',
    title: 'A whole collection at once',
    message:
      'Marketplaces ask for this when you list an item. Be careful with anyone else who does.',
  }),
  APPROVAL_NEEDS_CONFIRMATION: Object.freeze({
    severity: 'warn',
    title: 'An approval you should recognise',
    message: 'Nothing is wrong with it in itself. Make sure you know the app asking.',
  }),
  LONG_LIVED_PERMIT: Object.freeze({
    severity: 'warn',
    title: 'Lasts more than 30 days',
    message: 'The longer a permission lives, the more chances there are to use it badly.',
  }),

  WRONG_CHAIN: Object.freeze({
    severity: 'block',
    title: 'Built for a different chain',
    message: 'You are on Robinhood Chain, and this signature moves assets somewhere else.',
  }),
  MISSING_CHAIN_ID: Object.freeze({
    severity: 'warn',
    title: 'Names no chain at all',
    message: 'It could be replayed on another network later.',
  }),
  FREE_LISTING: Object.freeze({
    severity: 'block',
    title: 'Gives your item away',
    message: 'This is a marketplace order in which nothing is paid back to you.',
  }),
  TRANSFER_AUTHORIZATION: Object.freeze({
    severity: 'warn',
    title: 'Someone else can submit it',
    message: 'Normal for gasless payments. Check the amount and who receives it.',
  }),
  PERMIT_SIGNER_MISMATCH: Object.freeze({
    severity: 'warn',
    title: 'Names a different wallet',
    message: 'The permission is written for an address other than the one signing.',
  }),
  UNKNOWN_TYPED_DATA: Object.freeze({
    severity: 'warn',
    title: 'Nelu cannot read it',
    message: 'We cannot tell you what this allows, so we will not pretend it is fine.',
  }),

  EIP7702_DELEGATION: Object.freeze({
    severity: 'block',
    title: 'Hands over your wallet',
    message:
      'This attaches contract code to your own wallet. Whoever wrote that code can act as you.',
  }),
  EIP7702_ANY_CHAIN: Object.freeze({
    severity: 'block',
    title: 'Valid on every chain',
    message: 'One signature, every network you use.',
  }),
  ACCOUNT_DELEGATED: Object.freeze({
    severity: 'warn',
    title: "Your wallet already runs someone's code",
    message: 'If you did not set this up yourself, move your assets to a fresh wallet now.',
  }),

  LISTED_THREAT: Object.freeze({
    severity: 'block',
    title: 'On the Nelu threat list',
    message: 'Someone reported it, machines checked it and a person confirmed it.',
  }),
  KNOWN_PHISHING: Object.freeze({
    severity: 'block',
    title: "On MetaMask's phishing list",
    message: "The site, or the domain it belongs to, is on MetaMask's public list.",
  }),
  LOOKALIKE_ADDRESS: Object.freeze({
    severity: 'block',
    title: 'Looks like an address you use',
    message:
      'It shares the first and last characters with one of your own addresses, and differs in the middle.',
  }),
  LOOKALIKE_DOMAIN: Object.freeze({
    severity: 'warn',
    title: 'Imitation letters in the name',
    message:
      'The name uses non-Latin characters. Normal for some languages, and a favourite trick for copying a brand.',
  }),
  SEND_TO_TOKEN_CONTRACT: Object.freeze({
    severity: 'warn',
    title: 'Sending tokens to their own contract',
    message: 'A common slip. Tokens sent this way are usually gone.',
  }),

  ASSETS_LEAVE_WITHOUT_RETURN: Object.freeze({
    severity: 'warn',
    title: 'Something leaves and nothing comes back',
    message: 'Right for a payment. Wrong for a swap, a claim or a verification.',
  }),
  SIMULATION_REVERTED: Object.freeze({
    severity: 'warn',
    title: 'It would fail',
    message: 'You would pay the fee and get nothing.',
  }),
  CHECK_UNAVAILABLE: Object.freeze({
    severity: 'block',
    title: 'A check could not run',
    message:
      'This is not proof of anything bad. We will not say yes to something we could not look at. Try again in a minute.',
  }),
});

const VERDICT_SUBTITLES = Object.freeze({
  BLOCK: 'Do not sign this.',
  WARN: 'Read this before you sign.',
  ALLOW: 'Nothing known against it. Check the amount and address yourself.',
});

const KNOWN_SMART_SET = new Set(KNOWN_SMART_ACCOUNTS.map((a) => String(a).toLowerCase()));

function injectStyles() {
  if (typeof document === 'undefined' || qs('#nelu-verdict-styles')) return;
  const style = document.createElement('style');
  style.id = 'nelu-verdict-styles';
  style.textContent = [
    '.verdict-stack{display:flex;flex-direction:column;gap:16px}',
    '.verdict-raw-panel{padding:20px;display:flex;flex-direction:column;gap:14px}',
    '.verdict-raw-head{display:flex;align-items:center;justify-content:space-between;gap:12px}',
    '.verdict-raw-label{color:var(--text-dim)}',
    '.verdict-parts{display:flex;flex-direction:column;gap:14px}',
    '.verdict-part{display:flex;flex-direction:column;gap:4px}',
    '.verdict-part-hex{font-family:var(--mono);font-size:13px;line-height:1.5;word-break:break-all}',
    '.verdict-role-selector{color:var(--blue-core)}',
    '.verdict-role-address{color:rgba(0,163,255,.82)}',
    '.verdict-role-amount{color:var(--ice)}',
    '.verdict-role-padding{color:rgba(220,235,255,.55)}',
    '.verdict-part-note{font-size:13px;line-height:1.45;color:var(--text-dim)}',
    '.verdict-kv-list{display:flex;flex-direction:column;gap:10px}',
    '.verdict-kv-row{display:grid;grid-template-columns:160px 1fr;gap:12px;align-items:baseline;padding-bottom:10px;border-bottom:1px solid var(--line)}',
    '.verdict-kv-row:last-child{padding-bottom:0;border-bottom:none}',
    '.verdict-kv-key{font-family:var(--mono);font-size:12px;color:var(--text-dim);word-break:break-word}',
    '.verdict-kv-val{font-family:var(--mono);font-size:13px;line-height:1.5;color:var(--ice);word-break:break-all}',
    '.verdict-box{padding:20px;display:flex;flex-direction:column;gap:8px}',
    '.verdict-box-block{border-radius:2px;border:1px solid rgba(0,163,255,.45);border-left:3px solid var(--blue-core);background:rgba(0,163,255,.14)}',
    '.verdict-box-warn{border-radius:10px;border:1px dashed rgba(0,163,255,.62);border-left:2px dashed var(--blue-core);background:transparent}',
    '.verdict-box-allow{border-radius:18px;border:1px dotted rgba(220,235,255,.42);border-left:2px dotted rgba(220,235,255,.58);background:rgba(0,26,128,.28)}',
    '.verdict-word{font-family:var(--mono);font-size:26px;font-weight:500;line-height:1.1;letter-spacing:.2em;text-transform:uppercase;color:var(--ice)}',
    '.verdict-box-block .verdict-word{color:var(--blue-core)}',
    '.verdict-box-warn .verdict-word{color:var(--blue-core)}',
    '.verdict-sub{font-size:15px;line-height:1.5;color:var(--text)}',
    '.verdict-findings{display:flex;flex-direction:column;gap:10px}',
    '.verdict-finding{padding:16px 18px;display:flex;flex-direction:column;gap:6px}',
    '.verdict-finding-block{border-left:3px solid var(--blue-core)}',
    '.verdict-finding-warn{border-left:2px dashed var(--blue-core)}',
    '.verdict-finding-head{display:flex;align-items:baseline;justify-content:space-between;gap:14px;flex-wrap:wrap}',
    '.verdict-finding-title{font-size:15px;font-weight:500;line-height:1.35;color:var(--ice)}',
    '.verdict-finding-code{font-family:var(--mono);font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--blue-core);text-decoration:none;white-space:nowrap}',
    '.verdict-finding-code:hover{text-decoration:underline}',
    '.verdict-finding-msg{font-size:14px;line-height:1.55;color:var(--text-dim)}',
    '.verdict-finding-detail{font-family:var(--mono);font-size:12px;line-height:1.5;color:var(--ice);word-break:break-all;margin-top:2px}',
    '.verdict-facts{display:flex;flex-direction:column;gap:6px;padding-top:4px}',
    '.verdict-facts-line{font-family:var(--mono);font-size:11px;letter-spacing:.1em;text-transform:uppercase;line-height:1.6;color:var(--text-dim);display:flex;flex-wrap:wrap;gap:6px 16px}',
    '.verdict-stale-note{font-size:13px;line-height:1.5;color:var(--text-dim)}',
    '.verdict-footer-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:4px}',
    '@media (max-width:600px){.verdict-kv-row{grid-template-columns:1fr;gap:4px}}',
  ].join('');
  document.head.appendChild(style);
}

function isKnownSmartAccount(addr) {
  if (typeof addr !== 'string') return false;
  return KNOWN_SMART_SET.has(addr.trim().toLowerCase());
}

export function makeFinding(code, overrides = {}) {
  const base = FINDINGS[code] || {
    severity: 'warn',
    title: code,
    message: '',
  };
  let severity = overrides.severity || base.severity;
  if (code === 'EIP7702_DELEGATION' && overrides.delegate && isKnownSmartAccount(overrides.delegate)) {
    severity = 'warn';
  }
  return {
    code,
    severity,
    title: overrides.title || base.title,
    message: overrides.message || base.message,
    detail: overrides.detail || null,
  };
}

export function verdict(findings = []) {
  if (!Array.isArray(findings) || findings.length === 0) return 'ALLOW';

  let hasWarn = false;
  for (const item of findings) {
    const code = typeof item === 'string' ? item : item?.code;
    const sev =
      (typeof item === 'object' && item?.severity) ||
      (code && FINDINGS[code]?.severity) ||
      'warn';
    if (sev === 'block') return 'BLOCK';
    hasWarn = true;
  }
  return hasWarn ? 'WARN' : 'ALLOW';
}

function sortFindings(findings = []) {
  const list = findings.map((item) =>
    typeof item === 'string' ? makeFinding(item) : makeFinding(item.code, item)
  );
  const seen = new Set();
  const deduped = [];
  for (const f of list) {
    const key = `${f.code}::${f.detail || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(f);
  }
  return deduped.sort((a, b) => {
    if (a.severity === b.severity) return 0;
    return a.severity === 'block' ? -1 : 1;
  });
}

function roleClass(role) {
  if (role === 'selector') return 'verdict-part-hex verdict-role-selector';
  if (role === 'address') return 'verdict-part-hex verdict-role-address';
  if (role === 'padding') return 'verdict-part-hex verdict-role-padding';
  return 'verdict-part-hex verdict-role-amount';
}

function formatFactValue(val) {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (Array.isArray(val)) return `${val.length} item(s)`;
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    } catch {
      return String(val);
    }
  }
  return String(val);
}

function buildRawPanel(result) {
  const headerLabel = result.rawLabel || result.kind || 'Request';
  const copyText = result.rawText || '';

  const head = el('div', { class: 'verdict-raw-head' }, [
    el('span', { class: 'mono verdict-raw-label' }, headerLabel),
    copyButton(copyText),
  ]);

  let body;
  if (result.kind === 'SIGNATURE' && Array.isArray(result.signatureFields) && result.signatureFields.length > 0) {
    body = el(
      'div',
      { class: 'verdict-kv-list' },
      result.signatureFields.map(([k, v]) =>
        el('div', { class: 'verdict-kv-row' }, [
          el('span', { class: 'verdict-kv-key' }, String(k)),
          el('span', { class: 'verdict-kv-val' }, formatFactValue(v)),
        ])
      )
    );
  } else if (Array.isArray(result.parts) && result.parts.length > 0) {
    body = el(
      'div',
      { class: 'verdict-parts' },
      result.parts.map((part) =>
        el('div', { class: 'verdict-part' }, [
          el('code', { class: roleClass(part.role) }, String(part.hex || '')),
          el('p', { class: 'verdict-part-note' }, String(part.note || '')),
        ])
      )
    );
  } else if (Array.isArray(result.summaryFields) && result.summaryFields.length > 0) {
    body = el(
      'div',
      { class: 'verdict-kv-list' },
      result.summaryFields.map(([k, v]) =>
        el('div', { class: 'verdict-kv-row' }, [
          el('span', { class: 'verdict-kv-key' }, String(k)),
          el('span', { class: 'verdict-kv-val' }, formatFactValue(v)),
        ])
      )
    );
  } else {
    body = el('div', { class: 'verdict-parts' }, [
      el('div', { class: 'verdict-part' }, [
        el('code', { class: 'verdict-part-hex verdict-role-amount' }, copyText),
      ]),
    ]);
  }

  return el('div', { class: 'panel verdict-raw-panel' }, [head, body]);
}

function buildVerdictBox(v) {
  const cls =
    v === 'BLOCK'
      ? 'verdict-box verdict-box-block'
      : v === 'WARN'
        ? 'verdict-box verdict-box-warn'
        : 'verdict-box verdict-box-allow';

  return el('div', { class: cls }, [
    el('div', { class: 'verdict-word' }, v),
    el('p', { class: 'verdict-sub' }, VERDICT_SUBTITLES[v] || VERDICT_SUBTITLES.BLOCK),
  ]);
}

function buildFindingsList(sorted) {
  if (sorted.length === 0) return null;

  return el(
    'div',
    { class: 'verdict-findings' },
    sorted.map((f) => {
      const cls =
        f.severity === 'block'
          ? 'panel verdict-finding verdict-finding-block'
          : 'panel verdict-finding verdict-finding-warn';

      const children = [
        el('div', { class: 'verdict-finding-head' }, [
          el('h3', { class: 'verdict-finding-title' }, f.title),
          el('a', { class: 'verdict-finding-code', href: `docs.html#${f.code.toLowerCase()}` }, f.code),
        ]),
        el('p', { class: 'verdict-finding-msg' }, f.message),
      ];

      if (f.detail) {
        children.push(el('p', { class: 'verdict-finding-detail' }, String(f.detail)));
      }

      return el('article', { class: cls }, children);
    })
  );
}

function buildFactsStrip(result) {
  const items = [];
  const simLevel = result.simLevel;
  const blk = result.blockNumber;

  if (simLevel === 1 || simLevel === 2) {
    items.push(blk !== null && blk !== undefined ? `Simulated at block ${blk.toString()}` : 'Simulated at latest block');
  } else if (simLevel === 0) {
    items.push('Simulation could not run');
  } else if (blk !== null && blk !== undefined) {
    items.push(`Block ${blk.toString()}`);
  }

  if (simLevel === 2) {
    items.push('Simulation unavailable on this node');
  }

  if (Array.isArray(result.extraFacts)) {
    for (const fact of result.extraFacts) {
      if (fact) items.push(String(fact));
    }
  }

  const checkedAt = result.checkedAt instanceof Date ? result.checkedAt : new Date(result.checkedAt || Date.now());
  const timeText = checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  items.push(`Checked at ${timeText}`);

  return el('div', { class: 'verdict-facts' }, [
    el(
      'div',
      { class: 'verdict-facts-line' },
      items.map((item) => el('span', {}, item))
    ),
    el('p', { class: 'verdict-stale-note' }, 'The chain moves on. Check again if you come back later.'),
  ]);
}

function saveReportPrefill(result, computedVerdict, sortedFindings) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(
      REPORT_KEY,
      JSON.stringify({
        kind: result.reportKind || result.kind || '',
        value: result.reportValue || result.rawText || '',
        verdict: computedVerdict,
        findings: sortedFindings.map((f) => f.code),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function pushHistory(result, computedVerdict) {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const current = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(current) ? current : [];
    const inputText = String(result.rawText || '').trim();
    if (!inputText) return;

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: result.kind || 'REQUEST',
      preview: inputText.slice(0, 42),
      verdict: computedVerdict,
      at: Date.now(),
      input: inputText,
    };

    const next = [entry, ...list.filter((item) => item?.id !== entry.id)].slice(0, MAX_HISTORY);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function render(result, container, options = {}) {
  if (!container) return 'BLOCK';
  injectStyles();

  container.setAttribute('aria-live', 'polite');

  const sortedFindings = sortFindings(result?.findings || []);
  const computedVerdict = verdict(sortedFindings);

  const stack = el('div', { class: 'verdict-stack' });
  stack.appendChild(buildRawPanel(result || {}));
  stack.appendChild(buildVerdictBox(computedVerdict));

  const findingsList = buildFindingsList(sortedFindings);
  if (findingsList) {
    stack.appendChild(findingsList);
  }

  stack.appendChild(buildFactsStrip(result || {}));

  if (computedVerdict === 'BLOCK' || computedVerdict === 'WARN') {
    const reportLink = el(
      'a',
      {
        class: 'btn',
        href: 'threats.html#report',
        onClick: () => saveReportPrefill(result || {}, computedVerdict, sortedFindings),
      },
      'Report this'
    );
    stack.appendChild(el('div', { class: 'verdict-footer-row' }, [reportLink]));
  }

  container.replaceChildren(stack);

  if (options.recordHistory !== false) {
    pushHistory(result || {}, computedVerdict);
  }

  if (result?.tokenContract && result?.tokenAddress) {
    recordTokenLookup(result.tokenAddress, result.tokenSymbol || null, computedVerdict);
  }

  return computedVerdict;
}
