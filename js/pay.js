import { qs, qsa, el, copyButton } from './ui.js';
import { connect, getState, onChange, requireChain, rpc } from './wallet.js';

const PAYMENTS = '0x4bA2b0B498CD55cc500b1729Fb1968A2c181E79D';   // NeluPayments, deployed on chain 4663
const REGISTRY = '0x7Ab1134F1594145f85CE74D223f4C60096B8Bcb8';   // NeluRegistry

const CHAIN_ID = 4663;
const CHAIN_LABEL = 'Robinhood Chain (4663)';
const KEYS_STORAGE_KEY = 'nelu.keys';
const WEI_PER_ETH = 10n ** 18n;
const THIRTY_DAYS_SEC = 30n * 86400n;
const RECEIPT_POLL_INTERVAL_MS = 3000;
const RECEIPT_POLL_TIMEOUT_MS = 90000;

const SELECTOR_BALANCE_OF = '0x70a08231';
const SELECTOR_DEPOSIT = '0xd0e30db0';
const SELECTOR_WITHDRAW = '0x2e1a7d4d';
const SELECTOR_NONCE_OF = '0xed2a2d64';
const APPROVAL_SELECTORS = new Set(['0x095ea7b3', '0xa22cb465', '0x39509351']);

let sessionSignature = null;
let sessionAddress = null;
let currentBalanceWei = null;
let activePollRun = 0;
let txInFlight = false;
let signInInFlight = false;
let activeConfirmCleanup = null;

function isAddress(addr) {
  return typeof addr === 'string' && /^0x[0-9a-fA-F]{40}$/.test(addr.trim());
}

function padAddress32(addr) {
  if (!isAddress(addr)) throw new Error('Invalid address');
  return addr.trim().toLowerCase().slice(2).padStart(64, '0');
}

function padUint256(val) {
  const big = typeof val === 'bigint' ? val : BigInt(val);
  if (big < 0n || big >= 1n << 256n) {
    throw new Error('Amount out of uint256 range');
  }
  return big.toString(16).padStart(64, '0');
}

function parseEthToWei(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter an amount in ETH.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter an amount in ETH.' };
  }
  if (!/^\d*\.?\d*$/.test(trimmed) || trimmed === '.') {
    return { ok: false, error: 'Enter an amount using digits and an optional decimal point.' };
  }

  const parts = trimmed.split('.');
  const wholeRaw = parts[0] || '0';
  const fracRaw = parts[1] || '';

  if (fracRaw.length > 18) {
    return { ok: false, error: 'ETH amounts cannot have more than 18 decimal places.' };
  }

  const wei = BigInt(wholeRaw) * WEI_PER_ETH + BigInt(fracRaw.padEnd(18, '0') || '0');
  if (wei <= 0n) {
    return { ok: false, error: 'Enter an amount greater than 0 ETH.' };
  }

  return {
    ok: true,
    wei,
    eth: formatWeiExact(wei),
  };
}

function formatWeiTo6(wei) {
  const big = typeof wei === 'bigint' ? wei : BigInt(wei ?? 0n);
  if (big < 0n) return '0.000000';
  const whole = big / WEI_PER_ETH;
  const rem = big % WEI_PER_ETH;
  const frac = rem.toString().padStart(18, '0').slice(0, 6);
  return `${whole.toString()}.${frac}`;
}

function formatWeiExact(wei) {
  const big = typeof wei === 'bigint' ? wei : BigInt(wei ?? 0n);
  if (big <= 0n) return '0';
  const whole = big / WEI_PER_ETH;
  const rem = big % WEI_PER_ETH;
  if (rem === 0n) return whole.toString();
  const frac = rem.toString().padStart(18, '0').replace(/0+$/, '');
  return `${whole.toString()}.${frac}`;
}

function encodeDepositCalldata() {
  return SELECTOR_DEPOSIT;
}

function encodeWithdrawCalldata(wei) {
  return SELECTOR_WITHDRAW + padUint256(wei);
}

function buildSignInMessage({ address, nonce, issued }) {
  return [
    'Sign in to Nelu Protocol',
    '',
    `Address: ${address}`,
    `Chain: ${CHAIN_LABEL}`,
    `Nonce: ${nonce}`,
    `Issued: ${issued}`,
    '',
    'This signature proves you own this wallet. It costs no gas, moves nothing, and grants no permission.',
  ].join('\n');
}

