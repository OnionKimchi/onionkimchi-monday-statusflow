/**
 * Minimal static monday.com Board View frontend for StatusFlow Lite.
 * Connects to the monday code backend on the same origin (zero external servers).
 */

const SAMPLE_BOARD_DATA = {
  subscription: { plan_id: 'pro', is_trial: true, max_units: 25 },
  slaRules: {
    'Review': { warnHours: 16, breachHours: 24 },
    'Stuck': { warnHours: 8, breachHours: 12 }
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

async function computeMetrics() {
  showAlert(null);
  const businessHoursOnly = document.getElementById('business-hours-toggle').checked;
  const res = await fetch('/api/metrics/compute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...SAMPLE_BOARD_DATA, businessHoursOnly })
  });
  const payload = await res.json();
  if (!res.ok) {
    showAlert(payload.error ?? 'Failed to compute metrics.');
    return;
  }
  renderReport(payload);
}

async function exportCsv() {
  showAlert(null);
  const businessHoursOnly = document.getElementById('business-hours-toggle').checked;
  const res = await fetch('/api/export/csv', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...SAMPLE_BOARD_DATA, businessHoursOnly })
  });
  if (!res.ok) {
    const err = await res.json();
    showAlert(err.error ?? 'CSV export failed.');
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

document.getElementById('btn-refresh').addEventListener('click', computeMetrics);
document.getElementById('btn-export').addEventListener('click', exportCsv);
computeMetrics();
