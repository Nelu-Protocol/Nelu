const ROBINHOOD_CHAIN_ID = 4663n;
const THIRTY_DAYS_SECONDS = 30n * 86400n;
const MAX_SAFE_DATE_SECONDS = 8640000000000n;
const MAX_DECIMALS = 78n;

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT160 = (1n << 160n) - 1n;
const UNLIMITED_UINT256_CUTOFF = MAX_UINT256 - (1n << 128n);
const UNLIMITED_TEN_POW_30 = 10n ** 30n;

const SELECTORS = Object.freeze({
  '0x095ea7b3': { name: 'approve', signature: 'approve(address,uint256)', kind: 'approval' },
  '0xa9059cbb': { name: 'transfer', signature: 'transfer(address,uint256)', kind: 'transfer' },
  '0x23b872dd': { name: 'transferFrom', signature: 'transferFrom(address,address,uint256)', kind: 'transfer' },
  '0xa22cb465': { name: 'setApprovalForAll', signature: 'setApprovalForAll(address,bool)', kind: 'approval-for-all' },
  '0x42842e0e': { name: 'safeTransferFrom', signature: 'safeTransferFrom(address,address,uint256)', kind: 'transfer' },
  '0x39509351': { name: 'increaseAllowance', signature: 'increaseAllowance(address,uint256)', kind: 'approval' },
  '0xd505accf': {
    name: 'permit',
    signature: 'permit(address,address,uint256,uint256,uint8,bytes32,bytes32)',
    kind: 'permit',
  },
  '0x2e1a7d4d': { name: 'withdraw', signature: 'withdraw(uint256)', kind: 'withdraw' },
  '0xd0e30db0': { name: 'deposit', signature: 'deposit()', kind: 'deposit' },
  '0x3593564c': { name: 'execute', signature: 'execute(bytes,bytes[],uint256)', kind: 'router' },
  '0x5ae401dc': { name: 'multicall', signature: 'multicall(uint256,bytes[])', kind: 'multicall' },
});

const ZERO_WORD = '0'.repeat(64);

function toBigIntSafe(value, fallback = null) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) return fallback;
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
      try {
        return BigInt(trimmed);
      } catch {
        return fallback;
      }
    }
    if (/^-?\d+$/.test(trimmed)) {
      try {
        return BigInt(trimmed);
      } catch {
        return fallback;
      }
    }
  }
  return fallback;
}

