/**
 * Native monday.com Marketplace Monetization Entitlement Checker.
 * Supports:
 * - Free tier (up to 50 items per report, 2 SLA rules, wall-clock only, no CSV export)
 * - Pro / Trial tier (unlimited SLA rules, up to 5,000 items, business-hours SLA, OWASP-safe CSV export)
 * - Seat-based & Feature-based monday.com plans
 */

export const PLANS = Object.freeze({
  FREE: {
    id: 'free',
    label: 'Free',
    maxItems: 50,
    maxSlaRules: 2,
    allowBusinessHours: false,
    allowCsvExport: false,
    allowMultiBoard: false
  },
  PRO: {
    id: 'pro',
    label: 'Pro',
    maxItems: 5000,
    maxSlaRules: 50,
    allowBusinessHours: true,
    allowCsvExport: true,
    allowMultiBoard: true
  },
  ENTERPRISE: {
    id: 'enterprise',
    label: 'Enterprise',
    maxItems: 5000,
    maxSlaRules: 200,
    allowBusinessHours: true,
    allowCsvExport: true,
    allowMultiBoard: true
  }
});

/**
 * Resolve effective entitlement object from monday.com subscription payload
 * (from GraphQL `apps_monetization_info` or cached lifecycle webhook state).
 */
export function resolveEntitlement(subscription = null, { nowMs = Date.now() } = {}) {
  if (!subscription || typeof subscription !== 'object') {
    return {
      planId: PLANS.FREE.id,
      isPaid: false,
      isTrial: false,
      seatsCount: 0,
      limits: { ...PLANS.FREE },
      reason: 'no_active_subscription'
    };
  }

  const rawPlanId = String(subscription.plan_id ?? subscription.planId ?? 'free').toLowerCase();
  const isTrial = Boolean(subscription.is_trial ?? subscription.isTrial ?? false);
  const seatsCount = Number(subscription.max_units ?? subscription.seats_count ?? subscription.seatsCount ?? 0) || 0;
  const renewalDateMs = subscription.renewal_date ? Date.parse(subscription.renewal_date) : null;
  const cancelled = Boolean(subscription.cancelled ?? false);

  // If subscription is explicitly cancelled and past renewal date, downgrade cleanly to Free
  if (cancelled && renewalDateMs != null && !Number.isNaN(renewalDateMs) && nowMs > renewalDateMs) {
    return {
      planId: PLANS.FREE.id,
      isPaid: false,
      isTrial: false,
      seatsCount,
      limits: { ...PLANS.FREE },
      reason: 'subscription_expired'
    };
  }

  if (rawPlanId.includes('enterprise')) {
    return {
      planId: PLANS.ENTERPRISE.id,
      isPaid: true,
      isTrial,
      seatsCount,
      limits: { ...PLANS.ENTERPRISE },
      reason: isTrial ? 'active_trial' : 'active_enterprise'
    };
  }

  if (rawPlanId.includes('pro') || rawPlanId.includes('standard') || isTrial) {
    return {
      planId: PLANS.PRO.id,
      isPaid: true,
      isTrial,
      seatsCount,
      limits: { ...PLANS.PRO },
      reason: isTrial ? 'active_trial' : 'active_pro'
    };
  }

  return {
    planId: PLANS.FREE.id,
    isPaid: false,
    isTrial: false,
    seatsCount,
    limits: { ...PLANS.FREE },
    reason: 'free_tier'
  };
}

/**
 * Check whether an action is permitted under the resolved entitlement.
 */
export function checkFeatureAccess(entitlement, feature, context = {}) {
  const limits = entitlement?.limits ?? PLANS.FREE;

  switch (feature) {
    case 'csv_export':
      return limits.allowCsvExport
        ? { allowed: true }
        : { allowed: false, code: 'UPGRADE_REQUIRED', message: 'OWASP-safe CSV export requires the Pro plan (or 14-day free trial).' };

    case 'business_hours':
      return limits.allowBusinessHours
        ? { allowed: true }
        : { allowed: false, code: 'UPGRADE_REQUIRED', message: 'Business-hours SLA calculation requires the Pro plan.' };

    case 'compute_report': {
      const itemCount = Number(context.itemCount ?? 0);
      const slaRuleCount = Number(context.slaRuleCount ?? 0);
      if (itemCount > limits.maxItems) {
        return {
          allowed: false,
          code: 'ITEM_LIMIT_EXCEEDED',
          message: `Free plan supports up to ${limits.maxItems} items per report (requested ${itemCount}). Upgrade to Pro for up to ${PLANS.PRO.maxItems} items.`
        };
      }
      if (slaRuleCount > limits.maxSlaRules) {
        return {
          allowed: false,
          code: 'SLA_RULE_LIMIT_EXCEEDED',
          message: `Free plan supports up to ${limits.maxSlaRules} SLA rules (requested ${slaRuleCount}). Upgrade to Pro for unlimited SLA tracking.`
        };
      }
      return { allowed: true };
    }

    default:
      return { allowed: true };
  }
}

/**
 * Parse a monday.com App Lifecycle Webhook payload into normalized subscription state
 * suitable for persisting in monday Storage API (zero external DB).
 */
export function parseLifecycleWebhook(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const type = String(payload.type ?? '').toLowerCase();
  const data = payload.data ?? {};
  const accountId = String(data.account_id ?? data.accountId ?? '').trim();
  if (!accountId) return null;

  const sub = data.subscription ?? {};
  if (type === 'app_subscription_cancelled' || type === 'uninstall') {
    return {
      accountId,
      eventType: type,
      subscription: {
        plan_id: sub.plan_id ?? 'free',
        is_trial: false,
        max_units: sub.max_units ?? 0,
        renewal_date: sub.renewal_date ?? null,
        cancelled: true,
        updated_at: new Date().toISOString()
      }
    };
  }

  if (type === 'app_subscription_created' || type === 'app_subscription_changed' || type === 'app_subscription_renewed' || type === 'app_trial_subscription_started') {
    return {
      accountId,
      eventType: type,
      subscription: {
        plan_id: sub.plan_id ?? (type === 'app_trial_subscription_started' ? 'pro' : 'free'),
        is_trial: Boolean(sub.is_trial || type === 'app_trial_subscription_started'),
        max_units: sub.max_units ?? 0,
        renewal_date: sub.renewal_date ?? null,
        cancelled: false,
        updated_at: new Date().toISOString()
      }
    };
  }

  return null;
}
