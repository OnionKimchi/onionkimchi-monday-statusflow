/**
 * Pure monday.com GraphQL v2 mapper for StatusFlow Lite.
 * Browser + Node ESM compatible (zero Node built-ins, zero external dependencies).
 *
 * Transforms `boards { items_page { items } activity_logs }` into StatusFlow's
 * normalized items + chronological status transition timelines.
 */

export const STATUSFLOW_BOARD_QUERY = `
query StatusFlowBoardData($boardId: [ID!]) {
  boards(ids: $boardId) {
    id
    name
    columns {
      id
      title
      type
    }
    items_page(limit: 100) {
      items {
        id
        name
        created_at
        group {
          id
          title
        }
        column_values {
          id
          type
          text
          value
        }
      }
    }
    activity_logs(limit: 100) {
      id
      event
      data
      created_at
      entity
    }
  }
}
`.trim();

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeJsonParse(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function sanitizeLabel(label, fallback = 'Unassigned') {
  if (typeof label !== 'string') return fallback;
  const trimmed = label.trim().slice(0, 128);
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) return fallback;
  return trimmed;
}

/**
 * Parse monday.com timestamps from GraphQL v2:
 * - ISO-8601 strings ("2026-12-21T09:00:00Z")
 * - 17-digit monday activity_log 100ns ticks ("17354628000000000" -> ms = ticks / 10000)
 * - 13-digit epoch milliseconds
 * - 10-digit epoch seconds
 */
export function parseMondayTimestamp(raw, fallbackMs = Date.now()) {
  if (raw == null || raw === '') return fallbackMs;

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    if (raw >= 1e15) return Math.floor(raw / 10_000);
    if (raw >= 1e12) return Math.floor(raw);
    if (raw >= 1e9) return Math.floor(raw * 1000);
    return fallbackMs;
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return fallbackMs;

    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return fallbackMs;
      if (trimmed.length >= 16) return Math.floor(num / 10_000);
      if (trimmed.length >= 12) return Math.floor(num);
      if (trimmed.length >= 9) return Math.floor(num * 1000);
      return fallbackMs;
    }

    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }

  return fallbackMs;
}

function extractStatusLabelFromLogValue(val) {
  if (val == null) return null;
  if (typeof val === 'string') {
    const s = val.trim();
    return s || null;
  }
  if (typeof val !== 'object') return null;

  if (val.label && typeof val.label === 'object' && typeof val.label.text === 'string') {
    const s = val.label.text.trim();
    return s || null;
  }
  if (typeof val.label === 'string' && val.label.trim()) {
    return val.label.trim();
  }
  if (typeof val.text === 'string' && val.text.trim()) {
    return val.text.trim();
  }
  return null;
}

function isStatusColumnType(type) {
  const t = String(type ?? '').toLowerCase();
  return t === 'status' || t === 'color';
}

function isPeopleColumnType(type) {
  const t = String(type ?? '').toLowerCase();
  return t === 'people' || t === 'multiple-person' || t === 'person';
}

/**
 * Transform a monday.com GraphQL v2 boards response into StatusFlow Lite items.
 */
