import fs from 'fs';
import { parse } from 'csv-parse';
import ExcelJS from 'exceljs';
import { assertHeaders, ImportFileError, normalizeHeader, type RawRow } from '../importFormat';

export interface SourceRow {
  /** Line/row number as the user sees it in the file (header = 1, first data row = 2). */
  rowNumber: number;
  data: RawRow;
}

/**
 * Streams rows one at a time - the file is never loaded fully into memory.
 * CSV via csv-parse (stream), XLSX via exceljs' streaming WorkbookReader (first worksheet only).
 */
export function readRows(filePath: string, type: 'csv' | 'xlsx'): AsyncGenerator<SourceRow> {
  return type === 'csv' ? readCsv(filePath) : readXlsx(filePath);
}

export async function countRows(filePath: string, type: 'csv' | 'xlsx'): Promise<number> {
  let n = 0;
  for await (const _ of readRows(filePath, type)) n++;
  return n;
}

async function* readCsv(filePath: string): AsyncGenerator<SourceRow> {
  const parser = fs.createReadStream(filePath).pipe(
    parse({
      bom: true,
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
      info: true,
      columns: (header: string[]) => {
        const normalized = header.map(normalizeHeader);
        assertHeaders(normalized);
        return normalized;
      },
    }),
  );
  try {
    for await (const rec of parser as AsyncIterable<{ record: RawRow; info: { lines: number } }>) {
      yield { rowNumber: rec.info.lines, data: rec.record };
    }
  } catch (err) {
    if (err instanceof ImportFileError) throw err;
    throw new ImportFileError(`The CSV file could not be read: ${(err as Error).message}`);
  }
}

function cellToString(v: unknown, column: string): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && column === 'date_of_joining' && v > 20000 && v < 80000) {
    // Excel serial date (days since 1899-12-30).
    return new Date(Math.round((v - 25569) * 86_400_000)).toISOString().slice(0, 10);
  }
  if (typeof v === 'object') {
    const o = v as any;
    if (o.text !== undefined) return String(o.text); // hyperlink / rich text cell
    if (o.richText) return o.richText.map((r: any) => r.text).join('');
    if (o.result !== undefined) return String(o.result); // formula
  }
  return String(v).trim();
}

/** Turns a stream of exceljs rows (header first) into SourceRows. */
async function* rowsFromSheet(rows: AsyncIterable<any> | Iterable<any>): AsyncGenerator<SourceRow> {
  let headers: string[] | null = null;
  for await (const row of rows) {
    const values: unknown[] = (row.values as unknown[]).slice(1); // exceljs rows are 1-based
    if (!headers) {
      headers = values.map((v) => normalizeHeader(cellToString(v, '')));
      assertHeaders(headers);
      continue;
    }
    const data: RawRow = {};
    headers.forEach((h, i) => { if (h) data[h] = cellToString(values[i], h); });
    if (Object.values(data).every((v) => v === '')) continue;
    yield { rowNumber: row.number, data };
  }
  if (!headers) throw new ImportFileError('The worksheet is empty');
}

/**
 * Streaming read (WorkbookReader). Files saved by Excel / LibreOffice / Google Sheets store
 * xl/workbook.xml before the worksheets and stream fine. Some generators (including exceljs itself)
 * write the worksheets first, which the streaming reader cannot handle; for those - and only if
 * nothing has been emitted yet - we fall back to a regular in-memory read. Uploads are capped at
 * IMPORT_MAX_FILE_MB, which bounds that fallback's memory.
 */
async function* readXlsx(filePath: string): AsyncGenerator<SourceRow> {
  let emitted = 0;
  try {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
      sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'cache', worksheets: 'emit',
    });
    for await (const worksheet of reader) {
      for await (const row of rowsFromSheet(worksheet as any)) {
        emitted++;
        yield row;
      }
      return; // first worksheet only
    }
    throw new ImportFileError('The workbook has no worksheets');
  } catch (err) {
    if (err instanceof ImportFileError) throw err;
    if (emitted > 0) throw new ImportFileError(`The Excel file could not be read: ${(err as Error).message}`);
  }

  // Fallback: non-streaming read.
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.readFile(filePath);
  } catch (err) {
    throw new ImportFileError(`The Excel file could not be read: ${(err as Error).message}`);
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new ImportFileError('The workbook has no worksheets');
  const rows: any[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => rows.push(row));
  yield* rowsFromSheet(rows);
}
