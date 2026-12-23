import { NextRequest, NextResponse } from "next/server";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { connectDB } from "@/lib/db";
import { getUserFromCookie } from "@/lib/auth";
import { Card } from "@/models/card";
import { ApiError } from "@/lib/ApiError";
import { ApiResponse } from "@/lib/ApiResponse";
import { convertBanglaDigits } from "@/lib/bondNumbers";
import {
  parsePrizeResultLines,
  PrizeResultParseError,
  type PrizeGroup,
  type ParsedPrizeResult,
} from "@/lib/prizeResultParser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PDF_SIZE = 15 * 1024 * 1024;
const LINE_TOLERANCE = 5;

interface RowItem {
  x: number;
  width: number;
  str: string;
}

interface Row {
  y: number;
  items: RowItem[];
}

interface SavedBondCard {
  name?: string;
  prizeBonds?: Array<{ number?: string | number }>;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

async function extractPdfLines(data: Uint8Array): Promise<string[]> {
  const loadingTask = getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;

  try {
    const lines: string[] = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const rows: Row[] = [];

      for (const item of content.items) {
        if (!("str" in item) || item.str === "") continue;

        const x = item.transform[4];
        const y = item.transform[5];
        const width = typeof item.width === "number" ? item.width : 0;

        let row = rows.find((candidate) => Math.abs(candidate.y - y) <= LINE_TOLERANCE);
        if (!row) {
          row = { y, items: [] };
          rows.push(row);
        }
        row.items.push({ x, width, str: item.str });
      }

      rows.sort((a, b) => b.y - a.y);

      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);

        let text = "";
        let previousRight: number | null = null;
        for (const item of row.items) {
          if (
            previousRight !== null &&
            item.x - previousRight > 2 &&
            !/\s$/.test(text) &&
            !/^\s/.test(item.str)
          ) {
            text += " ";
          }
          text += item.str;
          previousRight = item.x + item.width;
        }

        const normalized = text.replace(/\s+/g, " ").trim();
        if (normalized) lines.push(normalized);
      }
    }

    return lines;
  } finally {
    await pdf.destroy();
  }
}

function normalizeSavedBond(value: unknown): string {
  const digits = convertBanglaDigits(String(value ?? "")).replace(/\D/g, "");
  if (!digits) return "";
  return digits.length >= 7 ? digits.slice(-7) : digits.padStart(7, "0");
}

export async function POST(req: NextRequest) {
  try {
    const user = await getUserFromCookie();
    if (!user) throw new ApiError(401, "Unauthorized");

    const formData = await req.formData();
    const file = formData.get("file");

    if (!file || typeof file === "string") {
      throw new ApiError(400, "Please upload a result PDF.");
    }

    if (file.size === 0) {
      throw new ApiError(400, "The uploaded PDF is empty.");
    }

    if (file.size > MAX_PDF_SIZE) {
      throw new ApiError(413, "The PDF is too large. Please upload a file under 15 MB.");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasPdfHeader(bytes)) {
      throw new ApiError(400, "Please upload a valid PDF file.");
    }

    let lines: string[];
    try {
      lines = await extractPdfLines(bytes);
    } catch (error) {
      console.error("POST /api/check-result - PDF text extraction error:", error);
      throw new ApiError(
        422,
        "Could not read the text from this PDF. Please upload the original result PDF.",
      );
    }

    let parsed: ParsedPrizeResult;
    try {
      parsed = parsePrizeResultLines(lines);
    } catch (error) {
      if (error instanceof PrizeResultParseError) {
        throw new ApiError(422, error.message);
      }
      throw error;
    }

    await connectDB();

    const cards = (await Card.find({ userId: user.id })
      .select("name prizeBonds")
      .lean()) as unknown as SavedBondCard[];

    const cardsByNumber = new Map<string, string[]>();

    for (const card of cards) {
      const cardName = card.name?.trim() || "Untitled card";
      for (const bond of card.prizeBonds ?? []) {
        const number = normalizeSavedBond(bond.number);
        if (!number) continue;

        const cardNames = cardsByNumber.get(number);
        if (cardNames) {
          if (!cardNames.includes(cardName)) cardNames.push(cardName);
        } else {
          cardsByNumber.set(number, [cardName]);
        }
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

    return NextResponse.json(
      new ApiResponse(
        200,
        {
          totalWinningNumbers: parsed.winningNumbers.length,
          savedBondCount: cardsByNumber.size,
          matchedCount: results.filter((result) => result.matched).length,
          results,
        },
        "Result checked",
      ),
    );
  } catch (error) {
    console.error("POST /api/check-result - error:", error);
    const statusCode = error instanceof ApiError ? error.statusCode : 500;
    const message =
      error instanceof ApiError ? error.message : "Could not check the result PDF.";

    return NextResponse.json(new ApiResponse(statusCode, null, message), {
      status: statusCode,
    });
  }
}
