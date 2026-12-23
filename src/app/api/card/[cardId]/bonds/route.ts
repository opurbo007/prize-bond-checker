import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { getUserFromCookie } from "@/lib/auth";
import { Card } from "@/models/card";
import { ApiError } from "@/lib/ApiError";
import { ApiResponse } from "@/lib/ApiResponse";
import { PrizeBond } from "@/lib/types";
import { convertBanglaDigits } from "@/lib/bondNumbers";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ cardId: string }> },
) {
  try {
    await connectDB();

    const user = await getUserFromCookie();
    if (!user) throw new ApiError(401, "Unauthorized");

    const { cardId } = await context.params;

    const { numbers } = await req.json();

    if (!numbers || !Array.isArray(numbers) || numbers.length === 0) {
      throw new ApiError(400, "Bond numbers are required");
    }

    const normalizedNumbers: string[] = numbers.map((num: unknown) =>
      convertBanglaDigits(String(num ?? "")).trim(),
    );

    if (normalizedNumbers.some((num) => !/^\d+$/.test(num))) {
      throw new ApiError(400, "Bond numbers must contain digits only");
    }

    const card = await Card.findOne({ _id: cardId, userId: user.id });
    if (!card) throw new ApiError(404, "Card not found");

    const existingNumbers = new Set(
      card.prizeBonds.map((bond: PrizeBond) => String(bond.number)),
    );

    const uniqueNumbers = Array.from(new Set(normalizedNumbers));
    const numbersToAdd = uniqueNumbers.filter(
      (num) => !existingNumbers.has(num),
    );
    const skipped = normalizedNumbers.length - numbersToAdd.length;

    if (numbersToAdd.length > 0) {
      card.prizeBonds.push(
        ...numbersToAdd.map((num) => ({
          number: num,
          purchaseDate: new Date(),
          status: "hold" as const,
        })),
      );
      await card.save();
    }

    const cardWithCounts = {
      ...card.toObject(),
      totalBond: card.prizeBonds.filter(
        (b: PrizeBond) => b.status !== "sell" && b.status !== "win",
      ).length,
      totalWin: card.prizeBonds.filter((b: PrizeBond) => b.status === "win")
        .length,
    };

    return NextResponse.json(
      new ApiResponse(
        200,
        { card: cardWithCounts, added: numbersToAdd.length, skipped },
        "Bonds processed",
      ),
    );
  } catch (error) {
    console.error("POST /api/card/[cardId]/bonds - error:", error);
    const statusCode = error instanceof ApiError ? error.statusCode : 500;
    const message =
      error instanceof ApiError ? error.message : "Internal Server Error";

    return NextResponse.json(new ApiResponse(statusCode, null, message), {
      status: statusCode,
    });
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ cardId: string }> },
) {
  try {
    await connectDB();

    const cardId = (await context.params).cardId;

    console.log("GET - cardId:", cardId);

    const card = await Card.findById(cardId).select("name prizeBonds");

    if (!card) {
      return NextResponse.json({ message: "Card not found" }, { status: 404 });
    }
    const reversedPrizeBonds = [...card.prizeBonds].reverse();

    return NextResponse.json({
      data: {
        card: {
          ...card.toObject(),
          prizeBonds: reversedPrizeBonds,
        },
      },
    });
  } catch (err) {
    console.error("GET bond error:", err);
    return NextResponse.json({ message: "Server error" }, { status: 500 });
  }
}
