import { describe, expect, it } from 'vitest';
import { partitionBulkImportRows, type ParsedParticipantRow } from '@/lib/bulkImport';

function row(fullName: string, email?: string): ParsedParticipantRow {
  return { fullName, email };
}

describe('partitionBulkImportRows', () => {
  it('skips a row whose email already belongs to a participant in this program', () => {
    const { toInsert, skippedDuplicates } = partitionBulkImportRows(
      [row('Jane Roe', 'jane@acme.com')],
      [{ email: 'jane@acme.com', fullName: 'Jane Roe (existing)' }]
    );
    expect(toInsert).toHaveLength(0);
    expect(skippedDuplicates).toBe(1);
  });

  it('is the actual fix: re-running the same no-email upload no longer re-inserts every row', () => {
    // This reproduces the exact production bug — a bulk upload with no
    // email column, run twice (e.g. a double-click, or the same file
    // re-uploaded not realizing it already succeeded). Before this fix,
    // the filter was `!row.email || !existingEmails.has(row.email)`, which
    // is unconditionally true for every row with no email, so a second run
    // inserted every single row again as a fresh duplicate.
    const firstRunRows = [row('John Smith'), row('Jane Roe'), row('Amit Hasan')];
    const firstRun = partitionBulkImportRows(firstRunRows, []);
    expect(firstRun.toInsert).toHaveLength(3);
    expect(firstRun.skippedDuplicates).toBe(0);

    // Simulate the DB now holding exactly those three rows (no email),
    // then "re-upload the same file" with the identical rows again.
    const existingAfterFirstRun = firstRun.toInsert.map((r) => ({ email: null, fullName: r.fullName }));
    const secondRun = partitionBulkImportRows(firstRunRows, existingAfterFirstRun);
    expect(secondRun.toInsert).toHaveLength(0);
    expect(secondRun.skippedDuplicates).toBe(3);
  });

  it('dedupes no-email rows within the same file (two identical rows in one upload)', () => {
    const { toInsert, skippedDuplicates } = partitionBulkImportRows(
      [row('John Smith'), row('John Smith'), row('  john smith  ')],
      []
    );
    expect(toInsert).toHaveLength(1);
    expect(skippedDuplicates).toBe(2);
  });

  it('treats no-email name matching as case-insensitive and whitespace-trimmed', () => {
    const { toInsert, skippedDuplicates } = partitionBulkImportRows(
      [row('  JOHN smith  ')],
      [{ email: null, fullName: 'John Smith' }]
    );
    expect(toInsert).toHaveLength(0);
    expect(skippedDuplicates).toBe(1);
  });

  it('never confuses an email-having row with a no-email row of the same name', () => {
    const { toInsert, skippedDuplicates } = partitionBulkImportRows(
      [row('John Smith', 'john@acme.com')],
      [{ email: null, fullName: 'John Smith' }]
    );
    expect(toInsert).toHaveLength(1);
    expect(skippedDuplicates).toBe(0);
  });

  it('still imports genuinely new rows alongside skipped duplicates', () => {
    const { toInsert, skippedDuplicates } = partitionBulkImportRows(
      [row('Existing Person'), row('Brand New Person')],
      [{ email: null, fullName: 'Existing Person' }]
    );
    expect(toInsert.map((r) => r.fullName)).toEqual(['Brand New Person']);
    expect(skippedDuplicates).toBe(1);
  });
});
