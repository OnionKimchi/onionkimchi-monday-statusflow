# StatusFlow Lite for monday.com — Deploy & Native Monetization Guide

**Architecture**: 100% Zero-Server (`monday code` + monday Storage API via `@mondaycom/apps-sdk`).  
**External Infrastructure Cost**: **$0/month** (No AWS, No Heroku, No external database, Zero customer data egress).

---

## 1. Prerequisites & Local Verification

```bash
# Verify Node >= 20
node -v

# Run full offline test suite (no node_modules required!)
node --test test/*.test.js
```

When deploying to `monday code`, install the monday Apps CLI once globally on your release machine:

```bash
npm install -g @mondaycom/apps-cli
mapps init
```

---

## 2. Create App & Deploy to `monday code`

1. Go to **monday.com Developer Center** -> **Create App** -> Name: `StatusFlow Lite — Time in Status & SLA`.
2. Add Features:
   - **Board View**: Name `StatusFlow Analytics`, point to your deployed `monday code` URL (`/`).
   - **App Lifecycle Webhooks**: Set URL to `https://<your-monday-code-url>/webhooks/monday-lifecycle`.
3. Configure Scopes (Least Privilege):
   - `boards:read`
   - `me:read`
4. Push directly to `monday code` hosting (free platform hosting):

```bash
# From multi-market/monday-code-pilot/
mapps code:push -a <YOUR_APP_ID>
```

5. Set environment variables / secrets if needed via CLI:

```bash
mapps code:secret -a <YOUR_APP_ID> -m set -k MONDAY_SIGNING_SECRET -v <YOUR_SECRET>
```

6. Verify deployment health:
   - `GET https://<your-monday-code-url>/health` -> `{"status":"ok","app":"statusflow-lite-monday","hosting":"monday-code-zero-server"}`

---

## 3. Native monday Monetization Plan Setup (20% Platform Fee / 80% Payout)

monday.com requires all commercial marketplace apps to use its **Built-in Monetization** system (handles checkout, invoicing, renewals, VAT/tax, and Payoneer payouts).

### Recommended Plan Structure (Freemium + Seat-Based Pro)
| Tier | Plan ID | Price (Suggested) | Entitlement Limits (`src/core/entitlements.js`) |
| :--- | :--- | :--- | :--- |
| **Free** | `free` | $0 / forever | Up to 50 items per board report, 2 SLA rules, Wall-clock duration |
| **Pro (14-day Trial)** | `pro` | Seat-matched tiers (e.g., $19/mo for 1-10 seats, $49/mo for 11-25 seats, $99/mo for 26-50 seats, $199/mo for 51-100 seats) | Up to 5,000 items, 50 SLA rules, Business-hours SLA mode, OWASP-Safe CSV audit export |
| **Enterprise** | `enterprise` | $299+/mo (100+ seats) | Up to 200 SLA rules, Multi-board rollup readiness |

### Monetization Wiring Checklist
- [ ] In Developer Center -> **Monetization** -> Enable **Built-in Monetization**.
- [ ] Create plans matching `free`, `pro`, `enterprise` IDs (enable **14-day Free Trial** on `pro`).
- [ ] Subscribe to Lifecycle Webhooks: `app_trial_subscription_started`, `app_subscription_created`, `app_subscription_changed`, `app_subscription_renewed`, `app_subscription_cancelled`, `uninstall`.
- [ ] Verify runtime checks via GraphQL `apps_monetization_info { seats_count }` + cached storage state in `src/core/entitlements.js`.

---

## 4. Vendor Onboarding & Payouts (Korea / Global via Payoneer)

1. In Developer Center -> **Marketplace Listing** -> Complete **Vendor Profile** (`OnionKimchi Labs`).
2. Complete **Payoneer + Zip** vendor compliance onboarding (required by monday.com to disburse monthly payouts).
3. Submit W-8BEN / W-8BEN-E tax form inside Payoneer / monday partner portal so US withholding is properly applied per KR-US tax treaty.
4. Payout cadence: Monthly disbursement after invoice reconciliation (monday.com retains ~20% platform revenue share; vendor receives 80% net via Payoneer -> Korean bank account).

---

## 5. Marketplace Listing Copy (SEO-Optimized)

- **App Name**: `StatusFlow Lite: Time in Status, SLA & Safe CSV`
- **Tagline**: `Spot workflow bottlenecks & SLA breaches in seconds — 100% hosted on monday code (Zero External Servers).`
- **Key Bullet Points**:
  - **Instant Time in Status & Bottleneck Radar**: See exact time spent in every status column (Working on it, Review, Stuck) plus Cycle Time & Lead Time.
  - **Smart SLA Alerts (Wall-Clock & Business Hours)**: Set warning and breach thresholds per status to catch stalled deals or tickets early.
  - **OWASP-Safe CSV Audit Export**: Export clean Excel/Sheets reports with automatic CSV Formula Injection (`=`, `+`, `-`, `@`) neutralization.
  - **Zero-Server Enterprise Privacy**: Runs exclusively inside `monday code` & monday Storage API. Your board data never touches third-party servers.
- **Target Keywords**: `time in status`, `SLA tracking`, `cycle time`, `lead time`, `bottleneck analytics`, `CSV export`, `monday code`, `workflow metrics`.
