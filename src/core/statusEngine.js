/**
 * Pure domain engine for Time in Status, Cycle/Lead Time & SLA Breach Radar.
 * Supports wall-clock and business-hours (Mon-Fri 09:00-18:00 UTC) modes.
 * Zero external dependencies.
 */

import { parseIsoTimestamp, validateItemsPayload, validateSlaRules } from './validator.js';

const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;

/**
 * Compute elapsed milliseconds between startMs and endMs.
 * When businessHoursOnly is true, counts only Monday-Friday 09:00-18:00 UTC.
 */
export function computeDurationMs(startMs, endMs, { businessHoursOnly = false, workStartHour = 9, workEndHour = 18 } = {}) {
  if (endMs <= startMs) return 0;
  if (!businessHoursOnly) {
    return endMs - startMs;
  }

  let totalMs = 0;
  const startDate = new Date(startMs);
  // Start iterating at UTC midnight of startMs's day
  let cursorDayMs = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate());
  const DAY_MS = 86_400_000;

  while (cursorDayMs < endMs) {
    const dayOfWeek = new Date(cursorDayMs).getUTCDay(); // 0=Sun, 6=Sat
    if (dayOfWeek >= 1 && dayOfWeek <= 5) {
      const windowStart = cursorDayMs + workStartHour * MS_PER_HOUR;
      const windowEnd = cursorDayMs + workEndHour * MS_PER_HOUR;
      const overlapStart = Math.max(startMs, windowStart);
      const overlapEnd = Math.min(endMs, windowEnd);
      if (overlapEnd > overlapStart) {
        totalMs += overlapEnd - overlapStart;
      }
    }
    cursorDayMs += DAY_MS;
  }

  return totalMs;
}

export function roundHours(ms) {
  return Number((ms / MS_PER_HOUR).toFixed(2));
}

