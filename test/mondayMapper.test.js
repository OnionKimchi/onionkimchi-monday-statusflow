import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  STATUSFLOW_BOARD_QUERY,
  mapMondayBoardToStatusFlow,
  parseMondayTimestamp
} from '../src/core/mondayMapper.js';
import { computeBoardStatusReport } from '../src/core/statusEngine.js';

describe('StatusFlow Lite — monday.com GraphQL v2 mapper', () => {
  it('exposes valid GraphQL query and parses 17-digit ticks, epoch ms/sec, and ISO timestamps', () => {
    assert.ok(STATUSFLOW_BOARD_QUERY.includes('items_page(limit: 100)'));
    assert.ok(STATUSFLOW_BOARD_QUERY.includes('activity_logs(limit: 100)'));

    const isoMs = Date.parse('2026-12-21T09:00:00.000Z');
    const ticks17 = `${isoMs}0000`;
    assert.equal(parseMondayTimestamp(ticks17), isoMs);
    assert.equal(parseMondayTimestamp('2026-12-21T09:00:00Z'), isoMs);
    assert.equal(parseMondayTimestamp(Math.floor(isoMs / 1000)), isoMs);
  });

  it('maps real monday GraphQL items + activity_logs into StatusFlow report and falls back when no logs exist', () => {
    const t0 = Date.parse('2026-12-20T09:00:00Z');
    const t1 = Date.parse('2026-12-21T09:00:00Z');
    const t2 = Date.parse('2026-12-22T09:00:00Z');
    const now = Date.parse('2026-12-24T09:00:00Z');

    const gqlResponse = {
      data: {
        boards: [
          {
            id: '5001',
            name: 'Engineering Sprint',
            columns: [
              { id: 'status', title: 'Status', type: 'status' },
              { id: 'person', title: 'Owner', type: 'people' }
            ],
            items_page: {
              items: [
                {
                  id: '9001',
                  name: 'Implement SSO',
                  created_at: '2026-12-20T09:00:00Z',
                  group: { id: 'g1', title: 'Sprint 42' },
                  column_values: [
                    { id: 'status', type: 'status', text: 'Review', value: '{"index":2}' },
                    { id: 'person', type: 'people', text: 'Mina Kim', value: '{}' }
                  ]
                },
                {
                  id: '9002',
                  name: 'Static Item Without Logs',
                  created_at: '2026-12-23T09:00:00Z',
                  group: { id: 'g1', title: 'Sprint 42' },
                  column_values: [
                    { id: 'status', type: 'status', text: 'Stuck', value: '{"index":3}' }
                  ]
                }
              ]
            },
            activity_logs: [
              // Reverse chronological order (as monday.com returns newest first!)
              {
                id: 'log_2',
                event: 'update_column_value',
                created_at: `${t2}0000`,
                entity: 'pulse',
                data: JSON.stringify({
                  pulse_id: 9001,
                  column_id: 'status',
                  column_type: 'color',
                  previous_value: { label: { text: 'Working on it' } },
                  value: { label: { text: 'Review' } }
                })
              },
              {
                id: 'log_1',
                event: 'update_column_value',
                created_at: `${t1}0000`,
                entity: 'pulse',
                data: JSON.stringify({
                  pulse_id: 9001,
                  column_id: 'status',
                  column_type: 'color',
                  previous_value: { label: { text: 'Backlog' } },
                  value: { label: { text: 'Working on it' } }
                })
              },
              {
                id: 'log_create',
                event: 'create_pulse',
                created_at: `${t0}0000`,
                entity: 'pulse',
                data: JSON.stringify({ pulse_id: 9001 })
              },
              {
                id: 'log_malformed',
                event: 'update_column_value',
                created_at: `${t1}0000`,
                entity: 'pulse',
                data: '{not-valid-json'
              }
            ]
          }
        ]
      }
    };

    const mapped = mapMondayBoardToStatusFlow(gqlResponse, { now });
    assert.equal(mapped.boardId, '5001');
    assert.equal(mapped.boardName, 'Engineering Sprint');
    assert.equal(mapped.selectedStatusColumnId, 'status');
    assert.equal(mapped.items.length, 2);
    assert.equal(mapped.warnings.length, 1);

    const sso = mapped.items.find((i) => i.id === '9001');
    assert.equal(sso.owner, 'Mina Kim');
    assert.equal(sso.initialStatus, 'Backlog');
    assert.equal(sso.transitions.length, 2);
    assert.equal(sso.transitions[0].status, 'Working on it');
    assert.equal(sso.transitions[1].status, 'Review');

    const fallbackItem = mapped.items.find((i) => i.id === '9002');
    assert.equal(fallbackItem.initialStatus, 'Stuck');
    assert.equal(fallbackItem.transitions.length, 0);

    // Verify mapped items flow directly into statusEngine cleanly
    const report = computeBoardStatusReport({
      items: mapped.items,
      slaRules: { Review: { warnHours: 24, breachHours: 36 }, Stuck: { warnHours: 8, breachHours: 12 } },
      now
    });
    assert.equal(report.summary.totalItems, 2);
    assert.equal(report.summary.slaBreachCount, 2);
    const ssoReport = report.items.find((i) => i.id === '9001');
    assert.equal(ssoReport.durationsByStatusHours.Backlog, 24);
    assert.equal(ssoReport.durationsByStatusHours['Working on it'], 24);
    assert.equal(ssoReport.durationsByStatusHours.Review, 48);
  });

  it('handles empty or null GraphQL payloads gracefully without throwing', () => {
    const empty = mapMondayBoardToStatusFlow(null);
    assert.equal(empty.items.length, 0);
    assert.ok(empty.warnings.length > 0);

    const emptyBoard = mapMondayBoardToStatusFlow({ data: { boards: [{ id: '1', name: 'Empty', items_page: { items: [] }, activity_logs: [] }] } });
    assert.equal(emptyBoard.boardId, '1');
    assert.equal(emptyBoard.items.length, 0);
  });
});
