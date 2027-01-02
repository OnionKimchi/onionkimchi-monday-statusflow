/**
 * Live monday.com Board View frontend for StatusFlow Lite.
 * - Uses official monday-sdk-js for live context, settings, theme, sessionToken, and GraphQL v2 queries.
 * - Attaches Authorization: Bearer <sessionToken> to all backend /api/* calls.
 * - Cleanly falls back to Standalone Preview Mode outside monday.com.
 */

import { STATUSFLOW_BOARD_QUERY, mapMondayBoardToStatusFlow } from '/lib/mondayMapper.js';

const SAMPLE_BOARD_DATA = {
  subscription: { plan_id: 'pro', is_trial: true, max_units: 25 },
  slaRules: {
    Review: { warnHours: 16, breachHours: 24 },
    Stuck: { warnHours: 8, breachHours: 12 }
  },
  items: [
    {
      id: '101',
      name: 'Enterprise SSO Onboarding',
      group: 'Q1 Launch',
      owner: 'Mina',
      createdAt: '2026-12-20T09:00:00Z',
      initialStatus: 'Backlog',
      transitions: [
        { status: 'Working on it', at: '2026-12-21T09:00:00Z' },
        { status: 'Review', at: '2026-12-23T09:00:00Z' },
        { status: 'Done', at: '2026-12-25T15:00:00Z' }
      ]
    },
    {
      id: '102',
      name: 'Billing Webhook Migration',
      group: 'Q1 Launch',
      owner: 'Joon',
      createdAt: '2026-12-24T10:00:00Z',
      initialStatus: 'Working on it',
      transitions: [
        { status: 'Stuck', at: '2026-12-26T10:00:00Z' }
      ]
    }
  ],
  now: '2026-12-29T09:00:00Z'
};

const appState = {
  monday: null,
  isLiveMonday: false,
  usingSampleData: true,
  boardId: null,
  boardName: null,
  sessionToken: null,
  settings: {},
  statusColumns: [],
  selectedStatusColumnId: null,
  slaRules: { ...SAMPLE_BOARD_DATA.slaRules },
  items: [...SAMPLE_BOARD_DATA.items],
  now: SAMPLE_BOARD_DATA.now
};

function applyTheme(theme) {
  const normalized = ['light', 'dark', 'black'].includes(theme) ? theme : 'light';
  document.documentElement.setAttribute('data-theme', normalized);
}

function setConnectionStatus(live, label) {
  const pill = document.getElementById('connection-pill');
  const text = document.getElementById('connection-label');
  pill.className = `conn-pill ${live ? 'live' : 'preview'}`;
  text.textContent = label;
}

function showAlert(message) {
  const box = document.getElementById('alert-box');
  if (!message) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = message;
  box.classList.remove('hidden');
}

async function getAuthHeaders(forceRefresh = false) {
  const headers = { 'Content-Type': 'application/json' };
  if (appState.monday && (forceRefresh || !appState.sessionToken)) {
    try {
      const res = await appState.monday.get('sessionToken');
      if (res?.data) {
        appState.sessionToken = res.data;
      }
    } catch {
      // Outside monday runtime
    }
  }
  if (appState.sessionToken) {
    headers.Authorization = `Bearer ${appState.sessionToken}`;
  }
  return headers;
}

async function apiFetch(url, options = {}, retried = false) {
  const headers = await getAuthHeaders(retried);
  const res = await fetch(url, {
    ...options,
    headers: { ...headers, ...(options.headers ?? {}) }
  });
  if (res.status === 401 && appState.monday && !retried) {
    return apiFetch(url, options, true);
  }
  return res;
}

function renderStatusColumnSelector() {
  const select = document.getElementById('status-column-select');
  if (!appState.isLiveMonday || appState.statusColumns.length <= 1) {
    select.classList.add('hidden');
    return;
  }
  select.classList.remove('hidden');
  select.replaceChildren(
    ...appState.statusColumns.map((col) => {
      const opt = document.createElement('option');
      opt.value = col.id;
      opt.textContent = `Status: ${col.title}`;
      opt.selected = col.id === appState.selectedStatusColumnId;
      return opt;
    })
  );
}

