/**
 * StatusFlow Lite for monday.com — Zero-Server monday code HTTP Entrypoint.
 * Runs exclusively on monday code (Node.js ESM native http, zero external DB).
 * Enforces HS256 JWT verification when MONDAY_SIGNING_SECRET is configured.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeBoardStatusReport } from './core/statusEngine.js';
import { exportReportToCsv } from './core/csvExporter.js';
import { ValidationError, validateBoardId, validateSlaRules } from './core/validator.js';
import {
  checkFeatureAccess,
  parseLifecycleWebhook,
  resolveEntitlement
} from './core/entitlements.js';
import { AuthError, authenticateRequest } from './core/auth.js';
import { mapMondayBoardToStatusFlow } from './core/mondayMapper.js';
import { createStorageAdapter, getAppSecret, InMemoryStorageAdapter } from './adapters/mondayStorage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const MAPPER_FILE = path.resolve(__dirname, './core/mondayMapper.js');
const MAX_BODY_BYTES = 1_048_576; // 1 MB safety limit

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError('Request body must be valid JSON');
  }
}

async function resolveSigningSecret(explicitSecret) {
  if (explicitSecret !== undefined) {
    return explicitSecret || null;
  }
  if (process.env.MONDAY_SIGNING_SECRET) {
    return process.env.MONDAY_SIGNING_SECRET;
  }
  return getAppSecret('MONDAY_SIGNING_SECRET');
}

function resolveItemsFromBody(body) {
  if (Array.isArray(body.items)) {
    return body.items;
  }
  if (body.mondayBoardData && typeof body.mondayBoardData === 'object') {
    const mapped = mapMondayBoardToStatusFlow(body.mondayBoardData, {
      statusColumnId: body.statusColumnId ?? null,
      now: body.now ?? Date.now()
    });
    return mapped.items;
  }
  return [];
}

export function createAppServer({ storage = new InMemoryStorageAdapter(), signingSecret = undefined } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const pathname = url.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      // 1. Public Health check for monday code platform readiness probe
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          status: 'ok',
          app: 'statusflow-lite-monday',
          hosting: 'monday-code-zero-server'
        });
      }

      // 2. Public shared browser-safe GraphQL mapper module
      if (method === 'GET' && pathname === '/lib/mondayMapper.js') {
        const content = await fs.readFile(MAPPER_FILE);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(content);
      }

      // 3. Static monday Board View frontend (never intercepts /api/* or /webhooks/*)
      const isProtectedRoute = pathname.startsWith('/api/') || pathname === '/webhooks/monday-lifecycle';
      if (method === 'GET' && !isProtectedRoute) {
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(pathname);
        } catch {
          return sendJson(res, 400, { error: 'Malformed request path' });
        }
        const requested = decodedPath === '/' ? '/index.html' : decodedPath;
        const resolved = path.resolve(PUBLIC_DIR, `.${requested}`);
        if (resolved !== PUBLIC_DIR && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        try {
          const content = await fs.readFile(resolved);
          const ext = path.extname(resolved);
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff'
          });
          return res.end(content);
        } catch {
          return sendJson(res, 404, { error: 'Not Found' });
        }
      }

      // 4. Authenticate protected /api/* and /webhooks/monday-lifecycle routes
      const activeSecret = await resolveSigningSecret(signingSecret);
      req.auth = authenticateRequest(req, {
        signingSecret: activeSecret,
        allowRawAuthorization: true
      });

      const storageToken = req.auth.shortLivedToken ?? (req.auth.verified ? null : req.auth.token);
      const activeStorage = storageToken
        ? await createStorageAdapter({ accessToken: storageToken, fallbackStorage: storage })
        : storage;

      const accountScope = req.auth.verified && req.auth.accountId ? `${req.auth.accountId}:` : '';

      // Session info endpoint (helps frontend confirm auth state & bound account)
      if (method === 'GET' && pathname === '/api/auth/session') {
        return sendJson(res, 200, {
          mode: req.auth.mode,
          verified: req.auth.verified,
          accountId: req.auth.accountId,
          userId: req.auth.userId,
          isAdmin: req.auth.isAdmin
        });
      }

      // Board SLA config GET/PUT (stored inside monday Storage API)
      const configMatch = pathname.match(/^\/api\/config\/([^/]+)$/);
      if (configMatch) {
        const boardId = validateBoardId(decodeURIComponent(configMatch[1]));
        const key = `statusflow:config:${accountScope}${boardId}`;

        if (method === 'GET') {
          const saved = (await activeStorage.getJson(key)) ?? {
            boardId,
            slaRules: {},
            businessHoursOnly: false
          };
          return sendJson(res, 200, saved);
        }

        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const slaRules = validateSlaRules(body.slaRules);
          const config = {
            boardId,
            slaRules,
            businessHoursOnly: Boolean(body.businessHoursOnly),
            updatedAt: new Date().toISOString()
          };
          await activeStorage.setJson(key, config);
          return sendJson(res, 200, { saved: true, config });
        }
      }

      // Lifecycle webhook for native monday Monetization events
      if (method === 'POST' && pathname === '/webhooks/monday-lifecycle') {
        const body = await readJsonBody(req);
        const parsed = parseLifecycleWebhook(body);
        if (!parsed) {
          return sendJson(res, 400, { error: 'Unsupported or malformed lifecycle webhook payload' });
        }
        if (req.auth.verified && req.auth.accountId && String(parsed.accountId) !== req.auth.accountId) {
          return sendJson(res, 403, { error: 'Forbidden', detail: 'Webhook account_id mismatch with verified JWT' });
        }
        await activeStorage.setJson(`statusflow:sub:${parsed.accountId}`, parsed.subscription);
        return sendJson(res, 200, { received: true, eventType: parsed.eventType, accountId: parsed.accountId });
      }

      // Compute Time-in-Status + SLA metrics
      if (method === 'POST' && pathname === '/api/metrics/compute') {
        const body = await readJsonBody(req);
        const accountId =
          req.auth.verified && req.auth.accountId
            ? req.auth.accountId
            : (body.accountId ? String(body.accountId) : null);
        const cachedSub = accountId ? await activeStorage.getJson(`statusflow:sub:${accountId}`) : null;
        const effectiveSub = req.auth.verified ? cachedSub : (body.subscription ?? cachedSub);
        const entitlement = resolveEntitlement(effectiveSub);

        const items = resolveItemsFromBody(body);
        const slaRuleCount = body.slaRules && typeof body.slaRules === 'object'
          ? Object.keys(body.slaRules).length
          : 0;
        const access = checkFeatureAccess(entitlement, 'compute_report', {
          itemCount: items.length,
          slaRuleCount
        });
        if (!access.allowed) {
          return sendJson(res, 402, { error: access.message, code: access.code, entitlement });
        }

        if (body.businessHoursOnly) {
          const bhAccess = checkFeatureAccess(entitlement, 'business_hours');
          if (!bhAccess.allowed) {
            return sendJson(res, 402, { error: bhAccess.message, code: bhAccess.code, entitlement });
          }
        }

        const report = computeBoardStatusReport({
          items,
          slaRules: body.slaRules ?? {},
          doneStatuses: body.doneStatuses,
          inProgressStatuses: body.inProgressStatuses,
          now: body.now ?? Date.now(),
          businessHoursOnly: Boolean(body.businessHoursOnly)
        });

        return sendJson(res, 200, { entitlement, report, accountId });
      }

      // OWASP-safe CSV Export (Pro / Trial gated)
      if (method === 'POST' && pathname === '/api/export/csv') {
        const body = await readJsonBody(req);
        const accountId =
          req.auth.verified && req.auth.accountId
            ? req.auth.accountId
            : (body.accountId ? String(body.accountId) : null);
        const cachedSub = accountId ? await activeStorage.getJson(`statusflow:sub:${accountId}`) : null;
        const effectiveSub = req.auth.verified ? cachedSub : (body.subscription ?? cachedSub);
        const entitlement = resolveEntitlement(effectiveSub);

        const access = checkFeatureAccess(entitlement, 'csv_export');
        if (!access.allowed) {
          return sendJson(res, 402, { error: access.message, code: access.code, entitlement });
        }

        const items = resolveItemsFromBody(body);
        const report = computeBoardStatusReport({
          items,
          slaRules: body.slaRules ?? {},
          doneStatuses: body.doneStatuses,
          inProgressStatuses: body.inProgressStatuses,
          now: body.now ?? Date.now(),
          businessHoursOnly: Boolean(body.businessHoursOnly)
        });

        const csv = exportReportToCsv(report, { includeBom: body.includeBom !== false });
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="statusflow-report.csv"',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        });
        return res.end(csv);
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Not Found' });
      }

      return sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (err) {
      if (err instanceof AuthError) {
        return sendJson(res, 401, { error: 'Unauthorized', detail: err.message, code: err.code });
      }
      if (err instanceof ValidationError || err.statusCode) {
        return sendJson(res, err.statusCode ?? 400, { error: err.message, field: err.field ?? null });
      }
      return sendJson(res, 500, { error: 'Internal Server Error' });
    }
  });
}

// Only bind port when executed directly (`node src/index.js`)
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const port = Number(process.env.PORT ?? 8080);
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`[StatusFlow Lite] Listening on port ${port} (monday code zero-server mode)`);
  });
}