function addThousands(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function hexToBig(h) {
  if (typeof h === 'bigint') return h;
  if (typeof h !== 'string') return 0n;
  const clean = h.trim().replace(/^0x/i, '');
  if (!clean) return 0n;
  if (!/^[0-9a-fA-F]+$/.test(clean)) return 0n;
  try {
    return BigInt('0x' + clean);
  } catch {
    return 0n;
  }
}

export function word(data, i) {
  if (typeof data !== 'string' || typeof i !== 'number' || !Number.isInteger(i) || i < 0) {
    throw new Error('short calldata');
  }
  const clean = data.trim().replace(/^0x/i, '').toLowerCase();
  const start = 8 + i * 64;
  const end = start + 64;
  if (end > clean.length) {
    throw new Error('short calldata');
  }
  return clean.slice(start, end);
}

function addrFromWord(w) {
  const clean = String(w ?? '').trim().replace(/^0x/i, '').toLowerCase();
  const tail = clean.length >= 40 ? clean.slice(-40) : clean.padStart(40, '0');
  return '0x' + tail;
}

export function fmtUnits(value, dec = 18) {
  const big = toBigIntSafe(value, null);
  if (big === null) return '0';

  let d = toBigIntSafe(dec ?? 18, 18n);
  if (d === null || d < 0n) d = 0n;
  if (d > MAX_DECIMALS) d = MAX_DECIMALS;

  const neg = big < 0n;
  const abs = neg ? -big : big;
  const prefix = neg ? '-' : '';

  if (d === 0n) {
    return prefix + addThousands(abs.toString());
  }

  const base = 10n ** d;
  const whole = abs / base;
  const rem = abs % base;
  const wholeStr = addThousands(whole.toString());

  if (rem === 0n) {
    return prefix + wholeStr;
  }

  let remStr = rem.toString();
  while (BigInt(remStr.length) < d) {
    remStr = '0' + remStr;
  }
  const frac = remStr.slice(0, 6).replace(/0+$/, '');
  return prefix + (frac ? `${wholeStr}.${frac}` : wholeStr);
}

function isUnlimited(v) {
  const big = toBigIntSafe(v, null);
  if (big === null || big < 0n) return false;
  return big >= UNLIMITED_UINT256_CUTOFF || big === MAX_UINT160 || big >= UNLIMITED_TEN_POW_30;
}

function collectRawWords(clean, startIndex) {
  const parts = [];
  let offset = 8 + startIndex * 64;
  while (offset + 64 <= clean.length) {
    const w = clean.slice(offset, offset + 64);
    parts.push({
      hex: w,
      role: w === ZERO_WORD ? 'padding' : 'amount',
      note: w === ZERO_WORD ? 'Zero padding word (carries no data).' : 'Extra parameter or payload word.',
    });
    offset += 64;
  }
  if (offset < clean.length) {
    const tail = clean.slice(offset);
    parts.push({
      hex: tail,
      role: /^0+$/.test(tail) ? 'padding' : 'amount',
      note: /^0+$/.test(tail) ? 'Trailing zero bytes.' : 'Trailing partial data bytes.',
    });
  }
  return parts;
}

export function decodeCalldata(data) {
  if (typeof data !== 'string') {
    return {
      selector: '',
      name: 'unknown',
      kind: 'unknown',
      args: null,
      parts: [],
      note: 'Calldata is missing or not a string.',
    };
  }

  const trimmed = data.trim();
  if (trimmed === '' || trimmed === '0x' || trimmed === '0X') {
    return {
      selector: '0x',
      name: 'plain-transfer',
      kind: 'plain-transfer',
      args: null,
      parts: [],
      note: 'Empty calldata: plain ETH transfer with no contract call.',
    };
  }

  if (!/^(?:0x)?[0-9a-fA-F]+$/i.test(trimmed)) {
    return {
      selector: '',
      name: 'unknown',
      kind: 'unknown',
      args: null,
      parts: [],
      note: 'Calldata contains characters that are not valid hex.',
    };
  }

  const clean = trimmed.replace(/^0x/i, '').toLowerCase();
  if (clean.length < 8) {
    return {
      selector: '0x' + clean,
      name: 'unknown',
      kind: 'unknown',
      args: null,
      parts: [{ hex: clean, role: 'selector', note: 'Incomplete function selector (fewer than 4 bytes).' }],
      note: 'Calldata is shorter than a 4-byte function selector.',
    };
  }

  if (clean.length % 2 !== 0) {
    return {
      selector: '0x' + clean.slice(0, 8),
      name: 'unknown',
      kind: 'unknown',
      args: null,
      parts: [{ hex: clean.slice(0, 8), role: 'selector', note: '4-byte head of malformed odd-length calldata.' }],
      note: 'Calldata has an odd number of hex characters.',
    };
  }

  const selectorHex = clean.slice(0, 8);
  const selector = '0x' + selectorHex;
  const entry = SELECTORS[selector];

  if (!entry) {
    return {
      selector,
      name: 'unknown',
      kind: 'unknown',
      args: null,
      parts: [
        { hex: selectorHex, role: 'selector', note: 'Unrecognized 4-byte function selector.' },
        ...collectRawWords(clean, 0),
      ],
      note: `Unknown function selector ${selector}. Nelu cannot decode what this call does.`,
    };
  }

  const parts = [{ hex: selectorHex, role: 'selector', note: entry.signature }];

  try {
    switch (selector) {
      case '0x095ea7b3':
      case '0x39509351': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const spender = addrFromWord(w0);
        const amount = hexToBig(w1);
        const unlimited = isUnlimited(amount);
        parts.push(
          { hex: w0, role: 'address', note: 'Spender address granted token allowance.' },
          {
            hex: w1,
            role: 'amount',
            note: unlimited
              ? 'Unlimited token allowance.'
              : amount === 0n
                ? 'Zero allowance (revokes approval).'
                : 'Capped token allowance.',
          },
          ...collectRawWords(clean, 2)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { spender, amount, unlimited },
          parts,
        };
      }

      case '0xa9059cbb': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const to = addrFromWord(w0);
        const amount = hexToBig(w1);
        parts.push(
          { hex: w0, role: 'address', note: 'Recipient address.' },
          { hex: w1, role: 'amount', note: 'Token amount transferred.' },
          ...collectRawWords(clean, 2)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { to, amount },
          parts,
        };
      }

      case '0x23b872dd':
      case '0x42842e0e': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const w2 = word(clean, 2);
        const from = addrFromWord(w0);
        const to = addrFromWord(w1);
        const amount = hexToBig(w2);
        parts.push(
          { hex: w0, role: 'address', note: 'Source address.' },
          { hex: w1, role: 'address', note: 'Recipient address.' },
          {
            hex: w2,
            role: 'amount',
            note: selector === '0x42842e0e' ? 'Token ID transferred.' : 'Token amount transferred.',
          },
          ...collectRawWords(clean, 3)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: selector === '0x42842e0e' ? { from, to, amount, tokenId: amount } : { from, to, amount },
          parts,
        };
      }

      case '0xa22cb465': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const operator = addrFromWord(w0);
        const approved = hexToBig(w1) !== 0n;
        parts.push(
          { hex: w0, role: 'address', note: 'Operator address for entire collection.' },
          {
            hex: w1,
            role: 'amount',
            note: approved ? 'Approved = true (all items can be moved).' : 'Approved = false (revokes operator access).',
          },
          ...collectRawWords(clean, 2)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { operator, approved },
          parts,
        };
      }

      case '0xd505accf': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const w2 = word(clean, 2);
        const w3 = word(clean, 3);
        const w4 = word(clean, 4);
        const w5 = word(clean, 5);
        const w6 = word(clean, 6);
        const owner = addrFromWord(w0);
        const spender = addrFromWord(w1);
        const value = hexToBig(w2);
        const deadline = hexToBig(w3);
        parts.push(
          { hex: w0, role: 'address', note: 'Token owner address.' },
          { hex: w1, role: 'address', note: 'Spender address.' },
          { hex: w2, role: 'amount', note: isUnlimited(value) ? 'Unlimited permit value.' : 'Permitted token amount.' },
          { hex: w3, role: 'amount', note: 'Permit expiration timestamp.' },
          { hex: w4, role: 'amount', note: 'Signature v parameter.' },
          { hex: w5, role: w5 === ZERO_WORD ? 'padding' : 'amount', note: w5 === ZERO_WORD ? 'Zero padding word.' : 'Signature r parameter.' },
          { hex: w6, role: w6 === ZERO_WORD ? 'padding' : 'amount', note: w6 === ZERO_WORD ? 'Zero padding word.' : 'Signature s parameter.' },
          ...collectRawWords(clean, 7)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { owner, spender, value, deadline, unlimited: isUnlimited(value) },
          parts,
        };
      }

      case '0x2e1a7d4d': {
        const w0 = word(clean, 0);
        const amount = hexToBig(w0);
        parts.push(
          { hex: w0, role: 'amount', note: 'Amount to withdraw.' },
          ...collectRawWords(clean, 1)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { amount },
          parts,
        };
      }

      case '0xd0e30db0': {
        parts.push(...collectRawWords(clean, 0));
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: {},
          parts,
        };
      }

      case '0x3593564c': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const w2 = word(clean, 2);
        const commandsOffset = hexToBig(w0);
        const inputsOffset = hexToBig(w1);
        const deadline = hexToBig(w2);
        parts.push(
          { hex: w0, role: w0 === ZERO_WORD ? 'padding' : 'amount', note: 'Offset to router command bytes.' },
          { hex: w1, role: w1 === ZERO_WORD ? 'padding' : 'amount', note: 'Offset to encoded input array.' },
          { hex: w2, role: 'amount', note: 'Router execution deadline.' },
          ...collectRawWords(clean, 3)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { commandsOffset, inputsOffset, deadline },
          parts,
        };
      }

      case '0x5ae401dc': {
        const w0 = word(clean, 0);
        const w1 = word(clean, 1);
        const deadline = hexToBig(w0);
        const dataOffset = hexToBig(w1);
        parts.push(
          { hex: w0, role: 'amount', note: 'Multicall execution deadline.' },
          { hex: w1, role: w1 === ZERO_WORD ? 'padding' : 'amount', note: 'Offset to batched call array.' },
          ...collectRawWords(clean, 2)
        );
        return {
          selector,
          name: entry.name,
          kind: entry.kind,
          args: { deadline, dataOffset },
          parts,
        };
      }

      default:
        return {
          selector,
          name: 'unknown',
          kind: 'unknown',
          args: null,
          parts,
          note: `Unknown function selector ${selector}.`,
        };
    }
  } catch (err) {
    const partialWords = collectRawWords(clean, 0);
    return {
      selector,
      name: entry.name,
      kind: 'unknown',
      args: null,
      parts: [parts[0], ...partialWords],
      note:
        err?.message === 'short calldata'
          ? `Short calldata for ${entry.signature}: expected more parameter words.`
          : 'Could not decode calldata parameters.',
    };
  }
}

