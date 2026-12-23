"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, Upload, XCircle } from "lucide-react";

interface CheckResultItem {
  number: string;
  matched: boolean;
  prizeRank: number | null;
  rankLabel: string | null;
  amount: number | null;
  cards: string[];
}

interface PrizeGroup {
  rank: number;
  rankLabel: string;
  amount: number;
  numbers: string[];
}

interface CheckResultData {
  totalWinningNumbers: number;
  savedBondCount: number;
  matchedCount: number;
  results: CheckResultItem[];
  prizeGroups: PrizeGroup[];
}

interface CheckResultResponse {
  success?: boolean;
  message?: string;
  data?: CheckResultData;
}

export default function CheckResultPage() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResultData | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";

    if (!file) return;

    setFileName(file.name);
    setError(null);
    setResult(null);

    if (
      file.type &&
      file.type !== "application/pdf" &&
      !file.name.toLowerCase().endsWith(".pdf")
    ) {
      setError("Please upload a PDF file.");
      return;
    }

    setIsLoading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/check-result", {
        method: "POST",
        body: formData,
      });

      let payload: CheckResultResponse | null = null;
      try {
        payload = (await response.json()) as CheckResultResponse;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload?.success || !payload.data) {
        setError(payload?.message || "Could not check this PDF. Please try again.");
        return;
      }

      setResult(payload.data);
    } catch {
      setError("Could not check this PDF. Please try again.");
    } finally {
      setIsLoading(false);
    }
  }

  const matchedNumbers = new Set(
    result?.results.filter((item) => item.matched).map((item) => item.number) ?? [],
  );

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Check Result</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload the official prize bond result PDF to check all your saved bonds.
        </p>
      </div>

      <label
        className={`flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-gray-300 bg-white px-6 py-10 text-center transition-colors ${
          isLoading
            ? "cursor-wait opacity-70"
            : "cursor-pointer hover:border-gray-500 hover:bg-gray-50"
        }`}
      >
        <input
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          onChange={handleFileChange}
          disabled={isLoading}
        />
        {isLoading ? (
          <Loader2 className="h-8 w-8 animate-spin text-gray-700" />
        ) : (
          <Upload className="h-8 w-8 text-gray-700" />
        )}
        <span className="font-medium text-gray-900">
          {isLoading ? "Checking result PDF..." : "Upload result PDF"}
        </span>
        <span className="max-w-md break-words text-xs text-gray-500">
          {fileName || "PDF only. Checking starts automatically after you choose a file."}
        </span>
      </label>

      {error && (
        <div
          role="alert"
          className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {result && (
        <section className="mt-6">
          <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
            Read {result.totalWinningNumbers} winning numbers.{" "}
            {result.savedBondCount === 0 ? (
              "You have no saved bonds to check."
            ) : (
              <>
                Found <span className="font-semibold text-gray-900">{result.matchedCount}</span>{" "}
                winning {result.matchedCount === 1 ? "bond" : "bonds"} out of{" "}
                <span className="font-semibold text-gray-900">{result.savedBondCount}</span> saved{" "}
                {result.savedBondCount === 1 ? "bond" : "bonds"}.
              </>
            )}
          </div>

          {result.results.length > 0 && (
            <div className="mt-6">
              <h2 className="text-lg font-semibold text-gray-900">Your saved bonds</h2>
              <ul className="mt-3 space-y-3">
                {result.results.map((item) => (
                  <li
                    key={item.number}
                    className={`rounded-lg border p-4 ${
                      item.matched
                        ? "border-emerald-200 bg-emerald-50"
                        : "border-gray-200 bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-lg font-semibold tracking-wider text-gray-900">
                        {item.number}
                      </span>
                      {item.matched ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {item.rankLabel}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-600">
                          <XCircle className="h-3.5 w-3.5" />
                          No match
                        </span>
                      )}
                    </div>

                    {item.matched && item.amount !== null && (
                      <p className="mt-2 text-sm font-medium text-emerald-800">
                        Amount: Tk {item.amount.toLocaleString("en-IN")}
                      </p>
                    )}

                    {item.cards.length > 0 && (
                      <p className="mt-1 text-xs text-gray-500">
                        Saved in: {item.cards.join(", ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.prizeGroups.length > 0 && (
            <div className="mt-8">
              <h2 className="text-lg font-semibold text-gray-900">All winning numbers</h2>
              <p className="mt-1 text-xs text-gray-500">
                Numbers highlighted in green are in your saved bonds.
              </p>
              <div className="mt-4 space-y-4">
                {result.prizeGroups.map((group) => (
                  <div
                    key={group.rank}
                    className="rounded-lg border border-gray-200 bg-white p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="font-semibold text-gray-900">{group.rankLabel}</h3>
                      <span className="text-sm font-medium text-gray-700">
                        Tk {group.amount.toLocaleString("en-IN")}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                      {group.numbers.map((number) => (
                        <span
                          key={number}
                          className={`rounded-md px-2 py-1 text-center font-mono text-sm tracking-wider ${
                            matchedNumbers.has(number)
                              ? "bg-emerald-100 font-semibold text-emerald-800"
                              : "bg-gray-50 text-gray-700"
                          }`}
                        >
                          {number}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