function renderReport(data) {
  const { entitlement, report } = data;
  document.getElementById('plan-badge').textContent =
    `Plan: ${entitlement.limits.label}${entitlement.isTrial ? ' (Trial)' : ''}`;

  document.getElementById('kpi-total').textContent = report.summary.totalItems;
  document.getElementById('kpi-breach').textContent = report.summary.slaBreachCount;
  document.getElementById('kpi-warn').textContent = report.summary.slaWarningCount;
  document.getElementById('kpi-bottleneck').textContent =
    report.summary.bottleneckStatus
      ? `${report.summary.bottleneckStatus} (${report.summary.bottleneckAvgHours}h)`
      : 'None';

  const statusBody = document.querySelector('#status-table tbody');
  statusBody.replaceChildren(
    ...report.statusSummary.map((row) => {
      const tr = document.createElement('tr');
      for (const val of [row.status, row.itemCount, row.avgHuman, `${row.totalHours}h`]) {
        const td = document.createElement('td');
        td.textContent = String(val);
        tr.appendChild(td);
      }
      return tr;
    })
  );

  const itemBody = document.querySelector('#item-table tbody');
  itemBody.replaceChildren(
    ...report.items.map((item) => {
      const tr = document.createElement('tr');
      const cells = [
        item.name,
        item.group,
        item.currentStatus,
        item.leadTimeHours,
        item.cycleTimeHours ?? '-',
        item.slaState
      ];
      cells.forEach((val, idx) => {
        const td = document.createElement('td');
        td.textContent = String(val);
        if (idx === 5) {
          td.className = val === 'BREACH' ? 'danger' : val === 'WARNING' ? 'warn' : 'ok';
        }
        tr.appendChild(td);
      });
      return tr;
    })
  );
}

function buildComputePayload() {
  const businessHoursOnly = document.getElementById('business-hours-toggle').checked;
  const payload = {
    items: appState.items,
    slaRules: appState.slaRules,
    now: appState.usingSampleData ? SAMPLE_BOARD_DATA.now : new Date().toISOString(),
    businessHoursOnly
  };
  if (!appState.isLiveMonday) {
    payload.subscription = SAMPLE_BOARD_DATA.subscription;
  }
  return payload;
}

async function computeMetrics() {
  showAlert(null);
  const res = await apiFetch('/api/metrics/compute', {
    method: 'POST',
    body: JSON.stringify(buildComputePayload())
  });
  const payload = await res.json();
  if (!res.ok) {
    showAlert(payload.detail ?? payload.error ?? 'Failed to compute metrics.');
    return;
  }
  renderReport(payload);
}

async function exportCsv() {
  showAlert(null);
  const res = await apiFetch('/api/export/csv', {
    method: 'POST',
    body: JSON.stringify(buildComputePayload())
  });
  if (!res.ok) {
    const err = await res.json();
    showAlert(err.detail ?? err.error ?? 'CSV export failed.');
    return;
  }
  const csvText = await res.text();
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'statusflow-report.csv';
  link.click();
  URL.revokeObjectURL(link.href);
}