export function mapMondayBoardToStatusFlow(graphqlResponse, { statusColumnId = null, now = Date.now() } = {}) {
  const warnings = [];
  const nowMs = parseMondayTimestamp(now, Date.now());
  const root = graphqlResponse?.data ?? graphqlResponse;
  const boards = Array.isArray(root?.boards) ? root.boards : [];
  const board = boards[0] ?? null;

  if (!board) {
    return {
      boardId: '',
      boardName: 'Unknown Board',
      statusColumns: [],
      selectedStatusColumnId: null,
      items: [],
      warnings: ['No board found in monday.com GraphQL response.']
    };
  }

  const rawItems = Array.isArray(board.items_page?.items)
    ? board.items_page.items
    : (Array.isArray(board.items) ? board.items : []);

  // Discover status columns from board.columns or fallback to first item's column_values
  const statusColumnsMap = new Map();
  if (Array.isArray(board.columns)) {
    for (const col of board.columns) {
      if (col && col.id && isStatusColumnType(col.type)) {
        statusColumnsMap.set(String(col.id), {
          id: String(col.id),
          title: String(col.title ?? col.id)
        });
      }
    }
  }
  for (const item of rawItems) {
    const colVals = Array.isArray(item?.column_values) ? item.column_values : [];
    for (const cv of colVals) {
      if (cv && cv.id && isStatusColumnType(cv.type) && !statusColumnsMap.has(String(cv.id))) {
        statusColumnsMap.set(String(cv.id), {
          id: String(cv.id),
          title: String(cv.title ?? cv.id)
        });
      }
    }
  }

  const statusColumns = Array.from(statusColumnsMap.values());
  const selectedStatusColumnId =
    statusColumnId && statusColumnsMap.has(String(statusColumnId))
      ? String(statusColumnId)
      : (statusColumns[0]?.id ?? statusColumnId ?? null);

  // Parse activity_logs into per-item chronological transitions & creation timestamps
  const transitionsByItem = new Map();
  const createdAtByItem = new Map();
  const rawLogs = Array.isArray(board.activity_logs) ? board.activity_logs : [];

  for (const log of rawLogs) {
    if (!log || typeof log !== 'object') continue;
    const data = safeJsonParse(log.data);
    if (!data || typeof data !== 'object') {
      if (log.data) {
        warnings.push(`Skipped malformed activity_log data for log ${String(log.id ?? 'unknown')}`);
      }
      continue;
    }

    const rawItemId = data.pulse_id ?? data.item_id ?? data.pulseId ?? data.itemId;
    if (rawItemId == null || String(rawItemId).trim() === '') continue;
    const itemId = String(rawItemId).trim();
    const logMs = parseMondayTimestamp(log.created_at, nowMs);

    if (log.event === 'create_pulse') {
      const existing = createdAtByItem.get(itemId);
      if (existing == null || logMs < existing) {
        createdAtByItem.set(itemId, logMs);
      }
      continue;
    }

    if (log.event !== 'update_column_value') continue;

    const colId = data.column_id != null ? String(data.column_id) : null;
    const matchesStatusCol = selectedStatusColumnId
      ? colId === selectedStatusColumnId
      : (isStatusColumnType(data.column_type) || (colId && statusColumnsMap.has(colId)));

    if (!matchesStatusCol) continue;

    const newStatus = extractStatusLabelFromLogValue(data.value);
    const prevStatus = extractStatusLabelFromLogValue(data.previous_value);
    if (!newStatus) continue;

    if (!transitionsByItem.has(itemId)) {
      transitionsByItem.set(itemId, []);
    }
    transitionsByItem.get(itemId).push({
      status: sanitizeLabel(newStatus),
      previousStatus: prevStatus ? sanitizeLabel(prevStatus, '') : null,
      atMs: logMs
    });
  }

  const mappedItems = [];
  for (const item of rawItems) {
    if (!item || item.id == null) continue;
    const itemId = String(item.id).trim();
    if (!itemId || FORBIDDEN_KEYS.has(itemId)) continue;

    const colVals = Array.isArray(item.column_values) ? item.column_values : [];
    const statusCol = selectedStatusColumnId
      ? colVals.find((cv) => cv && String(cv.id) === selectedStatusColumnId)
      : colVals.find((cv) => cv && isStatusColumnType(cv.type));
    const peopleCol = colVals.find((cv) => cv && isPeopleColumnType(cv.type));

    const parsedStatusVal = safeJsonParse(statusCol?.value);
    const currentStatusFromCol = sanitizeLabel(
      (typeof statusCol?.text === 'string' && statusCol.text.trim()) ||
        extractStatusLabelFromLogValue(parsedStatusVal) ||
        'Unassigned'
    );

    const rawTransitions = (transitionsByItem.get(itemId) ?? []).sort((a, b) => a.atMs - b.atMs);

    // Resolve item createdAt: explicit item.created_at > create_pulse log > earliest transition - 1h > now - 1h
    const fallbackCreatedMs =
      rawTransitions.length > 0
        ? Math.min(rawTransitions[0].atMs - 3_600_000, nowMs)
        : Math.max(0, nowMs - 3_600_000);

    let createdMs = item.created_at
      ? parseMondayTimestamp(item.created_at, fallbackCreatedMs)
      : (createdAtByItem.get(itemId) ?? fallbackCreatedMs);

    if (rawTransitions.length > 0 && rawTransitions[0].atMs < createdMs) {
      createdMs = rawTransitions[0].atMs;
    }

    let initialStatus;
    if (rawTransitions.length > 0) {
      initialStatus = rawTransitions[0].previousStatus || currentStatusFromCol || rawTransitions[0].status;
    } else {
      initialStatus = currentStatusFromCol;
    }

    const transitions = rawTransitions.map((t) => ({
      status: t.status,
      at: new Date(t.atMs).toISOString()
    }));

    // If logs exist but the board's current status differs from the last logged transition,
    // reflect current status at nowMs if currentStatusFromCol is meaningful.
    if (
      transitions.length > 0 &&
      currentStatusFromCol !== 'Unassigned' &&
      transitions[transitions.length - 1].status !== currentStatusFromCol
    ) {
      transitions.push({
        status: currentStatusFromCol,
        at: new Date(Math.max(nowMs, rawTransitions[rawTransitions.length - 1].atMs)).toISOString()
      });
    }

    mappedItems.push({
      id: itemId,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 255) : `Item ${itemId}`,
      group: typeof item.group?.title === 'string' && item.group.title.trim() ? item.group.title.trim().slice(0, 128) : 'Default Group',
      owner: typeof peopleCol?.text === 'string' ? peopleCol.text.trim().slice(0, 128) : '',
      createdAt: new Date(createdMs).toISOString(),
      initialStatus: sanitizeLabel(initialStatus),
      transitions
    });
  }

  return {
    boardId: board.id != null ? String(board.id) : '',
    boardName: typeof board.name === 'string' && board.name.trim() ? board.name.trim() : 'Untitled Board',
    statusColumns,
    selectedStatusColumnId,
    items: mappedItems,
    warnings
  };
}