function buildSpendTypedData({ user, amountWei, nonce, deadlineSec }) {
  const weiBig = typeof amountWei === 'bigint' ? amountWei : BigInt(amountWei);
  const nonceBig = typeof nonce === 'bigint' ? nonce : BigInt(nonce);
  const deadlineBig = typeof deadlineSec === 'bigint' ? deadlineSec : BigInt(deadlineSec);

  return {
    domain: {
      name: 'Nelu Protocol',
      version: '1',
      chainId: CHAIN_ID,
      verifyingContract: PAYMENTS,
    },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      Spend: [
        { name: 'user', type: 'address' },
        { name: 'amount', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'Spend',
    message: {
      user,
      amount: weiBig.toString(),
      nonce: nonceBig.toString(),
      deadline: deadlineBig.toString(),
    },
  };
}

function humanWalletError(err, fallback = 'The wallet request could not be completed.') {
  if (!err) return fallback;
  const code = err?.code ?? err?.data?.originalError?.code ?? err?.cause?.code;
  if (code === 4001) {
    return 'You cancelled the request in your wallet.';
  }
  if (code === -32002) {
    return 'A wallet prompt is already open. Check your wallet extension.';
  }
  const rawMsg = typeof err === 'string' ? err : String(err?.shortMessage || err?.message || '');
  if (/user rejected|user denied|rejected the request|cancelled/i.test(rawMsg)) {
    return 'You cancelled the request in your wallet.';
  }
  if (/insufficient funds/i.test(rawMsg)) {
    return 'Your wallet does not have enough ETH to cover the amount and gas.';
  }
  if (/wrong chain|switch to robinhood chain/i.test(rawMsg)) {
    return 'Switch to Robinhood Chain to continue.';
  }
  return fallback;
}

function randomHexNonce16() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = '0x';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function utf8ToHex(str) {
  const bytes = new TextEncoder().encode(str);
  let out = '0x';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function formatDeadlineReadable(deadlineSec) {
  const sec = Number(deadlineSec);
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const date = new Date(sec * 1000);
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function containsSecretLikeInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  const words = text.split(/\s+/);
  if ((words.length === 12 || words.length === 24) && words.every((w) => /^[a-z]+$/.test(w))) {
    return true;
  }
  if (/\b(?:seed|mnemonic|recovery\s+phrase|private\s+key)\b/i.test(text)) {
    return true;
  }
  if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(text)) {
    return true;
  }
  return false;
}

function isSignedInForCurrentWallet(walletState) {
  return Boolean(
    walletState?.connected &&
      walletState?.address &&
      sessionSignature &&
      sessionAddress &&
      walletState.address.toLowerCase() === sessionAddress.toLowerCase()
  );
}

function setHiddenMessage(selector, text) {
  const box = qs(selector);
  if (!box) return;
  if (!text) {
    box.textContent = '';
    box.hidden = true;
    return;
  }
  box.textContent = String(text);
  box.hidden = false;
}

function readStoredKeys() {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStoredKeys(items) {
  try {
    localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function trapModalFocus(container, onEscape) {
  const getFocusable = () =>
    Array.from(
      container.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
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

function showConfirmModal({ title, rows, confirmLabel, returnFocusEl }) {
  if (activeConfirmCleanup) activeConfirmCleanup();

  return new Promise((resolve) => {
    let settled = false;
    const active = document.activeElement;
    const returnTarget = active && active !== document.body ? active : returnFocusEl;

    const backdrop = el('div', { class: 'wallet-backdrop' });
    const card = el('div', {
      class: 'panel wallet-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'nelu-account-confirm-title',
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
      el('h2', { id: 'nelu-account-confirm-title', class: 'wallet-modal-title' }, title),
      closeBtn,
    ]);

    const meta = el(
      'div',
      { class: 'wallet-confirm-meta' },
      rows.map(([label, val, monoVal]) =>
        el('div', { class: 'wallet-confirm-row' }, [
          el('span', { class: 'mono', style: { color: 'var(--text-dim)' } }, label),
          monoVal
            ? el('code', { class: 'wallet-confirm-val', style: { fontFamily: 'var(--mono)' } }, val)
            : el('span', { class: 'wallet-confirm-val' }, val),
        ])
      )
    );

    const cancelBtn = el(
      'button',
      { type: 'button', class: 'btn', onClick: () => finish(false) },
      'Cancel'
    );
    const confirmBtn = el(
      'button',
      { type: 'button', class: 'btn btn-primary', onClick: () => finish(true) },
      confirmLabel || 'Confirm in wallet'
    );

    const actions = el('div', { class: 'wallet-confirm-actions' }, [cancelBtn, confirmBtn]);

    card.appendChild(head);
    card.appendChild(meta);
    card.appendChild(actions);
    backdrop.appendChild(card);

    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(false);
    });

    const untrap = trapModalFocus(card, () => finish(false));

    function finish(confirmed) {
      if (settled) return;
      settled = true;
      untrap();
      backdrop.remove();
      activeConfirmCleanup = null;
      if (returnTarget && typeof returnTarget.focus === 'function') {
        returnTarget.focus();
      }
      resolve(confirmed);
    }

    activeConfirmCleanup = () => finish(false);
    document.body.appendChild(backdrop);
    cancelBtn.focus();
  });
}

function syncButtonStates() {
  const walletState = getState();
  const wrongChain = Boolean(walletState.connected && walletState.wrongChain);

  const wrongChainEl = qs('#wrongChainNotice');
  if (wrongChainEl) {
    wrongChainEl.hidden = !wrongChain;
  }

  const controlsDisabled = wrongChain || txInFlight;
  for (const btn of qsa('.quick-amount-btn')) {
    btn.disabled = controlsDisabled;
  }

  const depositSubmit = qs('#depositSubmit');
  if (depositSubmit) depositSubmit.disabled = controlsDisabled;

  const withdrawMax = qs('#withdrawMaxBtn');
  if (withdrawMax) withdrawMax.disabled = controlsDisabled || currentBalanceWei === null;

  const withdrawSubmit = qs('#withdrawSubmit');
  if (withdrawSubmit) withdrawSubmit.disabled = controlsDisabled;

  const keySubmit = qs('#keySubmit');
  if (keySubmit) keySubmit.disabled = controlsDisabled;
}

async function readBalance(address) {
  if (!isAddress(address)) return null;
  const calldata = SELECTOR_BALANCE_OF + padAddress32(address);
  const res = await rpc('eth_call', [{ to: PAYMENTS, data: calldata }, 'latest']);
  if (typeof res !== 'string' || !/^0x[0-9a-fA-F]+$/.test(res.trim())) {
    throw new Error('Invalid balance response');
  }
  return BigInt(res.trim());
}

async function readNonce(address) {
  if (!isAddress(address)) return null;
  const calldata = SELECTOR_NONCE_OF + padAddress32(address);
  const res = await rpc('eth_call', [{ to: PAYMENTS, data: calldata }, 'latest']);
  if (typeof res !== 'string' || !/^0x[0-9a-fA-F]+$/.test(res.trim())) {
    throw new Error('Invalid nonce response');
  }
  return BigInt(res.trim());
}

async function refreshBalance() {
  const walletState = getState();
  const balEl = qs('#accountBalance');
  if (!balEl) return;

  if (!isSignedInForCurrentWallet(walletState)) {
    currentBalanceWei = null;
    balEl.textContent = '—';
    setHiddenMessage('#balanceError', '');
    syncButtonStates();
    return;
  }

  try {
    const wei = await readBalance(walletState.address);
    if (!isSignedInForCurrentWallet(getState())) return;
    currentBalanceWei = wei;
    balEl.textContent = formatWeiTo6(wei);
    setHiddenMessage('#balanceError', '');
  } catch {
    currentBalanceWei = null;
    balEl.textContent = '—';
    setHiddenMessage('#balanceError', 'Could not read your balance from Robinhood Chain.');
  } finally {
    syncButtonStates();
  }
}

function renderTxStatus(containerSelector, message, txHash = null) {
  const box = qs(containerSelector);
  if (!box) return;
  if (!message) {
    box.replaceChildren();
    box.hidden = true;
    return;
  }

  const children = [el('div', {}, String(message))];
  if (txHash) {
    children.push(
      el('div', { class: 'tx-hash-row' }, [
        el('code', { class: 'tx-hash-val' }, txHash),
        copyButton(txHash),
      ])
    );
  }
  box.replaceChildren(...children);
  box.hidden = false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollReceipt(txHash, statusSelector, successText) {
  const myPollRun = ++activePollRun;
  renderTxStatus(statusSelector, 'Waiting for the chain...', txHash);

  const startedAt = Date.now();
  while (Date.now() - startedAt < RECEIPT_POLL_TIMEOUT_MS) {
    if (myPollRun !== activePollRun || !isSignedInForCurrentWallet(getState())) {
      return;
    }

    try {
      const receipt = await rpc('eth_getTransactionReceipt', [txHash]);
      if (myPollRun !== activePollRun || !isSignedInForCurrentWallet(getState())) {
        return;
      }
      if (receipt && typeof receipt === 'object') {
        const ok = receipt.status === '0x1' || receipt.status === 1 || receipt.status === '1';
        if (ok) {
          renderTxStatus(statusSelector, successText, txHash);
          await refreshBalance();
        } else {
          renderTxStatus(statusSelector, 'The transaction failed. No funds moved.', txHash);
        }
        return;
      }
    } catch {
      // Transient RPC poll error: continue polling until 90s deadline
    }

    await sleep(RECEIPT_POLL_INTERVAL_MS);
  }

  if (myPollRun === activePollRun && isSignedInForCurrentWallet(getState())) {
    renderTxStatus(statusSelector, 'Still pending. Your balance updates when it lands.', txHash);
  }
}

async function sendConfirmedTransaction({ tx, confirmTitle, confirmRows, statusSelector, successText, triggerEl }) {
  try {
    requireChain();
  } catch (err) {
    return { ok: false, error: humanWalletError(err, 'Switch to Robinhood Chain to continue.') };
  }

  const walletState = getState();
  const dataPrefix = typeof tx?.data === 'string' ? tx.data.slice(0, 10).toLowerCase() : '';
  if (APPROVAL_SELECTORS.has(dataPrefix)) {
    return { ok: false, error: 'Nelu never requests token approvals.' };
  }

  const confirmed = await showConfirmModal({
    title: confirmTitle,
    rows: confirmRows,
    confirmLabel: 'Confirm in wallet',
    returnFocusEl: triggerEl,
  });

  if (!confirmed) {
    return { ok: false, cancelled: true };
  }

  try {
    requireChain();
  } catch (err) {
    return { ok: false, error: humanWalletError(err, 'Switch to Robinhood Chain to continue.') };
  }

  txInFlight = true;
  syncButtonStates();

  try {
    const cleanTx = {
      from: walletState.address,
      to: tx.to,
      data: tx.data,
      value: tx.value,
    };
    const txHash = await getState().provider.request({
      method: 'eth_sendTransaction',
      params: [cleanTx],
    });
    if (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return { ok: false, error: 'The wallet did not return a transaction hash.' };
    }
    txInFlight = false;
    syncButtonStates();
    await pollReceipt(txHash, statusSelector, successText);
    return { ok: true, txHash };
  } catch (err) {
    return { ok: false, error: humanWalletError(err, 'The transaction could not be sent.') };
  } finally {
    txInFlight = false;
    syncButtonStates();
  }
}

async function handleDepositSubmit(event) {
  event.preventDefault();
  setHiddenMessage('#depositError', '');

  try {
    requireChain();
  } catch (err) {
    setHiddenMessage('#depositError', humanWalletError(err, 'Switch to Robinhood Chain to continue.'));
    return;
  }

  const input = qs('#depositAmount');
  const parsed = parseEthToWei(input?.value ?? '');
  if (!parsed.ok) {
    setHiddenMessage('#depositError', parsed.error);
    return;
  }

  const res = await sendConfirmedTransaction({
    tx: {
      to: PAYMENTS,
      data: encodeDepositCalldata(),
      value: '0x' + parsed.wei.toString(16),
    },
    confirmTitle: 'Confirm transaction',
    confirmRows: [
      ['Amount', `${parsed.eth} ETH (${parsed.wei.toString()} wei)`, false],
      ['Recipient', PAYMENTS, true],
      ['Network', CHAIN_LABEL, false],
      ['Action', 'This adds to your own balance. You can withdraw it again at any time.', false],
    ],
    statusSelector: '#depositStatus',
    successText: 'Added',
    triggerEl: qs('#depositSubmit'),
  });

  if (res.error) {
    setHiddenMessage('#depositError', res.error);
  } else if (res.ok && input) {
    input.value = '';
  }
}

async function handleWithdrawSubmit(event) {
  event.preventDefault();
  setHiddenMessage('#withdrawError', '');

  try {
    requireChain();
  } catch (err) {
    setHiddenMessage('#withdrawError', humanWalletError(err, 'Switch to Robinhood Chain to continue.'));
    return;
  }

  const input = qs('#withdrawAmount');
  const parsed = parseEthToWei(input?.value ?? '');
  if (!parsed.ok) {
    setHiddenMessage('#withdrawError', parsed.error);
    return;
  }

  if (currentBalanceWei === null) {
    setHiddenMessage('#withdrawError', 'Your contract balance is not loaded yet. Wait a moment and try again.');
    return;
  }

  if (parsed.wei > currentBalanceWei) {
    setHiddenMessage('#withdrawError', 'That amount is higher than your prepaid balance.');
    return;
  }

  const res = await sendConfirmedTransaction({
    tx: {
      to: PAYMENTS,
      data: encodeWithdrawCalldata(parsed.wei),
      value: '0x0',
    },
    confirmTitle: 'Confirm transaction',
    confirmRows: [
      ['Amount', `${parsed.eth} ETH (${parsed.wei.toString()} wei)`, false],
      ['Recipient', PAYMENTS, true],
      ['Network', CHAIN_LABEL, false],
      ['Action', 'This returns your own funds to your wallet. Nelu cannot stop it.', false],
    ],
    statusSelector: '#withdrawStatus',
    successText: 'Withdrawn',
    triggerEl: qs('#withdrawSubmit'),
  });

  if (res.error) {
    setHiddenMessage('#withdrawError', res.error);
  } else if (res.ok && input) {
    input.value = '';
  }
}

function renderSpendingKeys() {
  const listEl = qs('#keysList');
  if (!listEl) return;

  const walletAddr = getState()?.address?.toLowerCase() || '';
  const allKeys = readStoredKeys();
  const visible = walletAddr
    ? allKeys.filter((item) => String(item?.user || '').toLowerCase() === walletAddr)
    : allKeys;

  if (visible.length === 0) {
    listEl.replaceChildren(
      el('p', { class: 'keys-empty' }, 'No spending keys saved in this browser yet.')
    );
    return;
  }

  const cards = visible.map((item) => {
    const payloadToCopy = JSON.stringify(
      {
        name: item.name,
        domain: {
          name: 'Nelu Protocol',
          version: '1',
          chainId: CHAIN_ID,
          verifyingContract: item.verifyingContract || PAYMENTS,
        },
        message: {
          user: item.user,
          amount: item.amountWei,
          nonce: item.nonce,
          deadline: item.deadline,
        },
        signature: item.signature,
      },
      null,
      2
    );

    const revokeBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-compact',
        onClick: () => {
          const remaining = readStoredKeys().filter((k) => k.id !== item.id);
          writeStoredKeys(remaining);
          renderSpendingKeys();
          setHiddenMessage(
            '#keyNotice',
            'Removed from this browser. To make the signature itself useless, spend or withdraw so the contract nonce moves on.'
          );
        },
      },
      'Revoke'
    );

    return el('article', { class: 'panel key-card' }, [
      el('div', { class: 'key-card-head' }, [
        el('div', { class: 'key-card-title' }, [
          el('span', { class: 'key-card-name' }, item.name || 'Spending key'),
          el('span', { class: 'chip chip-allow' }, `Nonce ${item.nonce}`),
        ]),
        revokeBtn,
      ]),
      el('div', { class: 'key-meta-grid' }, [
        el('div', { class: 'key-meta-item' }, [
          el('span', { class: 'mono account-label' }, 'Daily limit'),
          el('span', { class: 'key-meta-val' }, `${item.amountEth} ETH`),
        ]),
        el('div', { class: 'key-meta-item' }, [
          el('span', { class: 'mono account-label' }, 'Amount (wei)'),
          el('span', { class: 'key-meta-val' }, item.amountWei),
        ]),
        el('div', { class: 'key-meta-item' }, [
          el('span', { class: 'mono account-label' }, 'Expires'),
          el('span', { class: 'key-meta-val' }, formatDeadlineReadable(item.deadline)),
        ]),
      ]),
      el('div', { class: 'key-sig-row' }, [
        el('code', { class: 'key-sig-text' }, item.signature),
        el('div', { class: 'key-sig-actions' }, [
          copyButton(item.signature),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-compact',
              onClick: async () => {
                try {
                  if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(payloadToCopy);
                    setHiddenMessage('#keyNotice', 'Copied full spending key parameters and signature.');
                  }
                } catch {
                  setHiddenMessage('#keyNotice', 'Could not copy to clipboard.');
                }
              },
            },
            'Copy JSON'
          ),
        ]),
      ]),
    ]);
  });

  listEl.replaceChildren(...cards);
}

async function handleCreateKeySubmit(event) {
  event.preventDefault();
  setHiddenMessage('#keyError', '');
  setHiddenMessage('#keyNotice', '');

  try {
    requireChain();
  } catch (err) {
    setHiddenMessage('#keyError', humanWalletError(err, 'Switch to Robinhood Chain to continue.'));
    return;
  }

  const nameInput = qs('#keyName');
  const limitInput = qs('#keyLimit');
  const keyName = (nameInput?.value || '').trim();

  if (containsSecretLikeInput(keyName)) {
    if (nameInput) nameInput.value = '';
    setHiddenMessage(
      '#keyError',
      'That looks like a secret. Never paste seed phrases or private keys anywhere.'
    );
    return;
  }

  if (!keyName) {
    setHiddenMessage('#keyError', 'Enter a short name for this spending key.');
    return;
  }

  const parsed = parseEthToWei(limitInput?.value ?? '');
  if (!parsed.ok) {
    setHiddenMessage('#keyError', parsed.error);
    return;
  }

  const walletState = getState();
  const user = walletState.address;

  let nonce;
  try {
    nonce = await readNonce(user);
  } catch {
    setHiddenMessage('#keyError', 'Could not read your key nonce from Robinhood Chain. Try again.');
    return;
  }

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const deadlineSec = nowSec + THIRTY_DAYS_SEC;
  const typedData = buildSpendTypedData({
    user,
    amountWei: parsed.wei,
    nonce,
    deadlineSec,
  });

  const confirmed = await showConfirmModal({
    title: 'Review spending key',
    rows: [
      [
        'Who can spend',
        `A tool using "${keyName}" signed by ${user}, against ${PAYMENTS}`,
        false,
      ],
      [
        'How much at most',
        `${parsed.eth} ETH (${parsed.wei.toString()} wei)`,
        false,
      ],
      [
        'Until when',
        `${formatDeadlineReadable(deadlineSec)} (30 days from now)`,
        false,
      ],
      ['Network', CHAIN_LABEL, false],
      ['Nonce', nonce.toString(), true],
    ],
    confirmLabel: 'Sign spending key',
    returnFocusEl: qs('#keySubmit'),
  });

  if (!confirmed) return;

  try {
    requireChain();
  } catch (err) {
    setHiddenMessage('#keyError', humanWalletError(err, 'Switch to Robinhood Chain to continue.'));
    return;
  }

  txInFlight = true;
  syncButtonStates();

  try {
    const signature = await getState().provider.request({
      method: 'eth_signTypedData_v4',
      params: [user, JSON.stringify(typedData)],
    });

    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{128,}$/.test(signature)) {
      setHiddenMessage('#keyError', 'Your wallet did not return a valid signature.');
      return;
    }

    const entry = {
      id:
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: keyName,
      user,
      amountEth: parsed.eth,
      amountWei: parsed.wei.toString(),
      nonce: nonce.toString(),
      deadline: deadlineSec.toString(),
      verifyingContract: PAYMENTS,
      chainId: CHAIN_ID,
      createdAt: new Date().toISOString(),
      signature,
    };

    const existing = readStoredKeys();
    writeStoredKeys([entry, ...existing]);
    if (nameInput) nameInput.value = '';
    if (limitInput) limitInput.value = '';
    renderSpendingKeys();
    setHiddenMessage('#keyNotice', 'Spending key signed and saved in this browser.');
  } catch (err) {
    setHiddenMessage('#keyError', humanWalletError(err, 'Could not sign the spending key.'));
  } finally {
    txInFlight = false;
    syncButtonStates();
  }
}