export function formatDurationHuman(ms) {
  if (ms <= 0) return '0m';
  const totalMinutes = Math.round(ms / MS_PER_MINUTE);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes}m`);
  return parts.join(' ');
}

/**
 * Compute Time in Status + SLA report for a list of monday.com board items.
 */
export function computeBoardStatusReport({
  items,
  slaRules = {},
  doneStatuses = ['Done', 'Completed', 'Closed'],
  inProgressStatuses = ['Working on it', 'In Progress', 'Review'],
  now = Date.now(),
  businessHoursOnly = false
}) {
  const validatedItems = validateItemsPayload(items);
  const validatedSla = validateSlaRules(slaRules);
  const nowMs = parseIsoTimestamp(now, 'now');
  const doneSet = new Set(doneStatuses.map((s) => String(s).toLowerCase()));
  const activeSet = new Set(inProgressStatuses.map((s) => String(s).toLowerCase()));

  const statusTotalsMs = Object.create(null);
  const statusItemCounts = Object.create(null);
  const itemReports = [];

  let breachCount = 0;
  let warningCount = 0;
  let okCount = 0;

  for (const item of validatedItems) {
    // Sort transitions chronologically
    const sorted = [...item.transitions]
      .filter((t) => t.at <= nowMs)
      .sort((a, b) => a.at - b.at);

    // Build contiguous timeline segments
    const timeline = [];
    if (sorted.length === 0 || sorted[0].at > item.createdAt) {
      timeline.push({ status: item.initialStatus, at: item.createdAt });
    }
    for (const t of sorted) {
      const clampedAt = Math.max(t.at, item.createdAt);
      const prev = timeline[timeline.length - 1];
      if (!prev || prev.status !== t.status) {
        timeline.push({ status: t.status, at: clampedAt });
      }
    }

    const durationsByStatusMs = Object.create(null);
    let firstActiveAt = null;
    let completedAt = null;

    for (let i = 0; i < timeline.length; i++) {
      const seg = timeline[i];
      const nextAt = i + 1 < timeline.length ? timeline[i + 1].at : nowMs;
      const statusLower = seg.status.toLowerCase();

      if (firstActiveAt === null && activeSet.has(statusLower)) {
        firstActiveAt = seg.at;
      }
      if (doneSet.has(statusLower)) {
        completedAt = seg.at;
        // Stop accumulating active wait time once item reaches terminal Done state
        if (i === timeline.length - 1) {
          durationsByStatusMs[seg.status] = durationsByStatusMs[seg.status] ?? 0;
          break;
        }
      }

      const elapsed = computeDurationMs(seg.at, nextAt, { businessHoursOnly });
      durationsByStatusMs[seg.status] = (durationsByStatusMs[seg.status] ?? 0) + elapsed;
    }

    const currentStatus = timeline[timeline.length - 1]?.status ?? item.initialStatus;
    const isCompleted = doneSet.has(currentStatus.toLowerCase());

    // Aggregate board-wide status totals
    for (const [status, ms] of Object.entries(durationsByStatusMs)) {
      statusTotalsMs[status] = (statusTotalsMs[status] ?? 0) + ms;
      statusItemCounts[status] = (statusItemCounts[status] ?? 0) + 1;
    }

    // Evaluate SLA across all configured statuses
    const slaViolations = [];
    let slaState = 'OK';
    for (const [status, rule] of Object.entries(validatedSla)) {
      const spentHours = roundHours(durationsByStatusMs[status] ?? 0);
      if (spentHours >= rule.breachHours) {
        slaState = 'BREACH';
        slaViolations.push({
          status,
          state: 'BREACH',
          spentHours,
          thresholdHours: rule.breachHours,
          overByHours: Number((spentHours - rule.breachHours).toFixed(2))
        });
      } else if (spentHours >= rule.warnHours) {
        if (slaState !== 'BREACH') slaState = 'WARNING';
        slaViolations.push({
          status,
          state: 'WARNING',
          spentHours,
          thresholdHours: rule.warnHours,
          remainingHours: Number((rule.breachHours - spentHours).toFixed(2))
        });
      }
    }

    if (slaState === 'BREACH') breachCount++;
    else if (slaState === 'WARNING') warningCount++;
    else okCount++;

    const endForMetrics = completedAt ?? nowMs;
    const leadTimeMs = computeDurationMs(item.createdAt, endForMetrics, { businessHoursOnly });
    const cycleTimeMs = firstActiveAt != null
      ? computeDurationMs(firstActiveAt, endForMetrics, { businessHoursOnly })
      : null;

    const durationsByStatusHours = {};
    for (const [status, ms] of Object.entries(durationsByStatusMs)) {
      durationsByStatusHours[status] = roundHours(ms);
    }

    itemReports.push({
      id: item.id,
      name: item.name,
      group: item.group,
      owner: item.owner,
      currentStatus,
      isCompleted,
      transitionCount: Math.max(0, timeline.length - 1),
      leadTimeHours: roundHours(leadTimeMs),
      cycleTimeHours: cycleTimeMs != null ? roundHours(cycleTimeMs) : null,
      durationsByStatusHours,
      slaState,
      slaViolations
    });
  }

  // Build bottleneck summary sorted by average hours descending
  const statusSummary = Object.keys(statusTotalsMs)
    .map((status) => {
      const totalMs = statusTotalsMs[status];
      const count = statusItemCounts[status] || 1;
      const avgMs = totalMs / count;
      return {
        status,
        itemCount: count,
        totalHours: roundHours(totalMs),
        avgHours: roundHours(avgMs),
        avgHuman: formatDurationHuman(avgMs)
      };
    })
    .sort((a, b) => b.avgHours - a.avgHours);

  const bottleneckStatus = statusSummary.find((s) => !doneSet.has(s.status.toLowerCase())) ?? null;

  return {
    generatedAt: new Date(nowMs).toISOString(),
    businessHoursOnly,
    summary: {
      totalItems: itemReports.length,
      completedItems: itemReports.filter((i) => i.isCompleted).length,
      slaOkCount: okCount,
      slaWarningCount: warningCount,
      slaBreachCount: breachCount,
      bottleneckStatus: bottleneckStatus ? bottleneckStatus.status : null,
      bottleneckAvgHours: bottleneckStatus ? bottleneckStatus.avgHours : 0
    },
    statusSummary,
    items: itemReports
  };
}
