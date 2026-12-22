import { qs, el, short, toast } from './ui.js';

const CHAIN_ID_HEX = '0x1237';
const CHAIN_NAME = 'Robinhood Chain';
const RPC_URL = 'https://rpc.mainnet.chain.robinhood.com';
const NATIVE_CURRENCY = { name: 'Ether', symbol: 'ETH', decimals: 18 };
const STORAGE_KEY = 'nelu.wallet';
const RPC_TIMEOUT_MS = 12000;
const WALLETCONNECT_PROJECT_ID = '10e1534b4ca2da97d9ae740d9613e2c4';
const APPROVAL_SELECTORS = new Set(['0x095ea7b3', '0xa22cb465', '0x39509351']);

const providers = new Map();
const listeners = new Set();

const state = {
  address: null,
  chainId: null,
  connected: false,
  wrongChain: false,
  provider: null,
};

let activeRdns = null;
let boundProvider = null;
let onAccountsRef = null;
let onChainRef = null;
let rpcId = 0;
let autoReconnectAttempted = false;
let activeModalCleanup = null;
let activeMenuCleanup = null;

function injectStyles() {
  if (typeof document === 'undefined' || qs('#nelu-wallet-styles')) return;
  const style = document.createElement('style');
  style.id = 'nelu-wallet-styles';
  style.textContent = [
    '.wallet-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--blue-core);flex-shrink:0}',
    '.wallet-backdrop{position:fixed;inset:0;z-index:90;background:rgba(0,0,0,.76);display:flex;align-items:center;justify-content:center;padding:16px}',
    '.wallet-modal{width:min(420px,92vw);padding:22px;display:flex;flex-direction:column;gap:16px}',
    '.wallet-modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px}',
    '.wallet-modal-title{font-size:19px;font-weight:500;color:var(--ice);line-height:1.25}',
    '.wallet-close{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:1px solid var(--line);border-radius:6px;background:transparent;color:var(--text-dim);font:500 16px var(--sans);cursor:pointer;transition:color .2s,border-color .2s,background .2s}',
    '.wallet-close:hover{color:var(--ice);border-color:var(--blue-core);background:rgba(0,80,240,.16)}',
    '.wallet-list{display:flex;flex-direction:column;gap:8px}',
    '.wallet-row{width:100%;height:52px;padding:0 14px;display:flex;align-items:center;gap:12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--text);font:400 14.5px var(--sans);text-align:left;cursor:pointer;transition:background .2s,border-color .2s}',
    '.wallet-row:hover{background:rgba(0,80,240,.16);border-color:var(--blue-core)}',
    '.wallet-icon{width:24px;height:24px;border-radius:4px;object-fit:contain;flex-shrink:0;display:block}',
    '.wallet-chevron{margin-left:auto;width:7px;height:7px;border-right:1.3px solid var(--text-dim);border-bottom:1.3px solid var(--text-dim);transform:rotate(-45deg);flex-shrink:0}',
    '.wallet-empty{font-size:14px;line-height:1.55;color:var(--text-dim)}',
    '.wallet-menu{position:fixed;z-index:190;width:min(260px,calc(100vw - 32px));padding:10px;display:flex;flex-direction:column;gap:4px}',
    '.wallet-menu-item{width:100%;min-height:40px;padding:8px 12px;display:flex;align-items:center;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--text);font:400 14px var(--sans);text-align:left;cursor:pointer;text-decoration:none;transition:background .2s,border-color .2s}',
    '.wallet-menu-item:hover{background:rgba(0,80,240,.16);border-color:var(--line)}',
    '.wallet-menu-note{padding:8px 12px 4px;border-top:1px solid var(--line);margin-top:4px;font-size:12px;line-height:1.45;color:var(--text-dim)}',
    '.wallet-confirm-meta{display:flex;flex-direction:column;gap:12px;padding:14px;border:1px solid var(--line);border-radius:8px;background:var(--blue-ink)}',
    '.wallet-confirm-row{display:flex;flex-direction:column;gap:4px}',
    '.wallet-confirm-val{font-size:13.5px;line-height:1.45;color:var(--ice);word-break:break-all}',
    '.wallet-confirm-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:4px}',
  ].join('');
  document.head.appendChild(style);
}

function normalizeChainId(chainId) {
  if (typeof chainId === 'number') return `0x${chainId.toString(16)}`.toLowerCase();
  if (typeof chainId === 'string') return chainId.trim().toLowerCase();
  return '';
}