async function requestSessionSignIn(address, provider) {
  if (signInInFlight || !address || !provider) return false;
  signInInFlight = true;
  setHiddenMessage('#signInNotice', '');

  try {
    const message = buildSignInMessage({
      address,
      nonce: randomHexNonce16(),
      issued: new Date().toISOString(),
    });
    const hexMsg = utf8ToHex(message);
    const sig = await provider.request({
      method: 'personal_sign',
      params: [hexMsg, address],
    });

    if (typeof sig !== 'string' || !sig.startsWith('0x')) {
      sessionSignature = null;
      sessionAddress = null;
      setHiddenMessage('#signInNotice', 'Sign-in did not complete. You are still signed out.');
      renderView();
      return false;
    }

    sessionSignature = sig;
    sessionAddress = address;
    setHiddenMessage('#signInNotice', '');
    renderView();
    await refreshBalance();
    return true;
  } catch (err) {
    sessionSignature = null;
    sessionAddress = null;
    const msg = humanWalletError(
      err,
      'Sign-in was not completed. Connect again whenever you want to open your account.'
    );
    setHiddenMessage('#signInNotice', msg);
    renderView();
    return false;
  } finally {
    signInInFlight = false;
  }
}

async function handleSignedOutConnect() {
  setHiddenMessage('#signInNotice', '');
  const state = getState();

  if (state.connected && state.address && state.provider) {
    await requestSessionSignIn(state.address, state.provider);
    return;
  }

  const addr = await connect();
  const nextState = getState();
  if (addr && nextState.provider) {
    await requestSessionSignIn(addr, nextState.provider);
  }
}

