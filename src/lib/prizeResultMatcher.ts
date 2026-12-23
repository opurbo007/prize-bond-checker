import { convertBanglaDigits } from "@/lib/bondNumbers";
import type { ParsedPrizeResult, PrizeGroup } from "@/lib/prizeResultParser";

export interface SavedBondForMatch {
  number: unknown;
  cardName: string;
}

export interface BondMatchResult {
  number: string;
  matched: boolean;
  prizeRank: number | null;
  rankLabel: string | null;
  amount: number | null;
  cards: string[];
}

export interface PrizeMatchSummary {
  results: BondMatchResult[];
  savedBondCount: number;
  matchedCount: number;
}

export function normalizeSavedBond(value: unknown): string {
  const digits = convertBanglaDigits(String(value ?? "")).replace(/\D/g, "");
  if (!digits) return "";
  return digits.length >= 7 ? digits.slice(-7) : digits.padStart(7, "0");
}

export function matchSavedBondsToPrizeResult(
  parsed: ParsedPrizeResult,
  savedBonds: SavedBondForMatch[],
): PrizeMatchSummary {
  const cardsByNumber = new Map<string, string[]>();

  for (const bond of savedBonds) {
    const number = normalizeSavedBond(bond.number);
    if (!number) continue;

    const cardNames = cardsByNumber.get(number);
    if (cardNames) {
      if (!cardNames.includes(bond.cardName)) cardNames.push(bond.cardName);
    } else {
      cardsByNumber.set(number, [bond.cardName]);
    }
  }

  const winningGroupByNumber = new Map<string, PrizeGroup>();
  for (const group of parsed.groups) {
    for (const number of group.numbers) {
      winningGroupByNumber.set(number, group);
    }
  }

  const results = Array.from(cardsByNumber.entries()).map(([number, cardNames]) => {
    const group = winningGroupByNumber.get(number);
    return {
      number,
      matched: Boolean(group),
      prizeRank: group?.rank ?? null,
      rankLabel: group?.rankLabel ?? null,
      amount: group?.amount ?? null,
      cards: cardNames,
    };
  });

  results.sort((a, b) => {
    if (a.matched !== b.matched) return a.matched ? -1 : 1;
    if (a.matched && b.matched) {
      const rankDiff = (a.prizeRank ?? 99) - (b.prizeRank ?? 99);
      if (rankDiff !== 0) return rankDiff;
    }
    return a.number.localeCompare(b.number);
  });

  return {
    results,
    savedBondCount: cardsByNumber.size,
    matchedCount: results.filter((result) => result.matched).length,
  };
}
