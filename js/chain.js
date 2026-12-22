import { rpc } from './wallet.js';

const RPC_URL = 'https://rpc.mainnet.chain.robinhood.com';
const RPC_TIMEOUT_MS = 12000;
const RETRY_DELAY_MS = 600;
const TRANSFER_TOPIC0 = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ERROR_STRING_SELECTOR = '08c379a0';
const PANIC_SELECTOR = '4e487b71';

const addressKindCache = new Map();
let detailedRpcId = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAddress(addr) {
  return typeof addr === 'string' && /^0x[0-9a-fA-F]{40}$/.test(addr.trim());
}

function normAddress(addr) {
  return addr.trim().toLowerCase();
}

function padAddr32(addr) {
  return normAddress(addr).slice(2).padStart(64, '0');
}

function isRetryableWalletError(err) {
  if (!err) return false;
  if (err instanceof TypeError) return true;
  const msg = String(err.message || '');
  return (
    msg === 'RPC HTTP 429' ||
    msg === 'RPC HTTP 503' ||
    msg === 'RPC request timed out.' ||
    /network|fetch|ECONNRESET|ETIMEDOUT/i.test(msg)
  );
}

async function rpcWithRetry(method, params = []) {
  try {
    return await rpc(method, params);
  } catch (err) {
    if (!isRetryableWalletError(err)) {
      throw err;
    }
    await sleep(RETRY_DELAY_MS);
    return rpc(method, params);
  }
}

async function singleDetailedRpc(method, params = []) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);

  try {
    const response = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++detailedRpcId,
        method,
        params,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const err = new Error(`RPC HTTP ${response.status}`);
      err.httpStatus = response.status;
      err.retryable = response.status === 429 || response.status === 503;
      throw err;
    }

    const payload = await response.json();
    if (payload && payload.error) {
      const err = new Error(payload.error.message || 'RPC error');
      err.code = payload.error.code;
      err.data = payload.error.data;
      err.isJsonRpcError = true;
      err.retryable = false;
      throw err;
    }

    return payload?.result;
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error('RPC request timed out.');
      timeoutErr.retryable = true;
      throw timeoutErr;
    }
    if (!err?.isJsonRpcError && err?.httpStatus === undefined) {
      err.retryable = true;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function detailedRpcWithRetry(method, params = []) {
  try {
    return await singleDetailedRpc(method, params);
  } catch (err) {
    if (err?.isJsonRpcError || !err?.retryable) {
      throw err;
    }
    await sleep(RETRY_DELAY_MS);
    return singleDetailedRpc(method, params);
  }
}

function bytesToUtf8(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) {
    end--;
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, end));
  return text.replace(/\0/g, '').trim();
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function decodeAbiStringPayload(payloadHex) {
  if (!payloadHex || payloadHex.length < 128 || !/^[0-9a-fA-F]+$/.test(payloadHex)) {
    return null;
  }
  try {
    const offsetBytes = BigInt('0x' + payloadHex.slice(0, 64));
    if (offsetBytes > 65536n) return null;
    const offsetHex = Number(offsetBytes) * 2;
    if (offsetHex + 64 > payloadHex.length) return null;

    const lengthBytes = BigInt('0x' + payloadHex.slice(offsetHex, offsetHex + 64));
    if (lengthBytes > 65536n) return null;
    const byteLen = Number(lengthBytes);
    const dataStart = offsetHex + 64;
    const dataEnd = Math.min(payloadHex.length, dataStart + byteLen * 2);
    const str = bytesToUtf8(hexToBytes(payloadHex.slice(dataStart, dataEnd)));
    return str || null;
  } catch {
    return null;
  }
}

function decodeTokenTextResult(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '0x' || !/^0x[0-9a-fA-F]+$/.test(trimmed)) {
    return null;
  }
  if (trimmed.length === 66) {
    const text = bytesToUtf8(hexToBytes(trimmed.slice(2)));
    return text || null;
  }
  return decodeAbiStringPayload(trimmed.slice(2));
}

function decodeDecimalsResult(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^0x[0-9a-fA-F]+$/.test(trimmed)) return null;
  try {
    const val = BigInt(trimmed);
    if (val < 0n || val > 255n) return null;
    return Number(val);
  } catch {
    return null;
  }
}

function decodeRevertReason(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/^0x/i, '').toLowerCase();
  if (!clean) return null;

  if (clean.startsWith(ERROR_STRING_SELECTOR) && clean.length >= 8 + 128) {
    return decodeAbiStringPayload(clean.slice(8)) || 'Execution reverted';
  }

  if (clean.startsWith(PANIC_SELECTOR) && clean.length >= 8 + 64) {
    try {
      const code = BigInt('0x' + clean.slice(8, 72));
      return `Panic (0x${code.toString(16)})`;
    } catch {
      return 'Panic';
    }
  }

  return null;
}