function getErrorCode(err) {
  if (!err || typeof err !== 'object') return undefined;
  return err.code ?? err?.data?.originalError?.code ?? err?.cause?.code;
}

function getErrorMessage(err) {
  if (!err) return 'Wallet request failed.';
  if (typeof err === 'string') return err;
  return err.shortMessage || err.message || 'Wallet request failed.';
}

function handleProviderError(err) {
  if (getErrorCode(err) === 4001) {
    toast('Cancelled in wallet', 'info');
    return;
  }
  toast(getErrorMessage(err), 'error');
}

function notify() {
  renderConnectButton();
  const snapshot = getState();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      // Keep other subscribers running
    }
  }
}

function removeProviderListeners() {
  if (!boundProvider) return;
  if (onAccountsRef) {
    boundProvider.removeListener?.('accountsChanged', onAccountsRef);
    boundProvider.off?.('accountsChanged', onAccountsRef);
  }
  if (onChainRef) {
    boundProvider.removeListener?.('chainChanged', onChainRef);
    boundProvider.off?.('chainChanged', onChainRef);
  }
  boundProvider = null;
  onAccountsRef = null;
  onChainRef = null;
}

function attachProviderListeners(provider) {
  removeProviderListeners();
  if (!provider || typeof provider.on !== 'function') return;

  onAccountsRef = (accounts) => {
    if (!Array.isArray(accounts) || accounts.length === 0) {
      disconnect();
      return;
    }
    state.address = accounts[0];
    state.connected = true;
    notify();
  };

  onChainRef = (chainId) => {
    const normalized = normalizeChainId(chainId);
    state.chainId = normalized;
    state.wrongChain = normalized !== CHAIN_ID_HEX;
    notify();
  };

  provider.on('accountsChanged', onAccountsRef);
  provider.on('chainChanged', onChainRef);
  boundProvider = provider;
}

function setConnectedState(provider, rdns, address, chainId) {
  const normalizedChain = normalizeChainId(chainId);
  state.provider = provider;
  state.address = address;
  state.chainId = normalizedChain;
  state.connected = Boolean(address);
  state.wrongChain = normalizedChain !== CHAIN_ID_HEX;
  activeRdns = rdns;

  if (rdns) {
    try {
      localStorage.setItem(STORAGE_KEY, rdns);
    } catch {
      // Ignore storage failures
    }
  }

  attachProviderListeners(provider);
  notify();
}

export function getState() {
  return { ...state };
}

export function onChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function disconnect() {
  closeAccountMenu();
  removeProviderListeners();
  activeRdns = null;
  state.address = null;
  state.chainId = null;
  state.connected = false;
  state.wrongChain = false;
  state.provider = null;

  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage failures
  }

  notify();
}

export function requireChain() {
  if (!state.connected || !state.provider) {
    throw new Error('Connect a wallet first.');
  }
  if (state.wrongChain) {
    throw new Error('Switch to Robinhood Chain to continue.');
  }
}

export async function rpc(method, params = []) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);

  try {
    const response = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++rpcId,
        method,
        params,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`RPC HTTP ${response.status}`);
    }

    const payload = await response.json();
    if (payload.error) {
      throw new Error(payload.error.message || 'RPC error');
    }

    return payload.result;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('RPC request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function formatEthBigInt(rawValue) {
  let wei = 0n;
  try {
    wei = rawValue !== undefined && rawValue !== null && rawValue !== '' ? BigInt(rawValue) : 0n;
  } catch {
    wei = 0n;
  }
  const whole = wei / 1000000000000000000n;
  const frac = wei % 1000000000000000000n;
  if (frac === 0n) return `${whole.toString()} ETH`;
  const trimmed = frac.toString().padStart(18, '0').replace(/0+$/, '');
  return `${whole.toString()}.${trimmed} ETH`;
}

function describeTx(tx) {
  if (tx && typeof tx._description === 'string' && tx._description.trim()) {
    return tx._description.trim();
  }
  const data = typeof tx?.data === 'string' ? tx.data.trim() : '';
  if (!data || data === '0x') {
    return 'Send native ETH directly to this recipient address.';
  }
  return 'Send a contract call with attached data to this address.';
}

function trapFocus(container, onEscape) {
  const getFocusable = () =>
    Array.from(
      container.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
      return;
    }
    if (event.key !== 'Tab') return;

    const items = getFocusable();
    if (items.length === 0) {
      event.preventDefault();
      return;
    }

    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || !container.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !container.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  return () => document.removeEventListener('keydown', onKeyDown);
}

