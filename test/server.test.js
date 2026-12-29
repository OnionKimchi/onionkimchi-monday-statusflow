import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { createAppServer } from '../src/index.js';
import { InMemoryStorageAdapter } from '../src/adapters/mondayStorage.js';

describe('monday code HTTP server endpoints (zero-server offline integration)', () => {
  let server;
  let baseUrl;
  let storage;

  before(async () => {
    storage = new InMemoryStorageAdapter();
    server = createAppServer({ storage });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('serves /health and static Board View HTML', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.hosting, 'monday-code-zero-server');

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('StatusFlow Lite'));
  });

  it('persists and retrieves board SLA config via Storage Adapter', async () => {
    const putRes = await fetch(`${baseUrl}/api/config/board_9001`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slaRules: { Review: { warnHours: 8, breachHours: 16 } },
        businessHoursOnly: true
      })
    });
    assert.equal(putRes.status, 200);

    const getRes = await fetch(`${baseUrl}/api/config/board_9001`);
    assert.equal(getRes.status, 200);
    const cfg = await getRes.json();
    assert.equal(cfg.boardId, 'board_9001');
    assert.equal(cfg.slaRules.Review.breachHours, 16);
    assert.equal(cfg.businessHoursOnly, true);
  });

  it('gates CSV export on Free tier (402) and unlocks after lifecycle webhook upgrades account to Pro', async () => {
    const payload = {
      accountId: 'acct-777',
      now: '2026-12-29T12:00:00Z',
      items: [
        {
          id: '1',
          name: '=EVIL()',
          createdAt: '2026-12-29T00:00:00Z',
          initialStatus: 'Working on it',
          transitions: []
        }
      ]
    };

    // 1. Free tier blocked with 402
    const blockedRes = await fetch(`${baseUrl}/api/export/csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    assert.equal(blockedRes.status, 402);

    // 2. Receive native monday lifecycle webhook -> Pro plan stored in monday Storage
    const hookRes = await fetch(`${baseUrl}/webhooks/monday-lifecycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'app_subscription_created',
        data: {
          account_id: 'acct-777',
          subscription: { plan_id: 'pro', is_trial: false, max_units: 10 }
        }
      })
    });
    assert.equal(hookRes.status, 200);

    // 3. CSV export now succeeds with OWASP neutralization
    const csvRes = await fetch(`${baseUrl}/api/export/csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.ok(csv.includes(`'=EVIL()`));
  });
});