export async function blockNumber() {
  try {
    const hex = await rpcWithRetry('eth_blockNumber', []);
    if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]+$/.test(hex.trim())) {
      return null;
    }
    return BigInt(hex.trim());
  } catch {
    return null;
  }
}

export async function addressKind(addr) {
  if (!isAddress(addr)) {
    return { type: 'unknown', delegate: null };
  }

  const key = normAddress(addr);
  if (addressKindCache.has(key)) {
    return { ...addressKindCache.get(key) };
  }

  try {
    const code = await rpcWithRetry('eth_getCode', [key, 'latest']);
    const clean = typeof code === 'string' ? code.trim().replace(/^0x/i, '').toLowerCase() : '';

    let result;
    if (!clean) {
      result = { type: 'eoa', delegate: null };
    } else if (clean.startsWith('ef0100') && clean.length >= 46) {
      result = { type: 'delegated-eoa', delegate: '0x' + clean.slice(6, 46) };
    } else {
      result = { type: 'contract', delegate: null };
    }

    addressKindCache.set(key, result);
    return { ...result };
  } catch {
    return { type: 'unknown', delegate: null };
  }
}

export async function tokenInfo(addr) {
  if (!isAddress(addr)) return null;
  const to = normAddress(addr);

  const calls = [
    rpcWithRetry('eth_call', [{ to, data: '0x95d89b41' }, 'latest']),
    rpcWithRetry('eth_call', [{ to, data: '0x313ce567' }, 'latest']),
    rpcWithRetry('eth_call', [{ to, data: '0x06fdde03' }, 'latest']),
  ];

  const [symRes, decRes, nameRes] = await Promise.allSettled(calls);
  if (symRes.status !== 'fulfilled' || decRes.status !== 'fulfilled') {
    return null;
  }

  const symbol = decodeTokenTextResult(symRes.value);
  const decimals = decodeDecimalsResult(decRes.value);
  if (!symbol || decimals === null) {
    return null;
  }

  const name = nameRes.status === 'fulfilled' ? decodeTokenTextResult(nameRes.value) : null;
  return { symbol, decimals, name };
}

export async function allowance(token, owner, spender) {
  if (!isAddress(token) || !isAddress(owner) || !isAddress(spender)) {
    return 0n;
  }

  try {
    const data = '0xdd62ed3e' + padAddr32(owner) + padAddr32(spender);
    const res = await rpcWithRetry('eth_call', [{ to: normAddress(token), data }, 'latest']);
    if (typeof res !== 'string' || !/^0x[0-9a-fA-F]+$/.test(res.trim())) {
      return 0n;
    }
    return BigInt(res.trim());
  } catch {
    return 0n;
  }
}

function decodeTransferLogs(logs) {
  if (!Array.isArray(logs)) return [];
  const transfers = [];

  for (const log of logs) {
    if (!log || typeof log !== 'object') continue;
    const topics = Array.isArray(log.topics) ? log.topics : [];
    const topic0 = typeof topics[0] === 'string' ? topics[0].trim().toLowerCase() : '';
    if (topic0 !== TRANSFER_TOPIC0 || topics.length < 3) continue;

    const rawAddr = typeof log.address === 'string' ? log.address.trim().toLowerCase() : '';
    const t1 = typeof topics[1] === 'string' ? topics[1].trim().toLowerCase().replace(/^0x/, '') : '';
    const t2 = typeof topics[2] === 'string' ? topics[2].trim().toLowerCase().replace(/^0x/, '') : '';
    if (!/^0x[0-9a-f]{40}$/.test(rawAddr) || t1.length < 40 || t2.length < 40) continue;

    const from = '0x' + t1.slice(-40);
    const to = '0x' + t2.slice(-40);

    let value = 0n;
    try {
      const dataStr = typeof log.data === 'string' ? log.data.trim() : '';
      if (dataStr && dataStr !== '0x' && /^0x[0-9a-fA-F]+$/.test(dataStr)) {
        value = BigInt(dataStr);
      } else if (topics.length >= 4 && typeof topics[3] === 'string' && /^0x[0-9a-fA-F]+$/.test(topics[3].trim())) {
        value = BigInt(topics[3].trim());
      }
    } catch {
      value = 0n;
    }

    transfers.push({ token: rawAddr, from, to, value });
  }

  return transfers;
}