function normAddr(addr) {
  if (typeof addr !== 'string') return null;
  const trimmed = addr.trim().toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(trimmed) ? trimmed : trimmed || null;
}

function formatExpiration(tsBig, nowSec) {
  if (tsBig === null || tsBig === undefined) {
    return { date: 'Not set', daysFromNow: null, isLongLived: false };
  }
  if (tsBig === 0n) {
    return { date: 'Expired (0)', daysFromNow: 0, isLongLived: false };
  }
  const diffSec = tsBig - nowSec;
  const isLongLived = diffSec > THIRTY_DAYS_SECONDS;
  const diffDaysBig = diffSec / 86400n;
  const daysFromNow =
    diffDaysBig >= -100000000n && diffDaysBig <= 100000000n ? Number(diffDaysBig) : diffDaysBig.toString();

  if (tsBig > MAX_SAFE_DATE_SECONDS) {
    return { date: 'No practical expiry (far future)', daysFromNow, isLongLived };
  }

  const iso = new Date(Number(tsBig) * 1000).toISOString().slice(0, 10);
  return { date: iso, daysFromNow, isLongLived };
}

function hasSensitiveKeys(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasSensitiveKeys(item));
  }
  for (const [key, val] of Object.entries(value)) {
    const k = key.toLowerCase();
    if (k === 'token' || k === 'amount' || k === 'spender') {
      return true;
    }
    if (val && typeof val === 'object' && hasSensitiveKeys(val)) {
      return true;
    }
  }
  return false;
}

