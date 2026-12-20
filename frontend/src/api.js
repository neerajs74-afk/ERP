// Thin API client. Phase 0 dev sign-in sends tenant and user as headers.

const KEY = 'erp.session';

export function loadSession() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
export function saveSession(s) {
  try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `HTTP ${status}`);
    this.status = status;
    this.code = body?.code;
    this.issues = body?.issues;
    this.next = body?.next;
    this.needTenant = body?.needTenant;
    this.rows = body?.rows;
  }
}

// In session mode the httpOnly cookie carries identity; the browser sends it automatically.
// In dev mode the chosen synthetic user goes in headers.
let authMode = null;
export const setAuthMode = (m) => { authMode = m };
export const getAuthMode = () => authMode;

/* A reason for a change that may need approval (sensitive fields, migration 0020), sent with the next saves,
   and the approval requests the last save raised. */
let changeReason = ''
let lastApproval = null
export const setChangeReason = (r) => { changeReason = (r || '').trim() }
export const takeApproval = () => { const a = lastApproval; lastApproval = null; return a }

export async function api(path, { method = 'GET', body, session } = {}) {
  const s = authMode === 'dev' ? (session || loadSession()) : null;
  const res = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-erp-request': '1',
      ...(s && s.tenantId ? { 'x-tenant-id': s.tenantId, 'x-user-id': s.userId } : {}),
      ...(changeReason && method !== 'GET' ? { 'x-change-reason': encodeURIComponent(changeReason) } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null } catch { data = { message: text } }
  if (!res.ok) throw new ApiError(res.status, data);
  if (data && data.approvalRequested) lastApproval = [...(lastApproval || []), ...data.approvalRequested];
  return data;
}

/** Download a file from the API (cookies or dev headers) and hand it to the browser. */
export async function apiDownload(path, fileName) {
  const s = authMode === 'dev' ? loadSession() : null
  const res = await fetch(`/api/v1${path}`, {
    credentials: 'same-origin',
    headers: s && s.tenantId ? { 'x-tenant-id': s.tenantId, 'x-user-id': s.userId } : {},
  })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null))
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/** Read a File as base64 (no data: prefix). */
export const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result).split(',')[1] || '')
  r.onerror = () => reject(r.error)
  r.readAsDataURL(file)
})

// Formatting helpers (Indian digit grouping for INR)
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intl = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtInr = (v) => (v === null || v === undefined || v === '' ? '' : inr.format(Number(v)));
export const fmtAmt = (v, cur = 'INR') => (v === null || v === undefined || v === '' ? '' : (cur === 'INR' ? inr : intl).format(Number(v)));

// Exact decimal sum of 2-dp strings (paise as BigInt), so totals never drift.
export function sum2(values) {
  let p = 0n;
  for (const v of values) {
    const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v ?? '').trim());
    if (m) p += BigInt(m[1]) * 100n + BigInt((m[2] || '').padEnd(2, '0'));
  }
  const s = p.toString().padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

export const today = () => new Date().toISOString().slice(0, 10);