function renderView() {
  const walletState = getState();
  const signedOutView = qs('#signedOutView');
  const signedInView = qs('#signedInView');
  if (!signedOutView || !signedInView) return;

  if (!walletState.connected || !walletState.address) {
    sessionSignature = null;
    sessionAddress = null;
    currentBalanceWei = null;
    activePollRun++;
  } else if (sessionAddress && walletState.address.toLowerCase() !== sessionAddress.toLowerCase()) {
    sessionSignature = null;
    sessionAddress = null;
    currentBalanceWei = null;
    activePollRun++;
  }

  const signedIn = isSignedInForCurrentWallet(walletState);
  signedOutView.hidden = signedIn;
  signedInView.hidden = !signedIn;

  if (!signedIn) return;

  const addrEl = qs('#accountAddress');
  const addrCopyEl = qs('#accountAddressCopy');
  if (addrEl) addrEl.textContent = walletState.address;
  if (addrCopyEl) addrCopyEl.replaceChildren(copyButton(walletState.address));

  const contractEl = qs('#paymentsContract');
  const contractCopyEl = qs('#paymentsContractCopy');
  if (contractEl) contractEl.textContent = PAYMENTS;
  if (contractCopyEl) contractCopyEl.replaceChildren(copyButton(PAYMENTS));

  renderSpendingKeys();
  syncButtonStates();
}