async function loadLiveBoardData(boardId) {
  if (!appState.monday || !boardId) return;
  appState.boardId = String(boardId);
  setConnectionStatus(true, `Live monday.com Board #${appState.boardId}`);

  try {
    // Load persisted SLA config if available
    const cfgRes = await apiFetch(`/api/config/${encodeURIComponent(appState.boardId)}`);
    if (cfgRes.ok) {
      const cfg = await cfgRes.json();
      if (cfg.slaRules && Object.keys(cfg.slaRules).length > 0) {
        appState.slaRules = cfg.slaRules;
      }
      if (typeof cfg.businessHoursOnly === 'boolean') {
        document.getElementById('business-hours-toggle').checked = cfg.businessHoursOnly;
      }
    }
  } catch {
    // Keep default SLA rules
  }

  try {
    const gqlRes = await appState.monday.api(STATUSFLOW_BOARD_QUERY, {
      variables: { boardId: [appState.boardId] }
    });
    const mapped = mapMondayBoardToStatusFlow(gqlRes, {
      statusColumnId: appState.selectedStatusColumnId ?? appState.settings?.statusColumnId ?? null
    });

    appState.boardName = mapped.boardName;
    appState.statusColumns = mapped.statusColumns;
    appState.selectedStatusColumnId = mapped.selectedStatusColumnId;
    renderStatusColumnSelector();

    if (mapped.items.length === 0) {
      appState.usingSampleData = false;
      appState.items = [];
      showAlert(`Board #${appState.boardId} (${mapped.boardName}) currently has no items. Add items on the board or click "Load Sample Data" to preview.`);
      await computeMetrics();
      return;
    }

    appState.usingSampleData = false;
    appState.items = mapped.items;
    appState.now = new Date().toISOString();
    await computeMetrics();
  } catch (err) {
    showAlert(`Unable to query monday.com board #${appState.boardId}: ${err.message}`);
  }
}

function loadSampleData() {
  appState.usingSampleData = true;
  appState.items = [...SAMPLE_BOARD_DATA.items];
  appState.slaRules = { ...SAMPLE_BOARD_DATA.slaRules };
  appState.now = SAMPLE_BOARD_DATA.now;
  if (!appState.isLiveMonday) {
    setConnectionStatus(false, 'Standalone Preview Mode');
  } else {
    setConnectionStatus(true, `Live monday.com Board #${appState.boardId} (Sample Preview)`);
  }
  computeMetrics().catch((err) => showAlert(err.message));
}

function getMondayContextWithTimeout(monday, timeoutMs = 900) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    try {
      monday.get('context').then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res?.data ?? null);
        }
      }).catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function init() {
  if (typeof window.mondaySdk === 'function') {
    const monday = window.mondaySdk();
    appState.monday = monday;

    monday.listen('settings', (res) => {
      appState.settings = res?.data ?? {};
      if (appState.isLiveMonday && appState.boardId) {
        loadLiveBoardData(appState.boardId);
      }
    });

    monday.listen('context', (res) => {
      const ctx = res?.data;
      if (!ctx) return;
      if (ctx.theme) applyTheme(ctx.theme);
      const nextBoardId = ctx.boardId ?? (Array.isArray(ctx.boardIds) ? ctx.boardIds[0] : null);
      if (nextBoardId) {
        appState.isLiveMonday = true;
        if (String(nextBoardId) !== appState.boardId) {
          loadLiveBoardData(nextBoardId);
        }
      }
    });

    const initialCtx = await getMondayContextWithTimeout(monday, 900);
    if (initialCtx) {
      if (initialCtx.theme) applyTheme(initialCtx.theme);
      await getAuthHeaders(true);
      const initialBoardId = initialCtx.boardId ?? (Array.isArray(initialCtx.boardIds) ? initialCtx.boardIds[0] : null);
      if (initialBoardId) {
        appState.isLiveMonday = true;
        await loadLiveBoardData(initialBoardId);
        return;
      }
    }
  }

  setConnectionStatus(false, 'Standalone Preview Mode');
  loadSampleData();
}

document.getElementById('status-column-select').addEventListener('change', (e) => {
  appState.selectedStatusColumnId = e.target.value;
  if (appState.isLiveMonday && appState.boardId) {
    loadLiveBoardData(appState.boardId);
  }
});
document.getElementById('btn-load-sample').addEventListener('click', loadSampleData);
document.getElementById('btn-refresh').addEventListener('click', () => {
  if (appState.isLiveMonday && appState.boardId && !appState.usingSampleData) {
    loadLiveBoardData(appState.boardId);
  } else {
    computeMetrics().catch((err) => showAlert(err.message));
  }
});
document.getElementById('btn-export').addEventListener('click', () => exportCsv().catch((err) => showAlert(err.message)));

init().catch((err) => showAlert(err.message));
