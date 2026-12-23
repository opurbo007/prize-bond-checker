"use client";

import {
  useState,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Download, GripVertical, PlusCircle, X } from "lucide-react";
import BondCard from "@/components/BondCard";
import { downloadBondNumbersExcel } from "@/lib/exportBondsToExcel";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";

import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import CardSkeletonGrid from "./Skeleton";

type Bond = {
  _id: string;
  number: string;
  purchaseDate: string;
  status: "hold" | "win" | "sell";
};

type Card = {
  _id: string;
  name: string;
  totalBond: number;
  totalWin: number;
  order?: number;
  prizeBonds: Bond[];
};

export default function HomePage() {
  const [hasCards, setHasCards] = useState(false);
  const [cardName, setCardName] = useState("");
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [cards, setCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [hasSearched, setHasSearched] = useState(false);
  const [searchResults, setSearchResults] = useState<
    {
      cardName: string;
      bond: Bond;
    }[]
  >([]);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const cardsRef = useRef<Card[]>([]);
  const dragRef = useRef<{
    id: string;
    changed: boolean;
    lastTargetId: string | null;
  } | null>(null);

  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);

  const fetchCards = async () => {
    try {
      const res = await fetch("/api/card");
      const json = await res.json();

      if (!res.ok) {
        console.error("Failed to fetch cards", json.message);
        setCards([]);
        setHasCards(false);
        return;
      }

      setCards(json.data.cards);
      setHasCards(json.data.cards.length > 0);
    } catch (err) {
      console.error("Failed to fetch cards", err);
      toast.error("Failed to fetch cards. Please try again later.");
    } finally {
      setLoading(false);
    }
  };

  const persistCardOrder = async (cardIds: string[]) => {
    try {
      const res = await fetch("/api/card/reorder", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardIds }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.message || "Failed to save card order");
      }
    } catch (error) {
      console.error("Failed to save card order", error);
      toast.error("Failed to save card order");
      await fetchCards();
    }
  };

  const handleCardDragStart = (
    event: ReactPointerEvent<HTMLButtonElement>,
    cardId: string,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();

    dragRef.current = {
      id: cardId,
      changed: false,
      lastTargetId: null,
    };
    setDraggingId(cardId);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;

      moveEvent.preventDefault();

      if (moveEvent.clientY < 80) {
        window.scrollBy(0, -12);
      } else if (moveEvent.clientY > window.innerHeight - 80) {
        window.scrollBy(0, 12);
      }

      const element = document.elementFromPoint(
        moveEvent.clientX,
        moveEvent.clientY,
      ) as HTMLElement | null;
      const cardElement = element?.closest(
        "[data-card-id]",
      ) as HTMLElement | null;
      const targetId = cardElement?.dataset.cardId;

      if (!targetId) {
        drag.lastTargetId = null;
        return;
      }

      if (targetId === drag.id) {
        drag.lastTargetId = null;
        return;
      }

      if (targetId === drag.lastTargetId) return;
      drag.lastTargetId = targetId;

      const list = [...cardsRef.current];
      const fromIndex = list.findIndex((card) => card._id === drag.id);
      const toIndex = list.findIndex((card) => card._id === targetId);

      if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return;

      const [movedCard] = list.splice(fromIndex, 1);
      list.splice(toIndex, 0, movedCard);

      cardsRef.current = list;
      drag.changed = true;
      setCards(list);
    };

    const finishDrag = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);

      const drag = dragRef.current;
      dragRef.current = null;
      setDraggingId(null);

      if (drag?.changed) {
        void persistCardOrder(cardsRef.current.map((card) => card._id));
      }
    };

    window.addEventListener("pointermove", handlePointerMove, {
      passive: false,
    });
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
  };

  const handleCreate = async (close: () => void) => {
    if (!cardName.trim()) return toast("Please enter a card name.");
    setIsLoading(true);
    try {
      const res = await fetch("/api/card", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: cardName }),
      });

      const json = await res.json();

      if (res.ok) {
        setCards((prev) => [...prev, json.data.card]);
        setHasCards(true);
        toast.success("Card created successfully!");
        setCardName("");
        close();
      } else {
        toast.error(json.message || "Failed to create card");
      }
    } catch (error) {
      console.error("Error creating card", error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddBond = async (
    cardId: string,
    bondInput: string | string[],
  ): Promise<{ added: number; skipped: number }> => {
    const numbers = Array.isArray(bondInput) ? bondInput : [bondInput];

    try {
      const res = await fetch(`/api/card/${cardId}/bonds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numbers }),
      });

      const json = await res.json();

      if (!res.ok) {
        toast.error(json.message || "Failed to add bond");
        return { added: 0, skipped: 0 };
      }

      const updatedCard = json.data.card;
      const added = json.data.added ?? numbers.length;
      const skipped = json.data.skipped ?? 0;

      if (added > 0 && skipped > 0) {
        toast.success(`Added ${added} bond${added === 1 ? "" : "s"}, skipped ${skipped} duplicate${skipped === 1 ? "" : "s"}.`);
      } else if (added > 0) {
        toast.success(`Added ${added} bond${added === 1 ? "" : "s"}.`);
      } else {
        toast.info(`Skipped ${skipped} duplicate${skipped === 1 ? "" : "s"}.`);
      }

      setCards((prev) =>
        prev.map((card) => (card._id === cardId ? updatedCard : card)),
      );

      return { added, skipped };
    } catch (err) {
      console.error("Error adding bond:", err);
      toast.error("Failed to add bond. Please try again.");
      return { added: 0, skipped: 0 };
    }
  };

  const onEditCard = async (cardId: string, newName: string) => {
    setIsLoading(true);
    const res = await fetch(`/api/card/${cardId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: newName }),
      headers: { "Content-Type": "application/json" },
    });

    let data;
    try {
      data = await res.json();
    } catch (err) {
      console.error("Failed to parse response:", err);
      toast.error("Failed to edit card");
      return;
    } finally {
      setIsLoading(false);
    }

    if (!res.ok) {
      // console.error("Failed to edit card:", data.message);
      toast.error(data.message || "Failed to edit card");
      return;
    }
    toast.success("Card edited successfully!");
    setCards((prevCards) =>
      prevCards.map((card) =>
        card._id === cardId ? { ...card, name: newName } : card,
      ),
    );
  };

  const onDeleteCard = async (cardId: string) => {
    setIsLoading(true);
    try {
      const res = await fetch(`/api/card/${cardId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.message || "Failed to delete card");
      }
      setCards((prev) => prev.filter((card) => card._id !== cardId));
      toast.success("Card deleted successfully!");
    } catch (error) {
      console.error("Delete card error:", error);
      toast.error("Failed to delete card.");
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchCards();
  }, []);

  const handleSearch = () => {
    const results: { cardName: string; bond: Bond }[] = [];

    cards.forEach((card) => {
      card.prizeBonds?.forEach((bond) => {
        if (bond.number.toString() === search.trim()) {
          results.push({ cardName: card.name, bond });
        }
      });
    });

    setSearchResults(results);
    setHasSearched(true);
  };

  const handleDownloadBondNumbers = () => {
    const numbers = cards.flatMap((card) =>
      card.prizeBonds.map((bond) => bond.number.trim()),
    );

    if (numbers.length === 0) {
      toast.error("No bond numbers found to download.");
      return;
    }

    downloadBondNumbersExcel(numbers);
    toast.success("Bond numbers downloaded.");
  };

  useEffect(() => {
    if (search.trim() === "") {
      setHasSearched(false);
      setSearchResults([]);
    }
  }, [search]);

  if (loading) {
    return <CardSkeletonGrid />;
  }

  return (
    <>
      {hasCards && (
        <div className="flex flex-col-reverse sm:flex-row gap-5 justify-between items-center py-5 sm:py-20 px-5">
          <div className="flex items-center gap-3">
            <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
              <DialogTrigger asChild className="">
                <Button variant="outline" className="flex items-center gap-2">
                  <PlusCircle className="w-5 h-5" />
                  Add More Card
                </Button>
              </DialogTrigger>

              <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                  <DialogTitle>Create New Card</DialogTitle>
                  <DialogClose />
                </DialogHeader>

                <Input
                  type="text"
                  placeholder="Enter card name"
                  value={cardName}
                  onChange={(e) => setCardName(e.target.value)}
                  className="mb-4"
                />

                <div className="flex justify-end gap-2">
                  <DialogClose asChild>
                    <Button variant="secondary">Cancel</Button>
                  </DialogClose>

                  <DialogClose asChild>
                    <Button onClick={() => handleCreate(() => setCardName(""))}>
                      Create
                    </Button>
                  </DialogClose>
                </div>
              </DialogContent>
            </Dialog>

            <Button
              size="sm"
              variant="outline"
              onClick={handleDownloadBondNumbers}
              className="h-8 px-3 text-xs"
            >
              <Download className="w-4 h-4" />
              Download Bonds
            </Button>
          </div>
          {/* search  */}
          <div className="w-full max-w-xl">
            <div className="flex gap-3 items-center">
              <Input
                type="text"
                placeholder="Enter winning bond number"
                value={search}
                onChange={(e) => {
                  const value = e.target.value;

                  if (/^\d*$/.test(value)) {
                    setSearch(value);
                  }
                }}
                className="bg-white dark:bg-neutral-900 text-black dark:text-white border border-neutral-300 dark:border-neutral-700 focus:border-black dark:focus:border-white"
              />

              <Button
                onClick={handleSearch}
                className="bg-black text-white hover:bg-neutral-800 dark:bg-white dark:text-black dark:hover:bg-neutral-200 transition-colors"
              >
                Search
              </Button>
            </div>

            {searchResults.length > 0 && hasSearched && (
              <div className="mt-6 p-5 bg-neutral-100 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-md shadow-sm">
                <h3 className="font-semibold text-lg mb-4 text-black dark:text-white">
                  Matching Bonds:
                </h3>
                <ul className="space-y-4">
                  {searchResults.map((result, index) => (
                    <li
                      key={index}
                      className="text-sm border-b border-neutral-300 dark:border-neutral-700 pb-3 last:border-0"
                    >
                      <p className="text-black dark:text-white capitalize">
                        <span className="font-semibold">Card:</span>{" "}
                        {result.cardName}
                      </p>
                      <p className="text-black dark:text-white">
                        <span className="font-semibold capitalize">
                          Bond Number:
                        </span>{" "}
                        {result.bond.number}
                      </p>
                      <p className="text-black dark:text-white capitalize">
                        <span className="font-semibold">Purchase Date:</span>{" "}
                        {new Date(
                          result.bond.purchaseDate,
                        ).toLocaleDateString()}
                      </p>
                      <p className="text-black dark:text-white">
                        <span className="font-semibold">Status:</span>{" "}
                        <span
                          className={
                            result.bond.status === "hold"
                              ? "text-green-600 dark:text-green-400"
                              : result.bond.status === "win"
                                ? "text-yellow-600 dark:text-yellow-400"
                                : result.bond.status === "sell"
                                  ? "text-red-600 dark:text-red-400"
                                  : ""
                          }
                        >
                          {result.bond.status.charAt(0).toUpperCase() +
                            result.bond.status.slice(1)}
                        </span>
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {hasSearched && searchResults.length === 0 && (
              <div className="mt-6 text-sm text-red-600 dark:text-red-400 font-medium">
                No matching bonds found.
              </div>
            )}
          </div>
        </div>
      )}

      {!hasCards ? (
        <div className="min-h-screen flex items-center justify-center px-4 bg-background text-foreground">
          <Card className="w-full max-w-md text-center">
            <CardHeader>
              <h2 className="text-2xl font-semibold">No Cards Yet</h2>
              <p className="text-muted-foreground text-sm mt-1">
                You haven&apos;t created any bond cards yet.
              </p>
            </CardHeader>
            <CardContent>
              <Dialog>
                <DialogTrigger asChild>
                  <Button
                    disabled={isLoading}
                    className="w-full flex gap-2 justify-center"
                  >
                    <PlusCircle className="w-5 h-5" />
                    Create Your First Card
                  </Button>
                </DialogTrigger>
                <DialogContent className="sm:max-w-lg">
                  <DialogHeader>
                    <DialogTitle>Create New Card</DialogTitle>
                    <DialogClose asChild>
                      <button
                        aria-label="Close"
                        className="absolute top-3 right-3 rounded-md opacity-70 hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <X className="h-6 w-6" />
                      </button>
                    </DialogClose>
                  </DialogHeader>

                  <Input
                    type="text"
                    placeholder="Enter card name"
                    value={cardName}
                    onChange={(e) => setCardName(e.target.value)}
                    className="mb-4"
                  />

                  <div className="flex justify-end gap-2">
                    <DialogClose asChild>
                      <Button variant="secondary">Cancel</Button>
                    </DialogClose>

                    <DialogClose asChild>
                      <Button
                        onClick={() => handleCreate(() => setCardName(""))}
                      >
                        Create
                      </Button>
                    </DialogClose>
                  </div>
                </DialogContent>
              </Dialog>
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className=" flex items-center justify-center p-4 bg-white">
          <div className="w-full max-w-7xl grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6 justify-center">
            {cards.map(({ _id, name, totalBond, totalWin, prizeBonds }) => (
              <div
                key={_id}
                data-card-id={_id}
                className={`relative min-w-[280px] transition-opacity ${
                  draggingId === _id ? "z-10 opacity-60" : ""
                }`}
              >
                <button
                  type="button"
                  aria-label={`Drag ${name} to reorder`}
                  title="Drag to reorder"
                  onPointerDown={(event) => handleCardDragStart(event, _id)}
                  className="absolute -top-3 -left-3 z-20 flex h-8 w-8 touch-none cursor-grab select-none items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-700 shadow-md transition hover:bg-neutral-100 active:cursor-grabbing dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
                >
                  <GripVertical className="h-4 w-4" />
                </button>
                <BondCard
                  cardId={_id}
                  name={name}
                  totalBond={totalBond}
                  totalWin={totalWin}
                  existingNumbers={(prizeBonds ?? []).map((b) => b.number)}
                  onAddBond={handleAddBond}
                  onDeleteCard={onDeleteCard}
                  onEditCard={onEditCard}
                  loading={isLoading}
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