function showTxConfirmPanel(tx) {
  injectStyles();
  if (activeModalCleanup) activeModalCleanup();

  return new Promise((resolve) => {
    const returnTarget = qs('#connect') || document.activeElement;
    let settled = false;

    const backdrop = el('div', { class: 'wallet-backdrop' });
    const card = el('div', {
      class: 'panel wallet-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'nelu-tx-confirm-title',
    });

    const closeBtn = el(
      'button',
      {
        type: 'button',
        class: 'wallet-close',
        'aria-label': 'Close',
        onClick: () => finish(false),
      },
      '×'
    );

    const head = el('div', { class: 'wallet-modal-head' }, [
      el('h2', { id: 'nelu-tx-confirm-title', class: 'wallet-modal-title' }, 'Confirm transaction'),
      closeBtn,
    ]);

    const amountText = formatEthBigInt(tx?.value);
    const recipientText = tx?.to ? String(tx.to) : 'Contract deployment (no recipient address)';
    const actionText = describeTx(tx);

    const meta = el('div', { class: 'wallet-confirm-meta' }, [
      el('div', { class: 'wallet-confirm-row' }, [
        el('span', { class: 'mono', style: { color: 'var(--text-dim)' } }, 'Amount'),
        el('span', { class: 'wallet-confirm-val' }, amountText),
      ]),
      el('div', { class: 'wallet-confirm-row' }, [
        el('span', { class: 'mono', style: { color: 'var(--text-dim)' } }, 'Recipient'),
        el('code', { class: 'wallet-confirm-val', style: { fontFamily: 'var(--mono)' } }, recipientText),
      ]),
      el('div', { class: 'wallet-confirm-row' }, [
        el('span', { class: 'mono', style: { color: 'var(--text-dim)' } }, 'Network'),
        el('span', { class: 'wallet-confirm-val' }, CHAIN_NAME),
      ]),
      el('div', { class: 'wallet-confirm-row' }, [
        el('span', { class: 'mono', style: { color: 'var(--text-dim)' } }, 'Action'),
        el('span', { class: 'wallet-confirm-val' }, actionText),
      ]),
    ]);

    const cancelBtn = el(
      'button',
      { type: 'button', class: 'btn', onClick: () => finish(false) },
      'Cancel'
    );
    const confirmBtn = el(
      'button',
      { type: 'button', class: 'btn btn-primary', onClick: () => finish(true) },
      'Confirm in wallet'
    );

    const actions = el('div', { class: 'wallet-confirm-actions' }, [cancelBtn, confirmBtn]);

    card.appendChild(head);
    card.appendChild(meta);
    card.appendChild(actions);
    backdrop.appendChild(card);

    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(false);
    });

    const untrap = trapFocus(card, () => finish(false));

    function finish(confirmed) {
      if (settled) return;
      settled = true;
      untrap();
      backdrop.remove();
      activeModalCleanup = null;
      if (returnTarget && typeof returnTarget.focus === 'function') {
        returnTarget.focus();
      }
      resolve(confirmed);
    }

    activeModalCleanup = () => finish(false);
    document.body.appendChild(backdrop);
    cancelBtn.focus();
  });
}

export async function request(method, params = []) {
  try {
    requireChain();
  } catch (err) {
    toast(getErrorMessage(err), 'error');
    return null;
  }

  let cleanParams = params;

  if (method === 'eth_sendTransaction') {
    const tx = Array.isArray(params) ? params[0] : params;
    const dataPrefix = typeof tx?.data === 'string' ? tx.data.slice(0, 10).toLowerCase() : '';
    if (APPROVAL_SELECTORS.has(dataPrefix)) {
      toast('Nelu never requests token approvals.', 'error');
      return null;
    }

    const confirmed = await showTxConfirmPanel(tx || {});
    if (!confirmed) {
      toast('Cancelled in wallet', 'info');
      return null;
    }

    if (tx && typeof tx === 'object') {
      const sanitizedTx = { ...tx };
      delete sanitizedTx._description;
      cleanParams = Array.isArray(params) ? [sanitizedTx, ...params.slice(1)] : [sanitizedTx];
    }
  }

  try {
    return await state.provider.request({ method, params: cleanParams });
  } catch (err) {
    handleProviderError(err);
    return null;
  }
}

