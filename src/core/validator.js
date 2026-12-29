/**
 * Input validation & sanitization for StatusFlow Lite (monday.com).
 * Zero external dependencies; guards against malformed timestamps,
 * prototype pollution keys, and oversized payloads.
 */

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ITEMS_PER_REQUEST = 5000;
const MAX_TRANSITIONS_PER_ITEM = 500;

export class ValidationError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
    this.statusCode = 400;
  }
}

export function assertSafeKey(key, fieldName = 'key') {
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new ValidationError(`${fieldName} must be a non-empty string`, fieldName);
  }
  const trimmed = key.trim();
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw new ValidationError(`${fieldName} contains a forbidden property name`, fieldName);
  }
  if (trimmed.length > 128) {
    throw new ValidationError(`${fieldName} exceeds maximum length of 128 characters`, fieldName);
  }
  return trimmed;
}

export function parseIsoTimestamp(value, fieldName = 'timestamp') {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) {
      throw new ValidationError(`${fieldName} is not a valid Date`, fieldName);
    }
    return ms;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) {
      throw new ValidationError(`${fieldName} is not a valid ISO-8601 timestamp`, fieldName);
    }
    return ms;
  }
  throw new ValidationError(`${fieldName} must be an ISO-8601 string or epoch ms`, fieldName);
}

export function validateBoardId(boardId) {
  const str = String(boardId ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(str)) {
    throw new ValidationError('boardId must be 1-64 alphanumeric, dash, or underscore characters', 'boardId');
  }
  return str;
}

export function validateSlaRules(rules) {
  if (rules == null) {
    return {};
  }
  if (typeof rules !== 'object' || Array.isArray(rules)) {
    throw new ValidationError('slaRules must be an object mapping status name to threshold hours', 'slaRules');
  }

  const clean = Object.create(null);
  for (const [status, rule] of Object.entries(rules)) {
    const safeStatus = assertSafeKey(status, 'slaRules.status');
    let warnHours;
    let breachHours;

    if (typeof rule === 'number') {
      breachHours = rule;
      warnHours = Number((rule * 0.8).toFixed(2));
    } else if (rule && typeof rule === 'object' && !Array.isArray(rule)) {
      breachHours = Number(rule.breachHours);
      warnHours = rule.warnHours != null ? Number(rule.warnHours) : Number((breachHours * 0.8).toFixed(2));
    } else {
      throw new ValidationError(`SLA rule for "${safeStatus}" must be a positive number or { warnHours, breachHours }`, 'slaRules');
    }

    if (!Number.isFinite(breachHours) || breachHours <= 0) {
      throw new ValidationError(`breachHours for "${safeStatus}" must be > 0`, 'slaRules');
    }
    if (!Number.isFinite(warnHours) || warnHours < 0 || warnHours > breachHours) {
      throw new ValidationError(`warnHours for "${safeStatus}" must be between 0 and breachHours`, 'slaRules');
    }

    clean[safeStatus] = { warnHours, breachHours };
  }
  return clean;
}

export function validateItemsPayload(items) {
  if (!Array.isArray(items)) {
    throw new ValidationError('items must be an array', 'items');
  }
  if (items.length > MAX_ITEMS_PER_REQUEST) {
    throw new ValidationError(`items cannot exceed ${MAX_ITEMS_PER_REQUEST} entries per request`, 'items');
  }

  return items.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationError(`items[${idx}] must be an object`, `items[${idx}]`);
    }
    const id = assertSafeKey(String(item.id ?? ''), `items[${idx}].id`);
    const name = typeof item.name === 'string' && item.name.trim().length > 0
      ? item.name.trim().slice(0, 255)
      : `Item ${id}`;
    const createdAt = parseIsoTimestamp(item.createdAt, `items[${idx}].createdAt`);

    if (!Array.isArray(item.transitions)) {
      throw new ValidationError(`items[${idx}].transitions must be an array`, `items[${idx}].transitions`);
    }
    if (item.transitions.length > MAX_TRANSITIONS_PER_ITEM) {
      throw new ValidationError(`items[${idx}].transitions exceeds limit of ${MAX_TRANSITIONS_PER_ITEM}`, `items[${idx}].transitions`);
    }

    const transitions = item.transitions.map((t, tIdx) => {
      if (!t || typeof t !== 'object') {
        throw new ValidationError(`items[${idx}].transitions[${tIdx}] must be an object`);
      }
      return {
        status: assertSafeKey(String(t.status ?? ''), `items[${idx}].transitions[${tIdx}].status`),
        at: parseIsoTimestamp(t.at, `items[${idx}].transitions[${tIdx}].at`)
      };
    });

    const initialStatus = item.initialStatus != null
      ? assertSafeKey(String(item.initialStatus), `items[${idx}].initialStatus`)
      : (transitions[0]?.status ?? 'Unassigned');

    return {
      id,
      name,
      group: typeof item.group === 'string' ? item.group.trim().slice(0, 128) : 'Default Group',
      owner: typeof item.owner === 'string' ? item.owner.trim().slice(0, 128) : '',
      createdAt,
      initialStatus,
      transitions
    };
  });
}
