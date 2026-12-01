import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { bulkParticipantRowSchema } from './validation';

export interface ParsedParticipantRow {
  fullName: string;
  designation?: string;
  organization?: string;
  email?: string;
  phone?: string;
}

export interface RowError {
  row: number; // 1-indexed, matching spreadsheet row (header = row 1)
  message: string;
}

export interface BulkImportReport {
  totalRows: number;
  validRows: ParsedParticipantRow[];
  errors: RowError[];
}

/** Parses a bulk-upload file (CSV or XLSX) into raw header/value row objects. */
export async function parseRowsFromFile(file: File): Promise<Record<string, string>[]> {
  const name = file.name.toLowerCase();
  const buffer = Buffer.from(await file.arrayBuffer());

  if (name.endsWith('.csv')) {
    // Excel and Google Sheets both commonly save "CSV UTF-8" with a leading
    // byte-order-mark (EF BB BF), which decodes to a literal U+FEFF
    // character. Left in place, it silently attaches itself to the first
    // header cell ("﻿Full Name" instead of "Full Name"), so the
    // required-column check below never finds "Full Name" and every row
    // in the file fails validation — not just the first one.
    const text = buffer.toString('utf-8').replace(/^﻿/, '');
    const result = Papa.parse<Record<string, string>>(text, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (header) => header.trim(),
    });
    return result.data;
  }

  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return [];
    const sheet = workbook.Sheets[firstSheetName];
    if (!sheet) return [];
    return XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { defval: '' });
  }

  throw new Error('Unsupported file type. Upload a .csv or .xlsx file.');
}

/** Validates raw rows against the required bulk template columns. */
export function validateRows(rows: Record<string, string>[]): BulkImportReport {
  const errors: RowError[] = [];
  const validRows: ParsedParticipantRow[] = [];
  const seenEmailsInBatch = new Set<string>();

  rows.forEach((row, index) => {
    const rowNumber = index + 2; // account for header row
    const parsed = bulkParticipantRowSchema.safeParse(row);
    if (!parsed.success) {
      errors.push({ row: rowNumber, message: parsed.error.issues.map((i) => i.message).join('; ') });
      return;
    }

    const email = parsed.data.Email.trim().toLowerCase();
    if (email && seenEmailsInBatch.has(email)) {
      errors.push({ row: rowNumber, message: `Duplicate email within upload: ${email}` });
      return;
    }
    if (email) seenEmailsInBatch.add(email);

    validRows.push({
      fullName: parsed.data['Full Name'],
      designation: parsed.data.Designation || undefined,
      organization: parsed.data.Organization || undefined,
      email: email || undefined,
      phone: parsed.data.Phone || undefined,
    });
  });

  return { totalRows: rows.length, validRows, errors };
}

/**
 * Splits validated rows into ones to insert vs. ones to skip as duplicates
 * of a participant the program already has, or of another row in this same
 * file. Participants with an email are deduped by that email (case
 * insensitive) — the database's own unique constraint on (programId, email)
 * backs this up. Participants with NO email can't be deduped that way: a
 * unique constraint never treats two NULLs as equal, so re-running the same
 * bulk upload (e.g. a double-click on "Confirm import", or re-uploading the
 * same file not realizing it already succeeded) used to insert every
 * no-email row again as a brand-new duplicate, every single time. Those are
 * instead deduped by exact (trimmed, case-insensitive) full name within the
 * program — an imperfect signal, but it's the only one available, and it's
 * far better than the previous "never dedupe at all" behavior.
 */
export function partitionBulkImportRows(
  rows: ParsedParticipantRow[],
  existingParticipants: { email: string | null; fullName: string }[]
): { toInsert: ParsedParticipantRow[]; skippedDuplicates: number } {
  const existingEmails = new Set(
    existingParticipants.filter((p) => p.email).map((p) => p.email!.toLowerCase())
  );
  const existingNoEmailNames = new Set(
    existingParticipants.filter((p) => !p.email).map((p) => p.fullName.trim().toLowerCase())
  );
  const seenNoEmailNamesInBatch = new Set<string>();

  const toInsert: ParsedParticipantRow[] = [];
  let skippedDuplicates = 0;

  for (const row of rows) {
    if (row.email) {
      if (existingEmails.has(row.email)) {
        skippedDuplicates += 1;
        continue;
      }
      toInsert.push(row);
      continue;
    }

    const nameKey = row.fullName.trim().toLowerCase();
    if (existingNoEmailNames.has(nameKey) || seenNoEmailNamesInBatch.has(nameKey)) {
      skippedDuplicates += 1;
      continue;
    }
    seenNoEmailNamesInBatch.add(nameKey);
    toInsert.push(row);
  }

  return { toInsert, skippedDuplicates };
}