function addFlag(flags, code) {
  if (!flags.includes(code)) flags.push(code);
}

function checkDomainChain(domain, flags) {
  if (!domain || typeof domain !== 'object') {
    addFlag(flags, 'MISSING_CHAIN_ID');
    return null;
  }
  const rawChain = domain.chainId;
  if (rawChain === undefined || rawChain === null || rawChain === '') {
    addFlag(flags, 'MISSING_CHAIN_ID');
    return null;
  }
  const parsed = toBigIntSafe(rawChain, null);
  if (parsed === null || parsed !== ROBINHOOD_CHAIN_ID) {
    addFlag(flags, 'WRONG_CHAIN');
  }
  return parsed;
}

export function analyzeTypedData(obj, signerAddress) {
  const unknownFallback = {
    family: 'unknown',
    summary: 'Nelu cannot tell what this signature allows, so it will not say it is safe.',
    facts: {},
    flags: ['UNKNOWN_TYPED_DATA'],
  };

  let data = obj;
  if (typeof obj === 'string') {
    try {
      data = JSON.parse(obj);
    } catch {
      return unknownFallback;
    }
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return unknownFallback;
  }

  const signerLower = normAddr(signerAddress);
  const domain = data.domain && typeof data.domain === 'object' ? data.domain : null;
  const types = data.types && typeof data.types === 'object' ? data.types : null;
  const primaryType = typeof data.primaryType === 'string' ? data.primaryType.trim() : '';
  const message = data.message && typeof data.message === 'object' ? data.message : {};
  const flags = [];
  const nowSec = BigInt(Math.floor(Date.now() / 1000));

  // 1. Permit2
  if (domain && typeof domain.name === 'string' && domain.name.trim() === 'Permit2') {
    checkDomainChain(domain, flags);
    const spender = normAddr(message.spender);
    const sigDeadlineRaw = toBigIntSafe(message.sigDeadline, null);
    const sigInfo = formatExpiration(sigDeadlineRaw, nowSec);
    if (sigInfo.isLongLived) addFlag(flags, 'LONG_LIVED_PERMIT');

    const owner = normAddr(message.owner);
    if (owner && signerLower && owner !== signerLower) {
      addFlag(flags, 'PERMIT_SIGNER_MISMATCH');
    }

    if (Array.isArray(message.details)) {
      let anyUnlimited = false;
      let maxExp = null;
      let maxExpInfo = formatExpiration(null, nowSec);
      const items = message.details.map((d) => {
        const token = normAddr(d?.token);
        const amount = toBigIntSafe(d?.amount, 0n);
        const unlimited = amount === MAX_UINT160 || isUnlimited(amount);
        const expRaw = toBigIntSafe(d?.expiration, null);
        const expInfo = formatExpiration(expRaw, nowSec);
        if (unlimited) anyUnlimited = true;
        if (expInfo.isLongLived) addFlag(flags, 'LONG_LIVED_PERMIT');
        if (expRaw !== null && (maxExp === null || expRaw > maxExp)) {
          maxExp = expRaw;
          maxExpInfo = expInfo;
        }
        return {
          token,
          amount,
          unlimited,
          expiration: expInfo.date,
          expirationRaw: expRaw,
          daysFromNow: expInfo.daysFromNow,
          nonce: toBigIntSafe(d?.nonce, 0n),
        };
      });

      if (anyUnlimited) addFlag(flags, 'UNLIMITED_APPROVAL');

      return {
        family: 'permit2',
        summary: anyUnlimited
          ? `Permit2 batch signature lets ${spender || 'the spender'} spend unlimited amounts across ${items.length} token(s).`
          : `Permit2 batch signature lets ${spender || 'the spender'} spend ${items.length} token(s).`,
        facts: {
          spender,
          token: items[0]?.token ?? null,
          amount: items[0]?.amount ?? 0n,
          unlimited: anyUnlimited,
          expiration: maxExp !== null ? maxExpInfo.date : sigInfo.date,
          daysFromNow: maxExp !== null ? maxExpInfo.daysFromNow : sigInfo.daysFromNow,
          sigDeadline: sigInfo.date,
          items,
        },
        flags,
      };
    }

    const details = message.details && typeof message.details === 'object' ? message.details : {};
    const token = normAddr(details.token);
    const amount = toBigIntSafe(details.amount, 0n);
    const unlimited = amount === MAX_UINT160 || isUnlimited(amount);
    const expRaw = toBigIntSafe(details.expiration, null);
    const expInfo = formatExpiration(expRaw, nowSec);
    const nonce = toBigIntSafe(details.nonce, 0n);

    if (unlimited) addFlag(flags, 'UNLIMITED_APPROVAL');
    if (expInfo.isLongLived) addFlag(flags, 'LONG_LIVED_PERMIT');

    return {
      family: 'permit2',
      summary: unlimited
        ? `Permit2 signature lets ${spender || 'the spender'} spend an unlimited amount of ${token || 'your token'}.`
        : `Permit2 signature lets ${spender || 'the spender'} spend ${amount.toString()} base units of ${token || 'your token'}.`,
      facts: {
        spender,
        token,
        amount,
        unlimited,
        expiration: expRaw !== null ? expInfo.date : sigInfo.date,
        expirationRaw: expRaw,
        daysFromNow: expRaw !== null ? expInfo.daysFromNow : sigInfo.daysFromNow,
        nonce,
        sigDeadline: sigInfo.date,
      },
      flags,
    };
  }

  // 2. ERC-2612 Permit
  if (primaryType === 'Permit' && types && Object.prototype.hasOwnProperty.call(types, 'Permit')) {
    checkDomainChain(domain, flags);
    const owner = normAddr(message.owner);
    const spender = normAddr(message.spender);
    const value = toBigIntSafe(message.value ?? message.amount, 0n);
    const unlimited = isUnlimited(value);
    const deadlineRaw = toBigIntSafe(message.deadline ?? message.expiry, null);
    const deadlineInfo = formatExpiration(deadlineRaw, nowSec);
    const ownerEqualsSigner = Boolean(owner && signerLower && owner === signerLower);

    if (unlimited) addFlag(flags, 'UNLIMITED_APPROVAL');
    if (deadlineInfo.isLongLived) addFlag(flags, 'LONG_LIVED_PERMIT');
    if (owner && signerLower && owner !== signerLower) {
      addFlag(flags, 'PERMIT_SIGNER_MISMATCH');
    }

    return {
      family: 'permit',
      summary: unlimited
        ? `ERC-20 Permit lets ${spender || 'the spender'} spend an unlimited amount of your tokens without an on-chain approval tx.`
        : `ERC-20 Permit lets ${spender || 'the spender'} spend ${value.toString()} base units until ${deadlineInfo.date}.`,
      facts: {
        owner,
        spender,
        value,
        unlimited,
        deadline: deadlineInfo.date,
        deadlineRaw,
        daysFromNow: deadlineInfo.daysFromNow,
        ownerEqualsSigner,
        nonce: toBigIntSafe(message.nonce, null),
      },
      flags,
    };
  }

  // 3. Seaport
  if (domain && typeof domain.name === 'string' && domain.name.trim() === 'Seaport') {
    checkDomainChain(domain, flags);
    const offerer = normAddr(message.offerer) || signerLower;
    const offer = Array.isArray(message.offer) ? message.offer : [];
    const consideration = Array.isArray(message.consideration) ? message.consideration : [];

    const paysOfferer =
      Boolean(offerer) &&
      consideration.some((item) => {
        if (!item || typeof item !== 'object') return false;
        const recipient = normAddr(item.recipient);
        if (recipient !== offerer) return false;
        const startAmt = toBigIntSafe(item.startAmount, null);
        const endAmt = toBigIntSafe(item.endAmount, null);
        if (startAmt === null && endAmt === null) return true;
        return (startAmt !== null && startAmt > 0n) || (endAmt !== null && endAmt > 0n);
      });

    if (!paysOfferer) {
      addFlag(flags, 'FREE_LISTING');
    }

    const endTimeRaw = toBigIntSafe(message.endTime, null);
    const endInfo = formatExpiration(endTimeRaw, nowSec);

    return {
      family: 'seaport',
      summary: paysOfferer
        ? `Seaport order offering ${offer.length} item(s) with payment returning to ${offerer}.`
        : `Seaport order offers ${offer.length} item(s) and sends nothing back to the offerer.`,
      facts: {
        offerer,
        offer,
        consideration,
        paysOfferer,
        endTime: endInfo.date,
        daysFromNow: endInfo.daysFromNow,
      },
      flags,
    };
  }

  // 4. EIP-7702 delegation / authorization
  const authList = Array.isArray(data.authorizationList)
    ? data.authorizationList
    : Array.isArray(data.authorizations)
      ? data.authorizations
      : Array.isArray(message.authorizationList)
        ? message.authorizationList
        : null;
  const hasTopLevelTuple = 'chainId' in data && 'address' in data && 'nonce' in data;
  const mentionsDelegation = /delegat/i.test(primaryType);

  if (authList || hasTopLevelTuple || mentionsDelegation) {
    const firstAuth = authList && authList.length > 0 && typeof authList[0] === 'object' ? authList[0] : null;
    const rawChainId =
      firstAuth?.chainId !== undefined
        ? firstAuth.chainId
        : data.chainId !== undefined
          ? data.chainId
          : message.chainId !== undefined
            ? message.chainId
            : domain?.chainId;
    const chainId =
      rawChainId === undefined || rawChainId === null || rawChainId === ''
        ? null
        : toBigIntSafe(rawChainId, null);

    const delegate =
      normAddr(firstAuth?.address) ||
      normAddr(data.address) ||
      normAddr(message.delegate) ||
      normAddr(message.implementation) ||
      normAddr(message.address) ||
      null;

    if (chainId === null || chainId === 0n) {
      addFlag(flags, 'EIP7702_ANY_CHAIN');
    } else if (chainId !== ROBINHOOD_CHAIN_ID) {
      addFlag(flags, 'WRONG_CHAIN');
    }

    return {
      family: '7702',
      summary:
        chainId === null || chainId === 0n
          ? `EIP-7702 delegation lets ${delegate || 'an unknown contract'} act as your wallet on any chain.`
          : `EIP-7702 delegation lets ${delegate || 'an unknown contract'} act as your wallet on chain ${chainId.toString()}.`,
      facts: {
        delegate,
        chainId,
        nonce: toBigIntSafe(firstAuth?.nonce ?? data.nonce ?? message.nonce, null),
      },
      flags,
    };
  }

  // 5. Login / SignIn / Authentication
  if (
    (primaryType === 'Login' || primaryType === 'SignIn' || primaryType === 'Authentication') &&
    !hasSensitiveKeys(message)
  ) {
    checkDomainChain(domain, flags);
    return {
      family: 'login',
      summary: 'Sign-in message proving wallet ownership. It has no token, spending limit, or transfer fields.',
      facts: {
        primaryType,
        domainName: typeof domain?.name === 'string' ? domain.name : null,
      },
      flags,
    };
  }

  // 6. Unknown typed data
  checkDomainChain(domain, flags);
  const owner = normAddr(message.owner);
  if (owner && signerLower && owner !== signerLower) {
    addFlag(flags, 'PERMIT_SIGNER_MISMATCH');
  }
  if (message.approved === true && message.operator) {
    addFlag(flags, 'APPROVAL_FOR_ALL');
  }
  addFlag(flags, 'UNKNOWN_TYPED_DATA');

  return {
    family: 'unknown',
    summary: 'Nelu cannot tell what this signature allows, so it will not say it is safe.',
    facts: {
      primaryType: primaryType || null,
      domainName: typeof domain?.name === 'string' ? domain.name : null,
    },
    flags,
  };
}