async function switchToRobinhoodChain(provider) {
  try {
    const current = normalizeChainId(await provider.request({ method: 'eth_chainId' }));
    if (current === CHAIN_ID_HEX) return CHAIN_ID_HEX;

    try {
      await provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: CHAIN_ID_HEX }],
      });
    } catch (switchErr) {
      if (getErrorCode(switchErr) === 4902) {
        await provider.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: CHAIN_ID_HEX,
              chainName: CHAIN_NAME,
              rpcUrls: [RPC_URL],
              nativeCurrency: NATIVE_CURRENCY,
            },
          ],
        });
        await provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: CHAIN_ID_HEX }],
        });
      } else {
        throw switchErr;
      }
    }

    return normalizeChainId(await provider.request({ method: 'eth_chainId' }));
  } catch (err) {
    handleProviderError(err);
    try {
      return normalizeChainId(await provider.request({ method: 'eth_chainId' }));
    } catch {
      return '';
    }
  }
}

function buildFallbackIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '2.5');
  rect.setAttribute('y', '5.5');
  rect.setAttribute('width', '19');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '2.5');
  rect.setAttribute('stroke', 'currentColor');
  rect.setAttribute('stroke-width', '1.5');

  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('cx', '17');
  dot.setAttribute('cy', '12');
  dot.setAttribute('r', '1.5');
  dot.setAttribute('fill', '#00A3FF');

  svg.appendChild(rect);
  svg.appendChild(dot);
  return svg;
}

function createProviderIcon(iconSrc) {
  if (typeof iconSrc === 'string' && iconSrc.trim()) {
    const img = el('img', {
      class: 'wallet-icon',
      src: iconSrc,
      width: '24',
      height: '24',
      alt: '',
      'aria-hidden': 'true',
    });
    img.addEventListener('error', () => {
      img.replaceWith(buildFallbackIcon());
    });
    return img;
  }
  return buildFallbackIcon();
}

function ensureFallbackProvider() {
  if (providers.size === 0 && typeof window !== 'undefined' && window.ethereum) {
    providers.set('browser.ethereum', {
      info: {
        uuid: 'browser-wallet',
        name: 'Browser wallet',
        icon: '',
        rdns: 'browser.ethereum',
      },
      provider: window.ethereum,
    });
  }
}

async function connectWithDetail(detail) {
  const { info, provider } = detail;
  try {
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    if (!Array.isArray(accounts) || accounts.length === 0) {
      toast('No account returned by wallet.', 'error');
      return null;
    }

    const address = accounts[0];
    let chainId = normalizeChainId(await provider.request({ method: 'eth_chainId' }));
    if (chainId !== CHAIN_ID_HEX) {
      chainId = await switchToRobinhoodChain(provider);
    }

    const rdns = info?.rdns || info?.uuid || info?.name || 'browser.ethereum';
    setConnectedState(provider, rdns, address, chainId);
    return address;
  } catch (err) {
    handleProviderError(err);
    return null;
  }
}

function buildWalletConnectIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M6.2 9.4a8.2 8.2 0 0 1 11.6 0m-9.2 3.2 2.4 2.4 2-2 2 2 2.4-2.4'
  );
  path.setAttribute('stroke', '#00A3FF');
  path.setAttribute('stroke-width', '1.7');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');

  svg.appendChild(path);
  return svg;
}

let appKitInstance = null;

async function loadWalletConnectModal() {
  if (appKitInstance) return appKitInstance;

  const { createAppKit } = await import(/* @vite-ignore */ 'https://esm.sh/@reown/appkit');
  const robinhoodNetwork = {
    id: 4663,
    caipNetworkId: 'eip155:4663',
    chainNamespace: 'eip155',
    name: CHAIN_NAME,
    nativeCurrency: NATIVE_CURRENCY,
    rpcUrls: {
      default: { http: [RPC_URL] },
    },
  };

  appKitInstance = createAppKit({
    projectId: WALLETCONNECT_PROJECT_ID,
    networks: [robinhoodNetwork],
    defaultNetwork: robinhoodNetwork,
    metadata: {
      name: 'Nelu Protocol',
      description: 'Read what a wallet request really does before you sign it. Built for Robinhood Chain.',
      url: typeof location !== 'undefined' ? location.origin : '',
      icons: [],
    },
  });

  return appKitInstance;
}

