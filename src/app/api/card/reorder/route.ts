import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Card } from "@/models/card";
import { getUserFromCookie } from "@/lib/auth";
import { ApiResponse } from "@/lib/ApiResponse";

export async function PATCH(req: NextRequest) {
  try {
    await connectDB();

    const user = await getUserFromCookie();
    if (!user) {
      return NextResponse.json(new ApiResponse(401, null, "Unauthorized"), {
        status: 401,
      });
    }

    const body = await req.json();
    const cardIds = body?.cardIds;

    if (
      !Array.isArray(cardIds) ||
      cardIds.some((id) => typeof id !== "string" || id.trim() === "")
    ) {
      return NextResponse.json(
        new ApiResponse(400, null, "Invalid card order"),
        { status: 400 },
      );
    }

    const userCards = await Card.find({ userId: user.id })
      .select("_id")
      .lean();
    const ownedIds = new Set(userCards.map((card) => String(card._id)));

    const uniqueIds = new Set(cardIds);
    if (
      uniqueIds.size !== cardIds.length ||
      cardIds.length !== ownedIds.size ||
      cardIds.some((id) => !ownedIds.has(id))
    ) {
      return NextResponse.json(
        new ApiResponse(400, null, "Invalid card order"),
        { status: 400 },
      );
    }

    if (cardIds.length > 0) {
      await Card.bulkWrite(
        cardIds.map((id: string, index: number) => ({
          updateOne: {
            filter: { _id: id, userId: user.id },
            update: { $set: { order: index } },
          },
        })),
      );
    }

    return NextResponse.json(
      new ApiResponse(200, null, "Card order updated"),
      { status: 200 },
    );
  } catch (error) {
    console.error("PATCH /api/card/reorder error:", error);
    return NextResponse.json(
      new ApiResponse(500, null, "Failed to update card order"),
      { status: 500 },
    );
  }
}