function sanitizeTxForRpc(tx) {
  if (!tx || typeof tx !== 'object') return {};
  const clean = {};

  if (typeof tx.from === 'string' && tx.from.trim()) clean.from = tx.from.trim().toLowerCase();
  if (typeof tx.to === 'string' && tx.to.trim()) clean.to = tx.to.trim().toLowerCase();

  if (typeof tx.data === 'string') {
    const d = tx.data.trim().toLowerCase();
    clean.data = d === '' || d === '0x' ? '0x' : d.startsWith('0x') ? d : '0x' + d;
  }

  if (tx.value !== undefined && tx.value !== null && tx.value !== '') {
    try {
      const v = BigInt(typeof tx.value === 'string' ? tx.value.trim() : tx.value);
      if (v >= 0n) clean.value = '0x' + v.toString(16);
    } catch {
      // Leave invalid value out or let RPC reject if needed
    }
  }

  for (const field of ['gas', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas']) {
    if (tx[field] !== undefined && tx[field] !== null && tx[field] !== '') {
      try {
        const val = BigInt(typeof tx[field] === 'string' ? tx[field].trim() : tx[field]);
        if (val >= 0n) clean[field] = '0x' + val.toString(16);
      } catch {
        // Ignore unparseable optional gas fields
      }
    }
  }

  return clean;
}

function isExecutionFailureError(err) {
  if (!err?.isJsonRpcError) return false;
  if (err.code === 3) return true;
  if (typeof err.data === 'string' && decodeRevertReason(err.data)) return true;
  const msg = String(err.message || '');
  return /reverted|insufficient funds|out of gas|invalid opcode/i.test(msg);
}

async function runLevel2(rpcTx, blkPromise) {
  const [callRes, gasRes, blkRes] = await Promise.allSettled([
    detailedRpcWithRetry('eth_call', [rpcTx, 'latest']),
    rpcWithRetry('eth_estimateGas', [rpcTx]),
    blkPromise,
  ]);

  const blk = blkRes.status === 'fulfilled' ? blkRes.value : null;

  if (callRes.status === 'fulfilled') {
    return {
      level: 2,
      ok: true,
      revertReason: null,
      assetsOut: null,
      assetsIn: null,
      blockNumber: blk,
      gasEstimate: gasRes.status === 'fulfilled' ? gasRes.value : null,
    };
  }

  const err = callRes.reason;
  if (isExecutionFailureError(err)) {
    const revertReason = decodeRevertReason(err.data) || String(err.message || 'Execution reverted');
    return {
      level: 2,
      ok: false,
      revertReason,
      assetsOut: null,
      assetsIn: null,
      blockNumber: blk,
    };
  }

  return {
    level: 0,
    ok: null,
    revertReason: null,
    assetsOut: null,
    assetsIn: null,
    blockNumber: blk,
  };
}

export async function simulate(tx) {
  const rpcTx = sanitizeTxForRpc(tx);
  const blkPromise = blockNumber();

  const simParams = [
    {
      blockStateCalls: [{ calls: [rpcTx] }],
      traceTransfers: true,
      validation: false,
    },
    'latest',
  ];

  const [simRes, blkRes] = await Promise.allSettled([
    detailedRpcWithRetry('eth_simulateV1', simParams),
    blkPromise,
  ]);

  let blk = blkRes.status === 'fulfilled' ? blkRes.value : null;

  if (simRes.status === 'fulfilled') {
    const blocks = simRes.value;
    const block0 = Array.isArray(blocks) ? blocks[0] : null;
    const call0 = block0 && Array.isArray(block0.calls) ? block0.calls[0] : null;

    if (blk === null && typeof block0?.number === 'string' && /^0x[0-9a-fA-F]+$/.test(block0.number)) {
      try {
        blk = BigInt(block0.number);
      } catch {
        blk = null;
      }
    }

    if (!call0) {
      return {
        level: 0,
        ok: null,
        revertReason: null,
        assetsOut: null,
        assetsIn: null,
        blockNumber: blk,
      };
    }

    const ok = call0.status === '0x1' || call0.status === 1 || (!call0.error && call0.status !== '0x0');
    const revertReason = ok
      ? null
      : decodeRevertReason(call0.returnData || call0.error?.data) ||
        call0.error?.message ||
        'Transaction reverted during simulation';

    const transfers = decodeTransferLogs(call0.logs || []);
    const sender = rpcTx.from || null;
    const assetsOut = sender ? transfers.filter((t) => t.from === sender) : [];
    const assetsIn = sender ? transfers.filter((t) => t.to === sender) : [];

    return {
      level: 1,
      ok,
      revertReason,
      assetsOut,
      assetsIn,
      blockNumber: blk,
    };
  }

  const err = simRes.reason;
  if (err?.isJsonRpcError && (err.code === -32601 || err.code === -32004)) {
    return runLevel2(rpcTx, Promise.resolve(blk));
  }

  if (isExecutionFailureError(err)) {
    return {
      level: 1,
      ok: false,
      revertReason: decodeRevertReason(err.data) || String(err.message || 'Execution reverted'),
      assetsOut: [],
      assetsIn: [],
      blockNumber: blk,
    };
  }

  return {
    level: 0,
    ok: null,
    revertReason: null,
    assetsOut: null,
    assetsIn: null,
    blockNumber: blk,
  };
}
