import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  checkFeatureAccess,
  parseLifecycleWebhook,
  resolveEntitlement
} from '../src/core/entitlements.js';

describe('monday.com native monetization entitlements', () => {
  it('defaults to Free tier when no subscription exists', () => {
    const ent = resolveEntitlement(null);
    assert.equal(ent.planId, 'free');
    assert.equal(ent.isPaid, false);
    assert.equal(checkFeatureAccess(ent, 'csv_export').allowed, false);
    assert.equal(checkFeatureAccess(ent, 'business_hours').allowed, false);
    assert.equal(checkFeatureAccess(ent, 'compute_report', { itemCount: 51, slaRuleCount: 1 }).allowed, false);
    assert.equal(checkFeatureAccess(ent, 'compute_report', { itemCount: 20, slaRuleCount: 2 }).allowed, true);
  });

  it('unlocks Pro features during 14-day trial and active Pro plan', () => {
    const trialEnt = resolveEntitlement({ plan_id: 'free', is_trial: true, max_units: 10 });
    assert.equal(trialEnt.planId, 'pro');
    assert.equal(trialEnt.isPaid, true);
    assert.equal(trialEnt.isTrial, true);
    assert.equal(checkFeatureAccess(trialEnt, 'csv_export').allowed, true);
    assert.equal(checkFeatureAccess(trialEnt, 'business_hours').allowed, true);

    const proEnt = resolveEntitlement({ plan_id: 'pro_50_seats', max_units: 50 });
    assert.equal(proEnt.planId, 'pro');
    assert.equal(proEnt.seatsCount, 50);
    assert.equal(checkFeatureAccess(proEnt, 'compute_report', { itemCount: 1000, slaRuleCount: 10 }).allowed, true);
  });

  it('downgrades cleanly when cancelled subscription passes renewal_date', () => {
    const expired = resolveEntitlement(
      {
        plan_id: 'pro',
        cancelled: true,
        renewal_date: '2026-12-01T00:00:00Z'
      },
      { nowMs: Date.parse('2026-12-29T00:00:00Z') }
    );
    assert.equal(expired.planId, 'free');
    assert.equal(expired.reason, 'subscription_expired');
  });

  it('normalizes lifecycle webhooks for subscription creation and cancellation', () => {
    const created = parseLifecycleWebhook({
      type: 'app_subscription_created',
      data: {
        account_id: 98765,
        subscription: { plan_id: 'pro', is_trial: false, max_units: 25, renewal_date: '2027-01-29T00:00:00Z' }
      }
    });
    assert.equal(created.accountId, '98765');
    assert.equal(created.subscription.cancelled, false);
    assert.equal(created.subscription.plan_id, 'pro');

    const cancelled = parseLifecycleWebhook({
      type: 'app_subscription_cancelled',
      data: { account_id: 98765, subscription: { plan_id: 'pro', renewal_date: '2027-01-29T00:00:00Z' } }
    });
    assert.equal(cancelled.subscription.cancelled, true);
  });
});
