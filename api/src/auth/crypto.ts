import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'crypto';

/* ---------------------------------------------------------------- passwords
 * scrypt (memory-hard, built into Node). Stored as scrypt$N$r$p$salt$hash.
 */
const N = 1 << 15, R = 8, P = 1, KEYLEN = 64;
const scryptAsync = (pw: string, salt: Buffer, n: number, r: number, p: number) =>
  new Promise<Buffer>((res, rej) =>
    scrypt(pw.normalize('NFKC'), salt, KEYLEN, { N: n, r, p, maxmem: 256 * n * r }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

// A fixed hash to compare against when the email is unknown, so timing does not reveal accounts.
const DUMMY = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  const [alg, n, r, p, salt, key] = (stored || DUMMY).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64');
  const got = await scryptAsync(pw, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p));
  return stored !== null && want.length === got.length && timingSafeEqual(want, got);
}

/** Password policy (BRD §11.3): length over complexity rules. */
export function passwordProblem(pw: string, email: string): string | null {
  if (typeof pw !== 'string' || pw.length < 12) return 'Use at least 12 characters';
  if (pw.length > 128) return 'Use at most 128 characters';
  const local = email.split('@')[0].toLowerCase();
  if (local.length >= 4 && pw.toLowerCase().includes(local)) return 'Do not include your email name';
  if (/^(.)\1+$/.test(pw)) return 'Do not repeat one character';
  return null;
}

/* ---------------------------------------------------------------- tokens */
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (t: string) => createHash('sha256').update(t).digest();

/* ---------------------------------------------------------------- TOTP (RFC 6238, SHA-1, 30 s, 6 digits) */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, '').toUpperCase();
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch); if (i < 0) continue;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totp(secretB32: string, at = Date.now(), step = 30): string {
  const counter = Math.floor(at / 1000 / step);
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}
/** Accepts the current code and one step either side (clock drift). */
export function verifyTotp(secretB32: string, code: string, at = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  return [-1, 0, 1].some((d) => {
    const want = Buffer.from(totp(secretB32, at + d * 30_000));
    return timingSafeEqual(want, Buffer.from(code));
  });
}
export const newTotpSecret = () => base32Encode(randomBytes(20));

/* ---------------------------------------------------------------- secret encryption (AES-256-GCM) */
function key(): Buffer {
  const k = process.env.MFA_KEY;
  if (!k) throw new Error('MFA_KEY is not set (32 bytes, base64)');
  const b = Buffer.from(k, 'base64');
  if (b.length !== 32) throw new Error('MFA_KEY must be 32 bytes, base64');
  return b;
}
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}
export function decrypt(blob: string): string {
  const [v, iv, tag, enc] = blob.split('.');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}
