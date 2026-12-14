import crypto from 'crypto';
import type { UserRecord } from '../types.ts';

export interface SessionPayload {
  sub: number;
  username: string;
  role: 'admin' | 'user';
  tenantId: string;
  jti: string;
  iat: number;
  exp: number;
}

const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

// Signing key comes from server-side process.env with a cryptographically strong in-memory fallback.
const SESSION_SIGNING_KEY =
  (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

// Server-side revocation store (jti -> expiration timestamp in seconds) so logged-out tokens stop working immediately.
const revokedJtis = new Map<string, number>();

// Lightweight in-memory failed login throttle (key -> { count, windowStartMs })
const failedLoginAttempts = new Map<string, { count: number; windowStartMs: number }>();
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 25;

function pruneRevokedTokens(nowSec: number): void {
  if (revokedJtis.size < 200) return;
  for (const [jti, exp] of revokedJtis.entries()) {
    if (exp <= nowSec) {
      revokedJtis.delete(jti);
    }
  }
}

function signPayloadSegment(payloadB64: string): string {
  return crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payloadB64).digest('base64url');
}

export function issueSessionToken(
  user: Pick<UserRecord, 'id' | 'username' | 'role'>,
  tenantId: string,
): { token: string; expiresAt: string } {
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + SESSION_TTL_SECONDS;
  const payload: SessionPayload = {
    sub: user.id,
    username: user.username,
    role: user.role,
    tenantId,
    jti: crypto.randomBytes(16).toString('hex'),
    iat: nowSec,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayloadSegment(payloadB64);
  return {
    token: `${payloadB64}.${signature}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifySessionToken(rawToken: string): SessionPayload | null {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const parts = rawToken.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = signPayloadSegment(payloadB64);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  let parsed: SessionPayload;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SessionPayload;
  } catch {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    typeof parsed.sub !== 'number' ||
    typeof parsed.username !== 'string' ||
    (parsed.role !== 'admin' && parsed.role !== 'user') ||
    typeof parsed.tenantId !== 'string' ||
    typeof parsed.jti !== 'string' ||
    typeof parsed.exp !== 'number' ||
    parsed.exp <= nowSec
  ) {
    return null;
  }

  if (revokedJtis.has(parsed.jti)) {
    return null;
  }

  return parsed;
}

export function revokeSessionToken(rawToken: string): void {
  const verified = verifySessionToken(rawToken);
  if (!verified) return;
  const nowSec = Math.floor(Date.now() / 1000);
  pruneRevokedTokens(nowSec);
  revokedJtis.set(verified.jti, verified.exp);
}

export function extractBearerToken(authHeader: string | undefined): string {
  if (!authHeader || typeof authHeader !== 'string') return '';
  const match = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authHeader.trim());
  return match ? match[1] : '';
}

export function isEnvAdminPasscodeConfigured(): boolean {
  return Boolean((process.env.N3RAH_ADMIN_PASSCODE || '').trim());
}

export function verifyEnvAdminPasscode(candidate: string): boolean {
  const configured = (process.env.N3RAH_ADMIN_PASSCODE || '').trim();
  if (!configured || !candidate) return false;
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(configured).digest();
  return crypto.timingSafeEqual(a, b);
}

export function checkLoginThrottle(clientKey: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const entry = failedLoginAttempts.get(clientKey);
  if (!entry) return { allowed: true };
  if (now - entry.windowStartMs > LOGIN_WINDOW_MS) {
    failedLoginAttempts.delete(clientKey);
    return { allowed: true };
  }
  if (entry.count >= LOGIN_MAX_FAILURES) {
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - entry.windowStartMs)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

export function recordFailedLogin(clientKey: string): void {
  const now = Date.now();
  const entry = failedLoginAttempts.get(clientKey);
  if (!entry || now - entry.windowStartMs > LOGIN_WINDOW_MS) {
    failedLoginAttempts.set(clientKey, { count: 1, windowStartMs: now });
  } else {
    entry.count += 1;
  }
}

export function clearFailedLogin(clientKey: string): void {
  failedLoginAttempts.delete(clientKey);
}
