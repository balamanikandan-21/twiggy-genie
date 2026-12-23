/**
 * Passwords: scrypt (memory-hard, built into Node) with a per-user random salt.
 * Stored as "scrypt$<salt b64>$<hash b64>". Compared in constant time.
 *
 * Tokens: 32 random bytes, base64url, prefixed "tg_" so they are easy to spot in
 * logs and secret scanners. Only sha256(token) is stored in the DB.
 */
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [algo, saltB64, hashB64] = stored.split("$");
  if (algo !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function newToken(): string {
  return `tg_${randomBytes(32).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 128-bit random confirmation id. Unguessable, so it cannot be forged by an LLM. */
export function newConfirmationId(): string {
  return `cnf_${randomBytes(16).toString("base64url")}`;
}