function connectWithWalletConnect(onBeforeOpen, onSettled) {
  return loadWalletConnectModal()
    .then(async (modal) => {
      onBeforeOpen();

      let resolved = false;
      const trySyncAppKit = async () => {
        if (resolved) return;
        const wcProvider = modal.getWalletProvider?.();
        const addr = modal.getAddress?.();
        if (!wcProvider || !addr) return;
        resolved = true;
        let chainId = CHAIN_ID_HEX;
        try {
          if (typeof wcProvider.request === 'function') {
            chainId = normalizeChainId(await wcProvider.request({ method: 'eth_chainId' })) || CHAIN_ID_HEX;
          }
        } catch {
          chainId = CHAIN_ID_HEX;
        }
        setConnectedState(wcProvider, 'walletconnect', addr, chainId);
        onSettled(addr);
      };

      modal.subscribeProviders?.(() => {
        trySyncAppKit();
      });
      modal.subscribeAccount?.(() => {
        trySyncAppKit();
      });

      await modal.open?.();
      await trySyncAppKit();
      if (!resolved) {
        onSettled(state.address || null);
      }
    })
    .catch(() => {
      toast('QR connect unavailable', 'error');
    });
}

export function connect() {
  injectStyles();
  closeAccountMenu();
  if (activeModalCleanup) activeModalCleanup();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
  }
  ensureFallbackProvider();

  return new Promise((resolve) => {
    const returnTarget = qs('#connect') || document.activeElement;
    let settled = false;

    const backdrop = el('div', { class: 'wallet-backdrop' });
    const card = el('div', {
      class: 'panel wallet-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'nelu-connect-title',
    });

    const closeBtn = el(
      'button',
      {
        type: 'button',
        class: 'wallet-close',
        'aria-label': 'Close',
        onClick: () => finish(null),
      },
      '×'
    );

    const head = el('div', { class: 'wallet-modal-head' }, [
      el('h2', { id: 'nelu-connect-title', class: 'wallet-modal-title' }, 'Connect a wallet'),
      closeBtn,
    ]);

    card.appendChild(head);

    const listWrap = el('div', { class: 'wallet-list' });
    const discovered = Array.from(providers.values());

    if (discovered.length === 0) {
      listWrap.appendChild(
        el(
          'p',
          { class: 'wallet-empty' },
          'No wallet found in this browser. Install MetaMask, Rabby or OKX Wallet and reload.'
        )
      );
    } else {
      for (const detail of discovered) {
        const row = el(
          'button',
          {
            type: 'button',
            class: 'wallet-row',
            onClick: async () => {
              closeOnly();
              const addr = await connectWithDetail(detail);
              finish(addr);
            },
          },
          [
            createProviderIcon(detail.info?.icon),
            el('span', {}, detail.info?.name || 'Wallet'),
            el('span', { class: 'wallet-chevron', 'aria-hidden': 'true' }),
          ]
        );
        listWrap.appendChild(row);
      }
    }

    const wcRow = el(
      'button',
      {
        type: 'button',
        class: 'wallet-row',
        onClick: async () => {
          wcRow.disabled = true;
          await connectWithWalletConnect(
            () => closeOnly(),
            (addr) => finish(addr)
          );
          if (backdrop.isConnected) {
            wcRow.disabled = false;
          }
        },
      },
      [
        buildWalletConnectIcon(),
        el('span', {}, 'WalletConnect'),
        el('span', { class: 'wallet-chevron', 'aria-hidden': 'true' }),
      ]
    );
    listWrap.appendChild(wcRow);

    card.appendChild(listWrap);
    backdrop.appendChild(card);

    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(null);
    });

    const untrap = trapFocus(card, () => finish(null));

    function closeOnly() {
      untrap();
      backdrop.remove();
      activeModalCleanup = null;
      if (returnTarget && typeof returnTarget.focus === 'function') {
        returnTarget.focus();
      }
    }

    function finish(result) {
      if (settled) return;
      settled = true;
      closeOnly();
      resolve(result);
    }

    activeModalCleanup = () => finish(null);
    document.body.appendChild(backdrop);

    const firstRow = qs('.wallet-row', card);
    if (firstRow) {
      firstRow.focus();
    } else {
      closeBtn.focus();
    }
  });
}

function closeAccountMenu() {
  if (activeMenuCleanup) {
    activeMenuCleanup();
    activeMenuCleanup = null;
  }
}

