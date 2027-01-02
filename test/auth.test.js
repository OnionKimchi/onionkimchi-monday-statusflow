import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import {
  AuthError,
  authenticateRequest,
  base64UrlEncode,
  signMondayJwt,
  verifyMondayJwt
} from '../src/core/auth.js';
import { createAppServer } from '../src/index.js';
import { InMemoryStorageAdapter } from '../src/adapters/mondayStorage.js';

const TEST_SECRET = 'super-secret-monday-signing-key-2026';

describe('StatusFlow Lite — HS256 JWT auth unit tests', () => {
  it('verifies a valid HS256 sessionToken and extracts dat claims', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const token = signMondayJwt(
      {
        iat: nowSec - 10,
        exp: nowSec + 300,
        dat: {
          account_id: 987654,
          user_id: 12345,
          shortLivedToken: 'slt_live_abc',
          is_admin: true,
          app_id: 55501
        }
      },
      TEST_SECRET
    );

    const claims = verifyMondayJwt(token, TEST_SECRET, { nowSec });
    assert.equal(claims.verified, true);
    assert.equal(claims.mode, 'verified');
    assert.equal(claims.accountId, '987654');
    assert.equal(claims.userId, '12345');
    assert.equal(claims.shortLivedToken, 'slt_live_abc');
    assert.equal(claims.isAdmin, true);
    assert.equal(claims.appId, '55501');
  });

  it('rejects tampered signature, expired JWT, alg:none, and missing tokens', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const valid = signMondayJwt({ exp: nowSec + 60, dat: { account_id: 1 } }, TEST_SECRET);
    const parts = valid.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;

    assert.throws(() => verifyMondayJwt(tampered, TEST_SECRET, { nowSec }), (err) => {
      assert.ok(err instanceof AuthError);
      assert.equal(err.code, 'INVALID_SIGNATURE');
      return true;
    });

    const expired = signMondayJwt({ exp: nowSec - 5, dat: { account_id: 1 } }, TEST_SECRET);
    assert.throws(() => verifyMondayJwt(expired, TEST_SECRET, { nowSec }), (err) => {
      assert.ok(err instanceof AuthError);
      assert.equal(err.code, 'TOKEN_EXPIRED');
      return true;
    });

    const algNone = `${base64UrlEncode(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64UrlEncode(JSON.stringify({ dat: { account_id: 1 } }))}.sig`;
    assert.throws(() => verifyMondayJwt(algNone, TEST_SECRET, { nowSec }), (err) => {
      assert.ok(err instanceof AuthError);
      assert.equal(err.code, 'INVALID_ALGORITHM');
      return true;
    });

    assert.throws(
      () => authenticateRequest({ headers: {} }, { signingSecret: TEST_SECRET }),
      (err) => err instanceof AuthError && err.code === 'MISSING_TOKEN'
    );
  });

  it('supports x-monday-session-token and graceful dev-unverified mode without secret', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const token = signMondayJwt({ exp: nowSec + 60, dat: { account_id: 42 } }, TEST_SECRET);
    const viaCustomHeader = authenticateRequest(
      { headers: { 'x-monday-session-token': token } },
      { signingSecret: TEST_SECRET, nowSec }
    );
    assert.equal(viaCustomHeader.accountId, '42');

    const devCtx = authenticateRequest({ headers: {} }, { signingSecret: null });
    assert.equal(devCtx.mode, 'dev-unverified');
    assert.equal(devCtx.verified, false);
  });
});

describe('StatusFlow Lite — HTTP strict 401 enforcement & accountId binding', () => {
  let server;
  let baseUrl;
  let storage;

  before(async () => {
    storage = new InMemoryStorageAdapter();
    server = createAppServer({ storage, signingSecret: TEST_SECRET });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('keeps /health, static assets, and /lib/mondayMapper.js public while failing closed (401) on /api/* and webhooks', async () => {
    for (const publicPath of ['/health', '/', '/styles.css', '/app.js', '/lib/mondayMapper.js']) {
      const res = await fetch(`${baseUrl}${publicPath}`);
      assert.equal(res.status, 200, `Expected 200 for public route ${publicPath}`);
    }

    // Missing JWT on /api/* -> 401
    const noAuthConfig = await fetch(`${baseUrl}/api/config/board_1`);
    assert.equal(noAuthConfig.status, 401);
    const noAuthBody = await noAuthConfig.json();
    assert.equal(noAuthBody.error, 'Unauthorized');

    // Tampered JWT on /api/metrics/compute -> 401
    const badCompute = await fetch(`${baseUrl}/api/metrics/compute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJkYXQiOnt9fQ.bad_sig'
      },
      body: JSON.stringify({ items: [] })
    });
    assert.equal(badCompute.status, 401);

    // Missing JWT on webhook -> 401
    const noAuthHook = await fetch(`${baseUrl}/webhooks/monday-lifecycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'install', data: { account_id: '100' } })
    });
    assert.equal(noAuthHook.status, 401);
  });

  it('binds accountId from verified JWT so callers cannot spoof another account entitlements or config', async () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const proAcctToken = signMondayJwt({ exp, dat: { account_id: 'acct_pro_1', user_id: 'u1' } }, TEST_SECRET);
    const freeAcctToken = signMondayJwt({ exp, dat: { account_id: 'acct_free_2', user_id: 'u2' } }, TEST_SECRET);
    const webhookJwt = signMondayJwt({ exp, appId: 101 }, TEST_SECRET);

    // Upgrade acct_pro_1 via authenticated lifecycle webhook (raw Authorization header)
    const hookRes = await fetch(`${baseUrl}/webhooks/monday-lifecycle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: webhookJwt
      },
      body: JSON.stringify({
        type: 'app_subscription_created',
        data: {
          account_id: 'acct_pro_1',
          subscription: { plan_id: 'pro', is_trial: false, max_units: 25 }
        }
      })
    });
    assert.equal(hookRes.status, 200);

    const samplePayload = {
      accountId: 'acct_pro_1', // Spoofed by acct_free_2!
      subscription: { plan_id: 'enterprise' }, // Spoofed subscription!
      now: '2026-12-29T12:00:00Z',
      items: [
        {
          id: '1',
          name: 'Task A',
          createdAt: '2026-12-29T00:00:00Z',
          initialStatus: 'Working on it',
          transitions: []
        }
      ]
    };

    // acct_free_2 tries to spoof acct_pro_1 + enterprise subscription -> still Free -> 402 on CSV export
    const spoofedCsv = await fetch(`${baseUrl}/api/export/csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${freeAcctToken}`
      },
      body: JSON.stringify(samplePayload)
    });
    assert.equal(spoofedCsv.status, 402);

    // Real acct_pro_1 JWT succeeds on CSV export
    const legitCsv = await fetch(`${baseUrl}/api/export/csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${proAcctToken}`
      },
      body: JSON.stringify({ now: samplePayload.now, items: samplePayload.items })
    });
    assert.equal(legitCsv.status, 200);

    // Board config isolation between accounts
    await fetch(`${baseUrl}/api/config/board_shared_id`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${proAcctToken}` },
      body: JSON.stringify({ slaRules: { Review: { warnHours: 4, breachHours: 8 } } })
    });
    const otherAcctCfg = await (
      await fetch(`${baseUrl}/api/config/board_shared_id`, {
        headers: { Authorization: `Bearer ${freeAcctToken}` }
      })
    ).json();
    assert.deepEqual(otherAcctCfg.slaRules, {});
  });
});