function decodePunycodeLabel(input) {
  const base = 36;
  const tmin = 1;
  const tmax = 26;
  const skew = 38;
  const damp = 700;
  let n = 128;
  let i = 0;
  let bias = 72;

  const delim = input.lastIndexOf('-');
  const output = delim > 0 ? Array.from(input.slice(0, delim), (c) => c.codePointAt(0)) : [];
  if (output.some((cp) => cp >= 128)) return null;

  let index = delim > 0 ? delim + 1 : 0;
  while (index < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = base; ; k += base) {
      if (index >= input.length) return null;
      const cp = input.charCodeAt(index++);
      const digit = cp >= 48 && cp <= 57 ? cp - 22 : cp >= 97 && cp <= 122 ? cp - 97 : 36;
      if (digit >= base) return null;
      i += digit * w;
      const t = k <= bias ? tmin : k >= bias + tmax ? tmax : k - bias;
      if (digit < t) break;
      w *= base - t;
    }

    const len = output.length + 1;
    let delta = oldi === 0 ? Math.floor((i - oldi) / damp) : (i - oldi) >> 1;
    delta += Math.floor(delta / len);
    let k = 0;
    while (delta > ((base - tmin) * tmax) >> 1) {
      delta = Math.floor(delta / (base - tmin));
      k += base;
    }
    bias = k + Math.floor(((base - tmin + 1) * delta) / (delta + skew));
    n += Math.floor(i / len);
    i %= len;
    if (n > 0x10ffff) return null;
    output.splice(i++, 0, n);
  }

  return String.fromCodePoint(...output);
}

