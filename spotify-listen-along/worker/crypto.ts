// Small Web Crypto helpers: AES-GCM for refresh tokens at rest, SHA-256 for session ids, random ids.

const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromB64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toB64Url = (bytes: Uint8Array): string => toB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(b64Key: string): Promise<CryptoKey> {
  let key = keyCache.get(b64Key);
  if (!key) {
    const raw = fromB64(b64Key);
    if (raw.length !== 32) throw new Error("TOKEN_ENC_KEY must be 32 bytes, base64-encoded");
    key = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    keyCache.set(b64Key, key);
  }
  return key;
}

/** Returns base64(iv || ciphertext). */
export async function encryptString(plain: string, b64Key: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await importKey(b64Key), enc.encode(plain)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return toB64(out);
}

export async function decryptString(b64: string, b64Key: string): Promise<string> {
  const data = fromB64(b64);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, await importKey(b64Key), data.slice(12));
  return dec.decode(pt);
}

export async function sha256Hex(s: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const randomToken = (bytes = 32): string => toB64Url(crypto.getRandomValues(new Uint8Array(bytes)));

/** Short lowercase suffix for room slugs, e.g. "k3x9". */
export function randomSuffix(len = 4): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return [...crypto.getRandomValues(new Uint8Array(len))].map((b) => alphabet[b % alphabet.length]).join("");
}
