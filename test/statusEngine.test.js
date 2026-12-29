import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeBoardStatusReport,
  computeDurationMs,
  formatDurationHuman
} from '../src/core/statusEngine.js';
import { ValidationError, validateBoardId, validateSlaRules } from '../src/core/validator.js';

describe('statusEngine & validator', () => {
  it('computes wall-clock time-in-status, lead time, cycle time, and SLA breach', () => {
    const report = computeBoardStatusReport({
      now: '2026-12-25T12:00:00Z',
      slaRules: {
        Review: { warnHours: 10, breachHours: 20 },
        Stuck: 6
      },
      items: [
        {
          id: 'item-1',
          name: 'Auth Refactor',
          group: 'Sprint 4',
          owner: 'Alice',
          createdAt: '2026-12-22T12:00:00Z',
          initialStatus: 'Backlog',
          transitions: [
            { status: 'Working on it', at: '2026-12-23T12:00:00Z' },
            { status: 'Review', at: '2026-12-24T12:00:00Z' },
            { status: 'Done', at: '2026-12-25T12:00:00Z' }
          ]
        },
        {
          id: 'item-2',
          name: 'Payment Retry',
          group: 'Sprint 4',
          owner: 'Bob',
          createdAt: '2026-12-25T06:00:00Z',
          initialStatus: 'Stuck',
          transitions: []
        }
      ]
    });

    assert.equal(report.summary.totalItems, 2);
    assert.equal(report.summary.completedItems, 1);
    assert.equal(report.summary.slaBreachCount, 2);
    assert.equal(report.summary.bottleneckStatus, 'Backlog');

    const item1 = report.items[0];
    assert.equal(item1.durationsByStatusHours.Backlog, 24);
    assert.equal(item1.durationsByStatusHours['Working on it'], 24);
    assert.equal(item1.durationsByStatusHours.Review, 24);
    assert.equal(item1.leadTimeHours, 72);
    assert.equal(item1.cycleTimeHours, 48);
    assert.equal(item1.slaState, 'BREACH');
    assert.equal(item1.slaViolations[0].overByHours, 4);

    const item2 = report.items[1];
    assert.equal(item2.durationsByStatusHours.Stuck, 6);
    assert.equal(item2.slaState, 'BREACH');
  });

  it('computes business-hours duration excluding weekends and off-hours', () => {
    // Friday 2026-12-25 16:00 UTC -> Monday 2026-12-28 11:00 UTC
    // Business hours (09-18 UTC): Fri 16-18 (2h) + Sat (0h) + Sun (0h) + Mon 09-11 (2h) = 4h
    const start = Date.parse('2026-12-25T16:00:00Z');
    const end = Date.parse('2026-12-28T11:00:00Z');
    const ms = computeDurationMs(start, end, { businessHoursOnly: true });
    assert.equal(ms, 4 * 3_600_000);
  });

  it('flags SLA WARNING when elapsed is between warnHours and breachHours', () => {
    const report = computeBoardStatusReport({
      now: '2026-12-29T10:00:00Z',
      slaRules: { Review: { warnHours: 8, breachHours: 16 } },
      items: [
        {
          id: 'w-1',
          name: 'Docs PR',
          createdAt: '2026-12-29T00:00:00Z',
          initialStatus: 'Review',
          transitions: []
        }
      ]
    });

    assert.equal(report.items[0].slaState, 'WARNING');
    assert.equal(report.summary.slaWarningCount, 1);
    assert.equal(report.items[0].slaViolations[0].remainingHours, 6);
  });

  it('rejects prototype pollution keys and malformed boardIds', () => {
    assert.throws(() => validateBoardId('../etc/passwd'), ValidationError);
    assert.throws(() => validateSlaRules(JSON.parse('{"__proto__": 10}')), ValidationError);
    assert.throws(() => validateSlaRules({ Review: -5 }), ValidationError);
  });

  it('formats human-readable durations accurately', () => {
    assert.equal(formatDurationHuman(0), '0m');
    assert.equal(formatDurationHuman(90 * 60_000), '1h 30m');
    assert.equal(formatDurationHuman(26 * 3_600_000), '1d 2h');
  });
});
