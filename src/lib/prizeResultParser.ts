export const EXPECTED_PRIZE_COUNTS = [1, 1, 2, 2, 40] as const;
export const TOTAL_WINNING_NUMBERS = 46;

const RANK_LABELS = ["1st Prize", "2nd Prize", "3rd Prize", "4th Prize", "5th Prize"];
const AMOUNT_PATTERN = /(?<!\d)\d{1,3}(?:,\d{2})*,\d{3}(?:\.\d+)?/;
const ENGLISH_RANK_PATTERN = /\b(1st|2nd|3rd|4th|5th)\b/i;
const ENGLISH_RANK_MAP: Record<string, number> = {
  "1st": 1,
  "2nd": 2,
  "3rd": 3,
  "4th": 4,
  "5th": 5,
};

export interface PrizeGroup {
  rank: number;
  rankLabel: string;
  amount: number;
  numbers: string[];
}

export interface ParsedPrizeResult {
  groups: PrizeGroup[];
  winningNumbers: string[];
}

export class PrizeResultParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrizeResultParseError";
  }
}

interface ParsedHeading {
  rank: number;
  amount: number;
  amountEnd: number;
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[০-৯]/g, (digit) => String("০১২৩৪৫৬৭৮৯".indexOf(digit)))
    .replace(/\u00a0/g, " ");
}

function extractSevenDigitNumbers(text: string): string[] {
  return (text.match(/\d+/g) ?? []).filter((token) => token.length === 7);
}

function parseHeading(line: string): ParsedHeading | null {
  let rank: number | null = null;

  const firstMarker = line.match(/^\s*([1-5])(?![0-9])/);
  if (firstMarker) {
    rank = Number(firstMarker[1]);
  } else {
    const englishRank = line.match(ENGLISH_RANK_PATTERN);
    if (englishRank) {
      rank = ENGLISH_RANK_MAP[englishRank[1].toLowerCase()] ?? null;
    }
  }

  if (rank === null) return null;

  const amountMatch = AMOUNT_PATTERN.exec(line);
  if (!amountMatch) return null;

  return {
    rank,
    amount: Number(amountMatch[0].replace(/,/g, "")),
    amountEnd: amountMatch.index + amountMatch[0].length,
  };
}

export function parsePrizeResultLines(rawLines: string[]): ParsedPrizeResult {
  const lines = rawLines
    .map((line) => normalizeDigits(line).replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);

  const allHeadings = lines
    .map((line, index) => ({ index, heading: parseHeading(line) }))
    .filter(
      (entry): entry is { index: number; heading: ParsedHeading } =>
        entry.heading !== null,
    );

  const firstPrizeIndex = allHeadings.findIndex(
    (entry) => entry.heading.rank === 1,
  );
  if (firstPrizeIndex === -1) {
    throw new PrizeResultParseError(
      "Could not find the prize result tables in this PDF. Please upload the original result PDF.",
    );
  }

  const headings = allHeadings.slice(firstPrizeIndex);

  if (headings.length !== EXPECTED_PRIZE_COUNTS.length) {
    throw new PrizeResultParseError(
      "The PDF does not contain the expected five prize groups.",
    );
  }

  const groups: PrizeGroup[] = headings.map(({ index, heading }, groupIndex) => {
    const expectedCount = EXPECTED_PRIZE_COUNTS[groupIndex];
    const rankLabel = RANK_LABELS[heading.rank - 1] ?? `${heading.rank}th Prize`;

    if (heading.rank !== groupIndex + 1 || heading.amount <= 0) {
      throw new PrizeResultParseError(
        "The PDF prize table layout is not valid. Please upload the original result PDF.",
      );
    }

    const numbers = extractSevenDigitNumbers(
      lines[index].slice(heading.amountEnd),
    );
    const nextHeadingIndex = headings[groupIndex + 1]?.index ?? lines.length;

    for (
      let lineIndex = index + 1;
      lineIndex < nextHeadingIndex && numbers.length < expectedCount;
      lineIndex++
    ) {
      numbers.push(...extractSevenDigitNumbers(lines[lineIndex]));
    }

    if (numbers.length !== expectedCount) {
      throw new PrizeResultParseError(
        `Could not read the expected number of winning numbers for the ${rankLabel}.`,
      );
    }

    return {
      rank: heading.rank,
      rankLabel,
      amount: heading.amount,
      numbers,
    };
  });

  const winningNumbers = groups.flatMap((group) => group.numbers);
  const uniqueNumbers = new Set(winningNumbers);

  if (
    winningNumbers.length !== TOTAL_WINNING_NUMBERS ||
    uniqueNumbers.size !== TOTAL_WINNING_NUMBERS
  ) {
    throw new PrizeResultParseError(
      "The PDF does not contain 46 unique winning numbers.",
    );
  }

  return { groups, winningNumbers };
}