function openAccountMenu(anchor) {
  injectStyles();
  if (activeMenuCleanup) {
    closeAccountMenu();
    return;
  }

  const rect = anchor.getBoundingClientRect();
  const menu = el('div', {
    class: 'panel wallet-menu',
    role: 'menu',
    'aria-label': 'Wallet menu',
    style: {
      top: `${Math.round(rect.bottom + 8)}px`,
      right: `${Math.max(16, Math.round(window.innerWidth - rect.right))}px`,
    },
  });

  const copyItem = el(
    'button',
    {
      type: 'button',
      class: 'wallet-menu-item',
      role: 'menuitem',
      onClick: async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText && state.address) {
            await navigator.clipboard.writeText(state.address);
            toast('Copied');
          } else {
            toast('Clipboard unavailable', 'error');
          }
        } catch {
          toast('Could not copy to clipboard', 'error');
        }
        closeAccountMenu();
      },
    },
    'Copy address'
  );

  const accountItem = el(
    'a',
    {
      class: 'wallet-menu-item',
      href: 'account.html',
      role: 'menuitem',
    },
    'Account'
  );

  const disconnectItem = el(
    'button',
    {
      type: 'button',
      class: 'wallet-menu-item',
      role: 'menuitem',
      onClick: () => {
        disconnect();
      },
    },
    'Disconnect'
  );

  const note = el(
    'p',
    { class: 'wallet-menu-note' },
    'Disconnecting clears this site only; revoke permissions in your wallet.'
  );

  menu.appendChild(copyItem);
  menu.appendChild(accountItem);
  menu.appendChild(disconnectItem);
  menu.appendChild(note);
  document.body.appendChild(menu);

  const onDocClick = (event) => {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) {
      closeAccountMenu();
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAccountMenu();
      anchor.focus();
    }
  };

  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeyDown);

  activeMenuCleanup = () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKeyDown);
    menu.remove();
  };

  copyItem.focus();
}

function renderConnectButton() {
  if (typeof document === 'undefined') return;
  const btn = qs('#connect');
  if (!btn) return;

  injectStyles();
  btn.replaceChildren();

  if (!state.connected) {
    btn.textContent = 'Connect wallet';
    return;
  }

  if (state.wrongChain) {
    btn.textContent = 'Wrong network';
    return;
  }

  btn.appendChild(el('span', { class: 'wallet-dot', 'aria-hidden': 'true' }));
  btn.appendChild(document.createTextNode(short(state.address)));
}

function bindConnectButton() {
  const btn = qs('#connect');
  if (!btn) return;

  renderConnectButton();
  btn.addEventListener('click', async () => {
    if (!state.connected) {
      await connect();
      return;
    }
    if (state.wrongChain && state.provider) {
      const chainId = await switchToRobinhoodChain(state.provider);
      if (chainId) {
        state.chainId = chainId;
        state.wrongChain = chainId !== CHAIN_ID_HEX;
        notify();
      }
      return;
    }
    openAccountMenu(btn);
  });
}

async function trySilentReconnect(detail, key) {
  if (autoReconnectAttempted || state.connected) return;
  autoReconnectAttempted = true;
  try {
    const accounts = await detail.provider.request({ method: 'eth_accounts' });
    if (!Array.isArray(accounts) || accounts.length === 0) return;
    const chainId = normalizeChainId(await detail.provider.request({ method: 'eth_chainId' }));
    setConnectedState(detail.provider, key, accounts[0], chainId);
  } catch {
    // Silent reconnect should never surface unsolicited errors on load
  }
}

function initDiscovery() {
  let storedRdns = null;
  try {
    storedRdns = localStorage.getItem(STORAGE_KEY);
  } catch {
    storedRdns = null;
  }

  window.addEventListener('eip6963:announceProvider', (event) => {
    const detail = event?.detail;
    if (!detail || !detail.info || !detail.provider) return;
    const key = detail.info.rdns || detail.info.uuid || detail.info.name;
    if (!key) return;
    providers.set(key, detail);

    if (storedRdns && key === storedRdns) {
      trySilentReconnect(detail, key);
    }
  });

  window.dispatchEvent(new Event('eip6963:requestProvider'));

  setTimeout(() => {
    ensureFallbackProvider();
    if (storedRdns && providers.has(storedRdns) && !autoReconnectAttempted) {
      trySilentReconnect(providers.get(storedRdns), storedRdns);
    }
  }, 350);
}

if (typeof window !== 'undefined') {
  initDiscovery();
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    bindConnectButton();
  });
}
