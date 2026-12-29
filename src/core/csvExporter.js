/**
 * OWASP-safe CSV Exporter (neutralizes CSV/Excel Formula Injection).
 * References: OWASP CSV Injection guidelines.
 * Zero external dependencies.
 */

// Characters that Excel, LibreOffice Calc, and Google Sheets interpret as formula starters
const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;

/**
 * Neutralize a single cell value against formula injection and apply RFC-4180 quoting.
 */
export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }

  let str = String(value);

  // Neutralize formula injection by prefixing a single quote
  // Exception: plain signed numbers like -12.5 or +3 are safe numeric scalars
  const isPlainNumber = /^[+-]?\d+(\.\d+)?$/.test(str.trim());
  if (!isPlainNumber && FORMULA_TRIGGER_RE.test(str)) {
    str = `'${str}`;
  }

  // RFC-4180 escaping: quote if contains comma, double-quote, CR, or LF
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Export a computed StatusFlow Lite report to an OWASP-safe CSV string.
 */
export function exportReportToCsv(report, { includeBom = true } = {}) {
  const statusColumns = Array.from(
    new Set(
      (report.items ?? []).flatMap((item) => Object.keys(item.durationsByStatusHours ?? {}))
    )
  ).sort();

  const headers = [
    'Item ID',
    'Item Name',
    'Group',
    'Owner',
    'Current Status',
    'Completed',
    'SLA State',
    'Lead Time (h)',
    'Cycle Time (h)',
    'Transitions',
    ...statusColumns.map((s) => `Status: ${s} (h)`)
  ];

  const lines = [headers.map(sanitizeCsvCell).join(',')];

  for (const item of report.items ?? []) {
    const row = [
      item.id,
      item.name,
      item.group,
      item.owner,
      item.currentStatus,
      item.isCompleted ? 'Yes' : 'No',
      item.slaState,
      item.leadTimeHours,
      item.cycleTimeHours ?? '',
      item.transitionCount,
      ...statusColumns.map((s) => item.durationsByStatusHours?.[s] ?? 0)
    ];
    lines.push(row.map(sanitizeCsvCell).join(','));
  }

  const csvBody = lines.join('\r\n') + '\r\n';
  return includeBom ? `\uFEFF${csvBody}` : csvBody;
}
