export const MAX_RANGE_SIZE = 10000;
export const MAX_TOTAL_UNIQUE = 20000;

const BANGLA_TO_ENGLISH: Record<string, string> = {
  "০": "0",
  "১": "1",
  "২": "2",
  "৩": "3",
  "৪": "4",
  "৫": "5",
  "৬": "6",
  "৭": "7",
  "৮": "8",
  "৯": "9",
};

export function convertBanglaDigits(value: string): string {
  return value.replace(/[০-৯]/g, (digit) => BANGLA_TO_ENGLISH[digit]);
}

export function normalizeSerialInput(value: string): string {
  return convertBanglaDigits(value).replace(/\D/g, "").slice(0, 7);
}

export interface RangeRow {
  id: string;
  from: string;
  to: string;
}

export interface RowAnalysis {
  id: string;
  error: string | null;
  count: number;
  overlapCount: number;
}

export interface RangeAnalysis {
  rows: RowAnalysis[];
  uniqueCount: number;
  existingCount: number;
  newCount: number;
  uniqueNumbers: string[];
  error: string | null;
}

function isEmptyRow(row: RangeRow): boolean {
  return row.from.trim() === "" && row.to.trim() === "";
}

export function analyzeRanges(
  rows: RangeRow[],
  existingNumbers: string[] = [],
): RangeAnalysis {
  const existing = new Set(existingNumbers.map((n) => convertBanglaDigits(n).trim()));
  const unique = new Set<string>();
  const analyzedRows: RowAnalysis[] = [];
  let totalRequested = 0;

  for (const row of rows) {
    if (isEmptyRow(row)) {
      analyzedRows.push({
        id: row.id,
        error: null,
        count: 0,
        overlapCount: 0,
      });
      continue;
    }

    const from = convertBanglaDigits(row.from).trim();
    const to = convertBanglaDigits(row.to).trim();

    if (from.length === 0 || to.length === 0) {
      analyzedRows.push({
        id: row.id,
        error: "Enter both From and To",
        count: 0,
        overlapCount: 0,
      });
      continue;
    }

    if (!/^\d{7}$/.test(from) || !/^\d{7}$/.test(to)) {
      analyzedRows.push({
        id: row.id,
        error: "Use exactly 7 digits",
        count: 0,
        overlapCount: 0,
      });
      continue;
    }

    const fromNum = Number(from);
    const toNum = Number(to);

    if (toNum < fromNum) {
      analyzedRows.push({
        id: row.id,
        error: "To must be greater than or equal to From",
        count: 0,
        overlapCount: 0,
      });
      continue;
    }

    const count = toNum - fromNum + 1;
    if (count > MAX_RANGE_SIZE) {
      analyzedRows.push({
        id: row.id,
        error: `Range too large (max ${MAX_RANGE_SIZE.toLocaleString()} per row)`,
        count,
        overlapCount: 0,
      });
      continue;
    }

    totalRequested += count;
    if (totalRequested > MAX_TOTAL_UNIQUE) {
      analyzedRows.push({
        id: row.id,
        error: `Too many numbers (max ${MAX_TOTAL_UNIQUE.toLocaleString()} total)`,
        count,
        overlapCount: 0,
      });
      continue;
    }

    let overlapCount = 0;
    for (let n = fromNum; n <= toNum; n++) {
      const value = String(n).padStart(7, "0");
      if (unique.has(value)) overlapCount++;
      else unique.add(value);
    }

    analyzedRows.push({
      id: row.id,
      error: null,
      count,
      overlapCount,
    });
  }

  const uniqueNumbers = Array.from(unique);
  let existingCount = 0;
  for (const num of uniqueNumbers) {
    if (existing.has(num)) existingCount++;
  }

  return {
    rows: analyzedRows,
    uniqueCount: uniqueNumbers.length,
    existingCount,
    newCount: uniqueNumbers.length - existingCount,
    uniqueNumbers,
    error: null,
  };
}

export function isRangeSavable(analysis: RangeAnalysis): boolean {
  const hasError = analysis.rows.some((r) => r.error !== null);
  return !hasError && analysis.newCount > 0 && analysis.error === null;
}