function bindEvents() {
  const connectBtn = qs('#accountConnectBtn');
  if (connectBtn) {
    connectBtn.addEventListener('click', handleSignedOutConnect);
  }

  const depositForm = qs('#depositForm');
  if (depositForm) {
    depositForm.addEventListener('submit', handleDepositSubmit);
  }

  for (const btn of qsa('.quick-amount-btn')) {
    btn.addEventListener('click', () => {
      const depositInput = qs('#depositAmount');
      if (depositInput && btn.dataset.amount) {
        depositInput.value = btn.dataset.amount;
        setHiddenMessage('#depositError', '');
        depositInput.focus();
      }
    });
  }

  const withdrawMaxBtn = qs('#withdrawMaxBtn');
  if (withdrawMaxBtn) {
    withdrawMaxBtn.addEventListener('click', () => {
      const withdrawInput = qs('#withdrawAmount');
      if (!withdrawInput) return;
      if (currentBalanceWei === null) {
        setHiddenMessage('#withdrawError', 'Your contract balance is not loaded yet.');
        return;
      }
      withdrawInput.value = formatWeiExact(currentBalanceWei);
      setHiddenMessage('#withdrawError', '');
      withdrawInput.focus();
    });
  }

  const withdrawForm = qs('#withdrawForm');
  if (withdrawForm) {
    withdrawForm.addEventListener('submit', handleWithdrawSubmit);
  }

  const keyForm = qs('#keyForm');
  if (keyForm) {
    keyForm.addEventListener('submit', handleCreateKeySubmit);
  }

  let lastAddress = getState().address;
  let lastChainId = getState().chainId;

  onChange((next) => {
    const addrChanged = (next.address || '').toLowerCase() !== (lastAddress || '').toLowerCase();
    const chainChanged = next.chainId !== lastChainId;
    lastAddress = next.address;
    lastChainId = next.chainId;

    renderView();

    if ((chainChanged || addrChanged) && isSignedInForCurrentWallet(next)) {
      refreshBalance();
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    renderView();
  });
}
