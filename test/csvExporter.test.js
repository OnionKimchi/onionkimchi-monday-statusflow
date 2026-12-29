import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { exportReportToCsv, sanitizeCsvCell } from '../src/core/csvExporter.js';
import { computeBoardStatusReport } from '../src/core/statusEngine.js';

describe('OWASP-safe CSV exporter', () => {
  it('neutralizes formula injection payloads (=, +, -, @, tab)', () => {
    assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"` );
    assert.equal(sanitizeCsvCell('+SUM(A1:A2)'), `'+SUM(A1:A2)`);
    assert.equal(sanitizeCsvCell('-2+3+cmd'), `'-2+3+cmd`);
    assert.equal(sanitizeCsvCell('@HYPERLINK("http://evil")'), `"'@HYPERLINK(""http://evil"")"` );
    assert.equal(sanitizeCsvCell('\t=1+1'), `'\t=1+1`);
  });

  it('preserves plain numeric values and properly quotes RFC-4180 delimiters', () => {
    assert.equal(sanitizeCsvCell(-12.5), '-12.5');
    assert.equal(sanitizeCsvCell(42), '42');
    assert.equal(sanitizeCsvCell('Alpha, "Beta"'), '"Alpha, ""Beta"""');
    assert.equal(sanitizeCsvCell(null), '');
  });

  it('exports full report with UTF-8 BOM and sanitized item fields', () => {
    const report = computeBoardStatusReport({
      now: '2026-12-29T12:00:00Z',
      items: [
        {
          id: '404',
          name: '=IMPORTXML("http://malicious.example", "//a")',
          group: 'Security, Ops',
          owner: '@attacker',
          createdAt: '2026-12-29T00:00:00Z',
          initialStatus: 'Review',
          transitions: []
        }
      ]
    });

    const csv = exportReportToCsv(report, { includeBom: true });
    assert.ok(csv.startsWith('\uFEFFItem ID,Item Name,Group,Owner'));
    assert.ok(csv.includes(`"'=IMPORTXML(""http://malicious.example"", ""//a"")"`));
    assert.ok(csv.includes(`"Security, Ops"`));
    assert.ok(csv.includes(`'@attacker`));
  });
});
