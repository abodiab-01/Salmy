import crypto from 'node:crypto';
import { decryptScopedSecret, encryptScopedSecret } from './sessionVault.ts';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input: string): Buffer {
  const normalized = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of normalized) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

function hotp(key: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const code = binary % 10 ** TOTP_DIGITS;
  return String(code).padStart(TOTP_DIGITS, '0');
}

export function generateTotpSecret(): string {
  return encodeBase32(crypto.randomBytes(20));
}

export function buildOtpAuthUri(numioNumber: string, secret: string): string {
  const issuer = 'Numio';
  const label = encodeURIComponent(`${issuer}:${numioNumber}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function verifyTotpCode(secret: string, rawCode: string, window = 1): boolean {
  const cleanCode = rawCode.replace(/\D/g, '');
  if (!/^\d{6}$/.test(cleanCode)) return false;

  const key = decodeBase32(secret);
  if (key.length < 10) return false;

  const currentCounter = Math.floor(Date.now() / 1000 / TOTP_STEP_SECONDS);
  const submitted = Buffer.from(cleanCode, 'utf8');

  for (let delta = -window; delta <= window; delta += 1) {
    const candidate = Buffer.from(hotp(key, currentCounter + delta), 'utf8');
    if (candidate.length === submitted.length && crypto.timingSafeEqual(candidate, submitted)) {
      return true;
    }
  }
  return false;
}

export function encryptTotpSecret(userId: string, secret: string): string {
  return encryptScopedSecret(`totp:${userId}`, secret);
}

export function decryptTotpSecret(
  userId: string,
  envelope: string | null | undefined
): string | null {
  return decryptScopedSecret(`totp:${userId}`, envelope);
}
