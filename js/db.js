// js/db.js
// Neon Data API + Neon Auth (anonymous token). No library, no build step.
// Agar token nahi milta, Neon chup-chaap off ho jaata hai aur site local lists par chalti hai.

export const NEON_URL  = "https://ep-solitary-bar-bnsf1j6a.apirest.c-10.us-east-2.aws.neon.tech/neondb/rest/v1";
export const NEON_AUTH = "https://ep-solitary-bar-bnsf1j6a.neonauth.c-10.us-east-2.aws.neon.tech/neondb/auth";

const PHISHING_URL = "https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json";
const NELU_URL     = "data/threats.json";

export let neonEnabled = false;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function request(url, opts = {}, ms = 20000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
      const res = await fetch(url, { ...opts, signal: ac.signal });
      clearTimeout(timer);
      if ((res.status === 429 || res.status === 503) && attempt === 0) { await sleep(800); continue; }
      return res;
    } catch (_) {
      clearTimeout(timer);
      if (attempt === 0) { await sleep(800); continue; }
      return null;
    }
  }
  return null;
}

/* ---------- Neon Auth: anonymous token ---------- */

let tokenPromise = null;

function pickToken(value) {
  if (!value) return null;
  if (typeof value === "string") {
    const s = value.trim().replace(/^"|"$/g, "");
    return s.split(".").length === 3 ? s : null;
  }
  const keys = ["token", "access_token", "accessToken", "jwt", "id_token", "idToken"];
  for (const k of keys) {
    const t = pickToken(value[k]);
    if (t) return t;
  }
  if (value.data) return pickToken(value.data);
  return null;
}

export function getAnonToken() {
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const res = await request(`${NEON_AUTH}/token/anonymous`, {
      method: "GET",
      headers: { Accept: "application/json" }
    });
    if (!res || !res.ok) return null;
    const text = await res.text();
    let token = null;
    try { token = pickToken(JSON.parse(text)); } catch (_) { token = pickToken(text); }
    if (token) neonEnabled = true;
    return token;
  })();
  return tokenPromise;
}

/* ---------- Neon Data API ---------- */

async function authHeaders(extra) {
  const token = await getAnonToken();
  if (!token) return null;
  return { Authorization: `Bearer ${token}`, Accept: "application/json", ...extra };
}

// GET rows. path example: "/threat_entries?select=*&order=verified_at.desc&limit=50"
export async function dbSelect(path, extraHeaders) {
  const headers = await authHeaders(extraHeaders);
  if (!headers) return { ok: false, off: true };
  const res = await request(NEON_URL + path, { method: "GET", headers });
  if (!res || !res.ok) return { ok: false, status: res ? res.status : 0 };
  try {
    return { ok: true, data: await res.json(), range: res.headers.get("content-range") };
  } catch (_) {
    return { ok: false };
  }
}

// Exact row count. null agar na mile.
export async function dbCount(table) {
  const r = await dbSelect(`/${table}?select=*&limit=1`, { Prefer: "count=exact" });
  if (!r.ok || !r.range) return null;
  const total = String(r.range).split("/")[1];
  const n = parseInt(total, 10);
  return Number.isFinite(n) ? n : null;
}

// Insert. rows = ek object ya array.
export async function dbInsert(table, rows, extraHeaders) {
  const headers = await authHeaders({ "Content-Type": "application/json", Prefer: "return=representation", ...extraHeaders });
  if (!headers) return { ok: false, off: true };
  const res = await request(`${NEON_URL}/${table}`, {
    method: "POST",
    headers,
    body: JSON.stringify(rows)
  });
  if (!res) return { ok: false, status: 0 };
  if (!res.ok) return { ok: false, status: res.status };
  try { return { ok: true, data: await res.json() }; } catch (_) { return { ok: true, data: null }; }
}

/* ---------- Local lists (Neon ke bina bhi chalti hain) ---------- */

let phishingPromise = null;

export function loadPhishingList() {
  if (phishingPromise) return phishingPromise;
  phishingPromise = (async () => {
    const res = await request(PHISHING_URL, { method: "GET" });
    if (!res || !res.ok) return { ok: false, error: "unreachable" };
    try {
      const json = await res.json();
      const blacklist = new Set(json.blacklist || []);
      const whitelist = new Set(json.whitelist || []);
      return { ok: true, blacklist, whitelist, count: blacklist.size };
    } catch (_) {
      return { ok: false, error: "bad json" };
    }
  })();
  return phishingPromise;
}

let neluPromise = null;

export function loadNeluList() {
  if (neluPromise) return neluPromise;
  neluPromise = (async () => {
    const res = await request(NELU_URL, { method: "GET" }, 12000);
    if (!res || !res.ok) return { ok: false, error: "unreachable" };
    try {
      const json = await res.json();
      return { ok: true, entries: Array.isArray(json.entries) ? json.entries : [] };
    } catch (_) {
      return { ok: false, error: "bad json" };
    }
  })();
  return neluPromise;
}