const NON_LATIN_CHAR_RE = /[^\p{Script=Latin}0-9.-]/u;
const LATIN_COMBINING_RE = /\p{Script=Latin}\p{Mark}/u;

export function classifyLink(input) {
  if (typeof input !== 'string' || !input.trim()) {
    return { host: '', punycode: false, suspiciousChars: false, ascii: '' };
  }

  let raw = input.trim();
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  raw = raw.split(/[/?#]/)[0];
  if (raw.includes('@')) {
    raw = raw.slice(raw.lastIndexOf('@') + 1);
  }
  if (!raw.startsWith('[')) {
    raw = raw.replace(/:\d+$/, '');
  }

  const ascii = raw;
  const lower = raw.toLowerCase();
  const labels = lower.split('.');
  let punycode = false;
  let decodeFailed = false;

  const decodedLabels = labels.map((label) => {
    if (label.startsWith('xn--')) {
      punycode = true;
      const decoded = decodePunycodeLabel(label.slice(4));
      if (decoded === null) {
        decodeFailed = true;
        return label;
      }
      return decoded.toLowerCase();
    }
    return label;
  });

  const host = decodedLabels.join('.');
  let suspiciousChars = decodeFailed || LATIN_COMBINING_RE.test(host.normalize('NFD'));

  if (!suspiciousChars) {
    for (const ch of host) {
      if (!/^[a-z0-9.-]$/.test(ch) && NON_LATIN_CHAR_RE.test(ch)) {
        suspiciousChars = true;
        break;
      }
    }
  }

  return {
    host,
    punycode,
    suspiciousChars,
    ascii,
  };
}

export function normalize(input) {
  if (typeof input === 'string') {
    return input.trim();
  }

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      kind: 'unknown',
      error: 'Input must be a string or a transaction object.',
      note: 'Input must be a string or a transaction object.',
    };
  }

  const out = { ...input };

  if (typeof out.to === 'string') {
    out.to = out.to.trim().toLowerCase();
  }
  if (typeof out.from === 'string') {
    out.from = out.from.trim().toLowerCase();
  }
  if (typeof out.value === 'string') {
    out.value = out.value.trim();
  }

  if (out.data !== undefined && out.data !== null) {
    if (typeof out.data !== 'string') {
      return {
        kind: 'unknown',
        error: 'Transaction data must be a hex string.',
        note: 'Transaction data must be a hex string.',
      };
    }

    const trimmed = out.data.trim().toLowerCase();
    if (trimmed === '' || trimmed === '0x') {
      out.data = '0x';
    } else if (!/^(?:0x)?[0-9a-f]+$/.test(trimmed)) {
      return {
        kind: 'unknown',
        error: 'Transaction data is not valid hex.',
        note: 'Transaction data is not valid hex.',
      };
    } else {
      let body = trimmed.replace(/^0x/, '');
      if (body.length % 2 === 1) {
        body = '0' + body;
      }
      out.data = '0x' + body;
    }
  }

  return out;
}
