/**
 * Zero-dependency monday.com HS256 JWT sessionToken & webhook verifier.
 * Uses Node.js native crypto.createHmac('sha256') + crypto.timingSafeEqual.
 *
 * Fail-closed when MONDAY_SIGNING_SECRET is configured; graceful dev-unverified
 * mode when no signing secret is set (for local unit tests / offline dev).
 */

import crypto from 'node:crypto';

export class AuthError extends Error {
  constructor(message = 'Unauthorized', code = 'UNAUTHORIZED') {
    super(message);
    this.name = 'AuthError';
    this.statusCode = 401;
    this.code = code;
  }
}

export function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function base64UrlDecodeToBuffer(str) {
  if (typeof str !== 'string' || str.length === 0 || !/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new AuthError('Unauthorized: malformed base64url segment', 'MALFORMED_TOKEN');
  }
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

/**
 * Sign a monday.com-compatible HS256 JWT (primarily used by tests & local tooling).
 */
export function signMondayJwt(payload, secret, { header = { alg: 'HS256', typ: 'JWT' } } = {}) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('Signing secret must be a non-empty string');
  }
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload ?? {}));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Verify a monday.com HS256 JWT and extract normalized session/webhook claims.
 */
export function verifyMondayJwt(token, secret, { nowSec = Math.floor(Date.now() / 1000), clockToleranceSec = 0 } = {}) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new AuthError('Unauthorized: signing secret not configured', 'NO_SECRET');
  }
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new AuthError('Unauthorized: missing JWT token', 'MISSING_TOKEN');
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    throw new AuthError('Unauthorized: malformed JWT structure', 'MALFORMED_TOKEN');
  }

  const [headerB64, payloadB64, sigB64] = parts;

  let header;
  let payload;
  let sigBuf;
  try {
    header = JSON.parse(base64UrlDecodeToBuffer(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecodeToBuffer(payloadB64).toString('utf8'));
    sigBuf = base64UrlDecodeToBuffer(sigB64);
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError('Unauthorized: invalid JWT encoding', 'MALFORMED_TOKEN');
  }

  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    throw new AuthError('Unauthorized: invalid JWT header', 'INVALID_HEADER');
  }
  if (header.alg !== 'HS256') {
    throw new AuthError(`Unauthorized: unsupported JWT algorithm "${String(header.alg ?? 'none')}"`, 'INVALID_ALGORITHM');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AuthError('Unauthorized: invalid JWT payload', 'INVALID_PAYLOAD');
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();

  if (sigBuf.length !== expectedSig.length || !crypto.timingSafeEqual(sigBuf, expectedSig)) {
    throw new AuthError('Unauthorized: invalid JWT signature', 'INVALID_SIGNATURE');
  }

  if (payload.exp !== undefined) {
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
      throw new AuthError('Unauthorized: invalid exp claim', 'INVALID_EXP');
    }
    if (nowSec > payload.exp + clockToleranceSec) {
      throw new AuthError('Unauthorized: JWT session token expired', 'TOKEN_EXPIRED');
    }
  }

  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) {
      throw new AuthError('Unauthorized: invalid nbf claim', 'INVALID_NBF');
    }
    if (nowSec + clockToleranceSec < payload.nbf) {
      throw new AuthError('Unauthorized: JWT token not yet active', 'TOKEN_NOT_ACTIVE');
    }
  }

  const dat = payload.dat && typeof payload.dat === 'object' && !Array.isArray(payload.dat)
    ? payload.dat
    : {};

  const rawAccountId = dat.account_id ?? dat.accountId ?? payload.account_id ?? payload.accountId ?? null;
  const rawUserId = dat.user_id ?? dat.userId ?? payload.user_id ?? payload.userId ?? null;
  const rawAppId = dat.app_id ?? dat.appId ?? payload.app_id ?? payload.appId ?? null;
  const rawAppVersionId = dat.app_version_id ?? dat.appVersionId ?? payload.app_version_id ?? null;
  const shortLivedToken =
    typeof dat.shortLivedToken === 'string' && dat.shortLivedToken.trim()
      ? dat.shortLivedToken.trim()
      : (typeof payload.shortLivedToken === 'string' && payload.shortLivedToken.trim()
          ? payload.shortLivedToken.trim()
          : null);

  return {
    mode: 'verified',
    verified: true,
    accountId: rawAccountId != null && String(rawAccountId).trim() !== '' ? String(rawAccountId).trim() : null,
    userId: rawUserId != null && String(rawUserId).trim() !== '' ? String(rawUserId).trim() : null,
    shortLivedToken,
    isAdmin: Boolean(dat.is_admin ?? dat.isAdmin ?? payload.is_admin ?? payload.isAdmin ?? false),
    appId: rawAppId != null && String(rawAppId).trim() !== '' ? String(rawAppId).trim() : null,
    appVersionId: rawAppVersionId != null && String(rawAppVersionId).trim() !== '' ? String(rawAppVersionId).trim() : null,
    slug: typeof dat.slug === 'string' ? dat.slug : null,
    exp: payload.exp ?? null,
    iat: payload.iat ?? null,
    raw: payload
  };
}

/**
 * Extract JWT from Authorization header (`Bearer <jwt>` or raw `<jwt>` for webhooks)
 * or `x-monday-session-token` header.
 */
export function extractSessionToken(req, { allowRawAuthorization = true } = {}) {
  const headers = req?.headers ?? {};
  const authHeader = typeof headers.authorization === 'string' ? headers.authorization.trim() : '';
  if (authHeader) {
    if (/^bearer\s+/i.test(authHeader)) {
      const stripped = authHeader.replace(/^bearer\s+/i, '').trim();
      return stripped || null;
    }
    if (allowRawAuthorization) {
      return authHeader;
    }
  }

  const sessionHeader = headers['x-monday-session-token'];
  if (typeof sessionHeader === 'string' && sessionHeader.trim()) {
    return sessionHeader.trim();
  }
  return null;
}

/**
 * Authenticate an incoming HTTP request against MONDAY_SIGNING_SECRET.
 * - When signingSecret is set: strictly fail-closed (throws AuthError 401 on missing/invalid JWT).
 * - When signingSecret is NOT set: returns graceful offline/dev context `{ mode: 'dev-unverified', verified: false }`.
 */
export function authenticateRequest(req, { signingSecret = null, allowRawAuthorization = true, nowSec } = {}) {
  const token = extractSessionToken(req, { allowRawAuthorization });

  if (!signingSecret) {
    return {
      mode: 'dev-unverified',
      verified: false,
      accountId: null,
      userId: null,
      shortLivedToken: null,
      isAdmin: false,
      appId: null,
      appVersionId: null,
      slug: null,
      exp: null,
      iat: null,
      token
    };
  }

  if (!token) {
    throw new AuthError('Unauthorized: missing monday.com session token', 'MISSING_TOKEN');
  }

  const verified = verifyMondayJwt(token, signingSecret, { nowSec });
  return {
    ...verified,
    token
  };
}
