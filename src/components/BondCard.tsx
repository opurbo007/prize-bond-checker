"use client";
import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Link from "next/link";
import { SwitchCamera } from "lucide-react";
import {
  DOUBTFUL_THRESHOLD,
  GUIDE_BOX,
  HIGH_CONFIDENCE_THRESHOLD,
  preloadDigitModel,
  recognizeBondFrame,
} from "@/lib/bondDigitModel";
import RangeBondDialog from "@/components/RangeBondDialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";

interface DetectedNumber {
  value: string;
  confidences?: number[];
  digitCrops?: string[];
  lineCrop?: string;
}

interface ScannedFrame {
  number: string;
  confidences: number[];
  at: number;
}

interface BondCardProps {
  cardId: string;
  name: string;
  totalBond: number;
  totalWin: number;
  existingNumbers?: string[];
  onAddBond: (
    cardId: string,
    bondInput: string | string[],
  ) => Promise<{ added: number; skipped: number }>;
  onEditCard: (cardId: string, newName: string) => Promise<void>;
  onDeleteCard: (cardId: string) => Promise<void>;
  loading?: boolean;
}

export default function BondCard({
  cardId,
  name,
  totalBond,
  totalWin,
  existingNumbers = [],
  onAddBond,
  onEditCard,
  onDeleteCard,
  loading,
}: BondCardProps) {
  const [bondInput, setBondInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editName, setEditName] = useState(name);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [previewNumbers, setPreviewNumbers] = useState<DetectedNumber[]>([]);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isRangeOpen, setIsRangeOpen] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<"environment" | "user">(
    "environment",
  );
  const [switching, setSwitching] = useState(false);
  const [modelState, setModelState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [scanStatus, setScanStatus] = useState("Starting camera...");
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scanningRef = useRef(false);
  const modelReadyRef = useRef(false);
  const previewNumbersRef = useRef<DetectedNumber[]>([]);
  const recentFramesRef = useRef<ScannedFrame[]>([]);

  // Convert Bangla digits to English
  const convert = (text: string) => {
    const map: Record<string, string> = {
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
    return text.replace(/[০-৯]/g, (d) => map[d]);
  };

  const analyzeBanglaPrizeBonds = (numbers: string[]) => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    const valid: string[] = [];
    const invalid: string[] = [];

    numbers.forEach((num) => {
      const trimmed = num.trim();
      const isValid = /^\d{7}$/.test(trimmed);

      if (!isValid) invalid.push(trimmed);
      else if (seen.has(trimmed)) duplicates.add(trimmed);
      else {
        seen.add(trimmed);
        valid.push(trimmed);
      }
    });

    return { valid, invalid, duplicates };
  };

  const handleAddBond = async () => {
    const trimmed = bondInput.trim();
    if (!trimmed) return;

    setIsLoading(true);
    await onAddBond(cardId, trimmed);
    setBondInput("");
    setIsLoading(false);
  };

  const handleEditSave = async () => {
    await onEditCard(cardId, editName);
    setIsEditOpen(false);
  };

  const handleDeleteConfirm = async () => {
    await onDeleteCard(cardId);
    setIsDeleteOpen(false);
  };

  // Start webcam
  const startCamera = async (facing: "environment" | "user" = facingMode) => {
    try {
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
        setStream(null);
      }
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      if (videoRef.current) {
        videoRef.current.srcObject = newStream;
        await videoRef.current.play().catch(() => {});
      }
      setFacingMode(facing);
      setStream(newStream);
    } catch (err) {
      console.error("Camera access denied", err);
      alert("Camera access denied or unavailable");
    }
  };
  const stopCamera = () => {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      setStream(null);
    }
    recentFramesRef.current = [];
    scanningRef.current = false;
  };
  const switchCamera = async () => {
    if (!stream || switching) return;
    setSwitching(true);
    const next = facingMode === "environment" ? "user" : "environment";
    await startCamera(next);
    setSwitching(false);
  };

  useEffect(() => {
    return () => {
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [stream]);

  useEffect(() => {
    let mounted = true;
    preloadDigitModel()
      .then(() => {
        if (!mounted) return;
        modelReadyRef.current = true;
        setModelState("ready");
      })
      .catch((err) => {
        console.error("Failed to load digit model", err);
        if (!mounted) return;
        setModelState("error");
        setScanStatus("Recognition model failed to load");
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    previewNumbersRef.current = previewNumbers;
  }, [previewNumbers]);

  const scanFrame = async () => {
    if (scanningRef.current) return;
    if (!videoRef.current || !videoRef.current.srcObject) return;
    if (!videoRef.current.videoWidth || !videoRef.current.videoHeight) return;
    if (!modelReadyRef.current) {
      setScanStatus(
        modelState === "error"
          ? "Recognition model failed to load"
          : "Loading recognition model...",
      );
      return;
    }

    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const cropW = (vw * GUIDE_BOX.widthPct) / 100;
    const cropH = (vh * GUIDE_BOX.heightPct) / 100;
    const startX = (vw * GUIDE_BOX.leftPct) / 100;
    const startY = (vh * GUIDE_BOX.topPct) / 100;

    canvas.width = Math.max(1, Math.round(cropW));
    canvas.height = Math.max(1, Math.round(cropH));
    ctx.drawImage(
      video,
      startX,
      startY,
      cropW,
      cropH,
      0,
      0,
      canvas.width,
      canvas.height,
    );

    scanningRef.current = true;
    try {
      const result = await recognizeBondFrame(canvas);

      if (result.status !== "ok" || !result.number) {
        setScanStatus(result.message);
        return;
      }

      const now = Date.now();
      const recent = recentFramesRef.current
        .filter((f) => now - f.at < 4000)
        .slice(-6);
      const confidences = result.digits?.map((d) => d.confidence) ?? [];
      const minConfidence = result.minConfidence ?? 0;
      const isHighConfidence =
        minConfidence >= HIGH_CONFIDENCE_THRESHOLD &&
        confidences.length === 7;

      if (!isHighConfidence) {
        recentFramesRef.current = recent;
        setScanStatus("Unclear digit — hold steady or move closer");
        return;
      }

      const frame: ScannedFrame = {
        number: result.number,
        confidences,
        at: now,
      };
      recent.push(frame);
      recentFramesRef.current = recent;

      const agreeing = recent.filter(
        (f) =>
          f.number === result.number &&
          f.confidences.length === 7 &&
          Math.min(...f.confidences) >= HIGH_CONFIDENCE_THRESHOLD,
      );
      const veryHighAgreeing = agreeing.filter(
        (f) => Math.min(...f.confidences) >= 0.96,
      ).length;
      const accepted =
        agreeing.length >= 3 ||
        (veryHighAgreeing >= 2 && minConfidence >= 0.96);

      if (accepted) {
        const alreadyDetected = previewNumbersRef.current.some(
          (p) => p.value === result.number,
        );
        if (!alreadyDetected && result.digits) {
          const detected: DetectedNumber = {
            value: result.number,
            confidences: result.digits.map((d) => d.confidence),
            digitCrops: result.digits.map((d) => d.cropDataUrl),
            lineCrop: result.lineCropDataUrl,
          };
          setPreviewNumbers((prev) => [...prev, detected]);
          previewNumbersRef.current = [...previewNumbersRef.current, detected];
        }
        setScanStatus(`Accepted ${result.number}`);
        recentFramesRef.current = [];
        setIsPreviewOpen(true);
      } else {
        setScanStatus(`Hold steady… ${agreeing.length}/3`);
      }
    } catch (err) {
      console.error("Frame scan error", err);
      setScanStatus("Recognition error — try again");
    } finally {
      scanningRef.current = false;
    }
  };

  // Continuous scanning
  useEffect(() => {
    if (!stream) return;
    recentFramesRef.current = [];
    setScanStatus(
      modelState === "ready"
        ? "Align the 7-digit number inside the green box"
        : modelState === "error"
          ? "Recognition model failed to load"
          : "Loading recognition model...",
    );
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      if (cancelled) return;
      await scanFrame();
      if (!cancelled) timer = window.setTimeout(tick, 250);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, modelState]);

  return (
    <div className="relative bg-white rounded-xl border-4 border-black/60 p-6 flex flex-col shadow-2xl mx-auto transition-all duration-300 hover:shadow-[0_20px_30px_rgba(0,0,0,0.3)] hover:-translate-y-2 hover:scale-[1.03] will-change-transform">
      {/* Dropdown Menu */}
      <div className="absolute top-4 right-4">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="p-1 rounded hover:bg-gray-200 active:bg-gray-300"
              aria-label="Open menu"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-6 w-6 text-black"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <circle cx={5} cy={12} r={2} />
                <circle cx={12} cy={12} r={2} />
                <circle cx={19} cy={12} r={2} />
              </svg>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-36">
            <DropdownMenuItem onSelect={() => setIsEditOpen(true)}>
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-red-600"
              onSelect={() => setIsDeleteOpen(true)}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <h3 className="text-2xl font-semibold text-black mb-5">{name}</h3>
      <div className="flex justify-between mb-6 text-gray-700 font-medium">
        <div>
          <p className="uppercase text-xs tracking-widest mb-1">Total Bonds</p>
          <p className="text-lg">{totalBond}</p>
        </div>
        <div>
          <p className="uppercase text-xs tracking-widest mb-1">Total Wins</p>
          <p className="text-lg">{totalWin}</p>
        </div>
      </div>

      {/* Quick Add */}
      <div className="flex gap-3">
        <Input
          ref={inputRef}
          placeholder="Quick add bond #"
          value={bondInput}
          disabled={isLoading}
          onChange={(e) => setBondInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleAddBond()}
          className="bg-gray-50 border-gray-300 text-black placeholder-gray-400 focus:ring-2 focus:ring-black focus:border-black rounded-md"
        />
        <Button
          variant="outline"
          className="border-black text-black hover:bg-black hover:text-white rounded-md"
          onClick={handleAddBond}
          disabled={isLoading}
        >
          Add
        </Button>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setIsRangeOpen(true)}
        disabled={isLoading}
        className="mt-2 w-full border-black text-black hover:bg-black hover:text-white rounded-md"
      >
        Add Serial Range
      </Button>

      {/* Camera */}
      {/* Camera */}
      <div className="mt-4 flex flex-col gap-2">
        <div className="relative">
          <video
            ref={videoRef}
            className={`border rounded w-full max-h-60 ${!stream ? "hidden" : ""}`}
            autoPlay
            muted
          />
          {stream && (
            <div className="absolute inset-0 pointer-events-none">
              <Button
                type="button"
                size="sm"
                onClick={switchCamera}
                disabled={switching}
                className="pointer-events-auto absolute top-2 right-2 z-10 bg-black/70 text-white hover:bg-black/90 rounded-full gap-1.5"
                aria-label="Switch camera"
              >
                <SwitchCamera className="h-4 w-4" />
                <span className="text-xs">Switch</span>
              </Button>
              {/* Dark overlay with hole in the middle */}
              <div className="absolute inset-0 bg-black/40" />
              <div
                className="absolute border-2 border-green-400 rounded"
                style={{
                  left: `${GUIDE_BOX.leftPct}%`,
                  top: `${GUIDE_BOX.topPct}%`,
                  width: `${GUIDE_BOX.widthPct}%`,
                  height: `${GUIDE_BOX.heightPct}%`,
                  boxShadow: "0 0 0 9999px rgba(0,0,0,0.4)", // punches hole in overlay
                }}
              >
                {/* Corner marks */}
                <span className="absolute -top-1 -left-1 w-3 h-3 border-t-2 border-l-2 border-green-400" />
                <span className="absolute -top-1 -right-1 w-3 h-3 border-t-2 border-r-2 border-green-400" />
                <span className="absolute -bottom-1 -left-1 w-3 h-3 border-b-2 border-l-2 border-green-400" />
                <span className="absolute -bottom-1 -right-1 w-3 h-3 border-b-2 border-r-2 border-green-400" />
                <p className="absolute -bottom-6 w-full text-center text-green-400 text-xs">
                  Align bond number here
                </p>
              </div>
            </div>
          )}
        </div>
        {stream && (
          <p
            className={`text-xs text-center font-medium ${
              scanStatus.startsWith("Too dark") ||
              scanStatus.startsWith("Too blurry") ||
              scanStatus.startsWith("Recognition") ||
              scanStatus.startsWith("Recognition model")
                ? "text-red-600"
                : scanStatus.startsWith("Accepted")
                  ? "text-green-600"
                  : "text-gray-600"
            }`}
            aria-live="polite"
          >
            {scanStatus}
          </p>
        )}
        <canvas ref={canvasRef} className="hidden" />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Link href={`/cards/${cardId}`}>
          <Button
            variant="ghost"
            className="w-full bg-black text-white hover:bg-black/60 hover:text-white rounded-md font-semibold"
          >
            Details
          </Button>
        </Link>
        <div className="flex gap-2">
          {stream ? (
            <Button
              onClick={stopCamera}
              className="flex-1 bg-red-600 text-white hover:bg-red-500 rounded-md"
              disabled={!stream}
            >
              Stop Camera
            </Button>
          ) : (
            <Button
              onClick={() => startCamera()}
              className="flex-1 bg-gray-800 text-white hover:bg-gray-700 rounded-md"
              disabled={!!stream}
            >
              Start Camera
            </Button>
          )}
        </div>
      </div>
      {/* Edit Modal */}
      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Card Name</DialogTitle>
          </DialogHeader>
          <Input
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            autoFocus
            className="mb-4"
          />
          <DialogFooter>
            <Button
              disabled={loading}
              variant="outline"
              onClick={() => setIsEditOpen(false)}
            >
              Cancel
            </Button>
            <Button onClick={handleEditSave} disabled={editName.trim() === ""}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Modal */}
      <AlertDialog open={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Card?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this card? This action cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={loading}
              onClick={() => setIsDeleteOpen(false)}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction disabled={loading} onClick={handleDeleteConfirm}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Preview Modal */}
      <Dialog open={isPreviewOpen} onOpenChange={setIsPreviewOpen}>
        <DialogContent className="sm:max-w-[900px]">
          <DialogHeader>
            <DialogTitle>Detected Bonds</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-auto border p-3 text-sm space-y-2">
            <div className="text-xs text-muted-foreground mb-2">
              Orange digits are low-confidence. Tap any digit to edit it before
              saving.
            </div>
            {/* Summary */}
            <div className="text-sm mb-3 space-y-1">
              {(() => {
                const analysis = analyzeBanglaPrizeBonds(
                  previewNumbers.map((p) => p.value),
                );
                return (
                  <>
                    <p>✅ Valid: {analysis.valid.length}</p>
                    <p className="text-yellow-600">
                      ⚠ Duplicates: {analysis.duplicates.size}
                    </p>
                    <p className="text-red-600">
                      ❌ Invalid: {analysis.invalid.length}
                    </p>
                  </>
                );
              })()}
            </div>

            {/* Editable numbers */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {previewNumbers
                .map((numObj, index) => ({ ...numObj, index }))
                .reverse()
                .map((numObj) => {
                  const { value } = numObj;
                  const numbers = previewNumbers.map((p) => p.value);
                  const analysis = analyzeBanglaPrizeBonds(numbers);

                  const isInvalid = analysis.invalid.includes(value);
                  const isDuplicate = analysis.duplicates.has(value);

                  const handleDigitChange = (pos: number, raw: string) => {
                    const cleaned = convert(raw).replace(/\D/g, "");
                    const nextChar = cleaned.slice(-1) || " ";
                    const chars = (value + "       ").slice(0, 7).split("");
                    chars[pos] = nextChar;
                    const newValue = chars.join("");
                    setPreviewNumbers((prev) =>
                      prev.map((p, idx) =>
                        idx === numObj.index
                          ? {
                              ...p,
                              value: newValue,
                              confidences: p.confidences?.map((c, ci) =>
                                ci === pos ? 1 : c,
                              ),
                            }
                          : p,
                      ),
                    );
                  };

                  const handleRemove = () => {
                    setPreviewNumbers((prev) =>
                      prev.filter((_, idx) => idx !== numObj.index),
                    );
                  };

                  return (
                    <div
                      key={numObj.index}
                      className={`rounded-lg border p-2 space-y-2 ${
                        isInvalid
                          ? "border-red-300 bg-red-50"
                          : isDuplicate
                            ? "border-yellow-300 bg-yellow-50"
                            : "border-gray-200 bg-white"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <div
                          className="h-16 flex-1 rounded border border-gray-200 bg-contain bg-center bg-no-repeat"
                          style={
                            numObj.lineCrop
                              ? { backgroundImage: `url(${numObj.lineCrop})` }
                              : undefined
                          }
                        />
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={handleRemove}
                          aria-label="Remove detected bond"
                        >
                          x
                        </Button>
                      </div>

                      <div className="grid grid-cols-7 gap-1">
                        {Array.from({ length: 7 }).map((_, pos) => {
                          const ch = (value + "       ").slice(0, 7)[pos];
                          const char = ch === " " ? "" : ch;
                          const conf = numObj.confidences?.[pos];
                          const doubtful =
                            conf !== undefined && conf < DOUBTFUL_THRESHOLD;
                          const crop = numObj.digitCrops?.[pos];
                          return (
                            <div
                              key={pos}
                              className="flex flex-col items-center gap-1"
                            >
                              {crop && (
                                <div
                                  className={`h-9 w-7 rounded border-2 bg-contain bg-center bg-no-repeat ${
                                    doubtful
                                      ? "border-orange-500 bg-orange-50"
                                      : "border-gray-200 bg-gray-50"
                                  }`}
                                  style={{ backgroundImage: `url(${crop})` }}
                                />
                              )}
                              <Input
                                value={char}
                                inputMode="numeric"
                                maxLength={1}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) =>
                                  handleDigitChange(pos, e.target.value)
                                }
                                aria-label={`Digit ${pos + 1}`}
                                className={`h-9 w-full px-0 text-center text-base font-semibold ${
                                  doubtful
                                    ? "border-orange-500 bg-orange-100 text-orange-900"
                                    : "border-gray-300 bg-white text-gray-900"
                                }`}
                              />
                              {doubtful && conf !== undefined && (
                                <span className="text-[9px] leading-none text-orange-600">
                                  {Math.round(conf * 100)}%
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setIsPreviewOpen(false);
                setPreviewNumbers([]);
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={stopCamera}
              className="flex-1 bg-red-600 text-white hover:bg-red-500 rounded-md"
              disabled={!stream}
            >
              Stop Camera
            </Button>
            <Button
              disabled={loading}
              onClick={async () => {
                const numbers = previewNumbers.map((p) => p.value.trim());
                const { valid } = analyzeBanglaPrizeBonds(numbers);
                if (valid.length === 0) return;

                setIsLoading(true);
                await onAddBond(cardId, valid);
                setIsLoading(false);

                setPreviewNumbers([]);
                setIsPreviewOpen(false);
              }}
            >
              {loading
                ? "Adding..."
                : `Add ${
                    analyzeBanglaPrizeBonds(previewNumbers.map((p) => p.value))
                      .valid.length
                  } Bonds`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RangeBondDialog
        open={isRangeOpen}
        onOpenChange={setIsRangeOpen}
        existingNumbers={existingNumbers}
        onSave={(numbers) => onAddBond(cardId, numbers)}
        disabled={isLoading}
      />
    </div>
  );
}
