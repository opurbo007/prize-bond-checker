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
  createLineCropPreview,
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
  lineCrop?: string;
  minConfidence?: number;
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
  const [addingPreview, setAddingPreview] = useState(false);
  const [paneDims, setPaneDims] = useState({ width: 0, height: 0 });
  const [videoDims, setVideoDims] = useState({ width: 16, height: 9 });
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
  const cameraPaneRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;

    const syncVideoDims = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setVideoDims({ width: video.videoWidth, height: video.videoHeight });
      }
    };

    video.srcObject = stream;
    syncVideoDims();
    video.addEventListener("loadedmetadata", syncVideoDims);
    video.addEventListener("resize", syncVideoDims);
    video.play().catch(() => {});

    return () => {
      video.removeEventListener("loadedmetadata", syncVideoDims);
      video.removeEventListener("resize", syncVideoDims);
    };
  }, [stream]);

  useEffect(() => {
    if (!stream) return;
    const pane = cameraPaneRef.current;
    if (!pane) return;

    const syncPaneDims = () =>
      setPaneDims({ width: pane.clientWidth, height: pane.clientHeight });
    syncPaneDims();
    const observer = new ResizeObserver(syncPaneDims);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [stream]);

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
        .filter((f) => now - f.at < 3000)
        .slice(-6);
      const confidences = result.digits?.map((d) => d.confidence) ?? [];
      const minConfidence = result.minConfidence ?? 0;
      const isUsable = minConfidence >= 0.78 && confidences.length === 7;

      if (!isUsable) {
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
          Math.min(...f.confidences) >= 0.78,
      );
      const highAgreeing = agreeing.filter(
        (f) => Math.min(...f.confidences) >= HIGH_CONFIDENCE_THRESHOLD,
      );
      const veryHighAgreeing = highAgreeing.filter(
        (f) => Math.min(...f.confidences) >= 0.95,
      ).length;
      const accepted =
        highAgreeing.length >= 3 ||
        (veryHighAgreeing >= 2 && minConfidence >= 0.95) ||
        agreeing.length >= 4;
      const needed = minConfidence >= HIGH_CONFIDENCE_THRESHOLD ? 3 : 4;

      if (accepted) {
        const alreadyDetected = previewNumbersRef.current.some(
          (p) => p.value === result.number,
        );
        if (!alreadyDetected) {
          const detected: DetectedNumber = {
            value: result.number,
            lineCrop: createLineCropPreview(canvas),
            minConfidence: result.minConfidence,
          };
          setPreviewNumbers((prev) => [...prev, detected]);
          previewNumbersRef.current = [...previewNumbersRef.current, detected];
          setScanStatus(`Accepted ${result.number} — align next bond`);
        } else {
          setScanStatus(`Already detected ${result.number} — align next bond`);
        }
        recentFramesRef.current = [];
      } else {
        setScanStatus(
          `Hold steady… ${Math.min(agreeing.length, needed)}/${needed}`,
        );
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
      if (!cancelled) timer = window.setTimeout(tick, 150);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, modelState]);

  const handleDetectedNumberChange = (index: number, raw: string) => {
    const cleaned = convert(raw).replace(/\D/g, "").slice(0, 7);
    setPreviewNumbers((prev) => {
      const next = prev.map((item, i) =>
        i === index
          ? { ...item, value: cleaned, minConfidence: undefined }
          : item,
      );
      previewNumbersRef.current = next;
      return next;
    });
  };

  const handleDetectedRemove = (index: number) => {
    setPreviewNumbers((prev) => {
      const next = prev.filter((_, i) => i !== index);
      previewNumbersRef.current = next;
      return next;
    });
  };

  const handleAddDetectedBonds = async () => {
    const valid = analyzeBanglaPrizeBonds(
      previewNumbersRef.current.map((item) => item.value.trim()),
    ).valid;
    if (valid.length === 0) return;

    setAddingPreview(true);
    try {
      const result = await onAddBond(cardId, valid);
      if (result.added > 0 || result.skipped > 0) {
        setPreviewNumbers([]);
        previewNumbersRef.current = [];
        recentFramesRef.current = [];
        if (stream) {
          setScanStatus("Saved — align the next bond number");
        }
      }
    } finally {
      setAddingPreview(false);
    }
  };

  const detectedAnalysis = analyzeBanglaPrizeBonds(
    previewNumbers.map((item) => item.value),
  );
  const validDetectedCount = detectedAnalysis.valid.length;

  const cameraFit =
    paneDims.width > 0 &&
    paneDims.height > 0 &&
    videoDims.width > 0 &&
    videoDims.height > 0
      ? (() => {
          const scale = Math.min(
            paneDims.width / videoDims.width,
            paneDims.height / videoDims.height,
          );
          const width = videoDims.width * scale;
          const height = videoDims.height * scale;
          return {
            left: (paneDims.width - width) / 2,
            top: (paneDims.height - height) / 2,
            width,
            height,
          };
        })()
      : null;

  const scanStatusClass =
    scanStatus.startsWith("Too dark") ||
    scanStatus.startsWith("Too blurry") ||
    scanStatus.startsWith("Recognition") ||
    scanStatus.startsWith("Recognition model") ||
    scanStatus.startsWith("Unclear")
      ? "text-red-400"
      : scanStatus.startsWith("Accepted") ||
          scanStatus.startsWith("Saved")
        ? "text-green-400"
        : "text-neutral-200";

  const renderDetectedContent = () => (
    <div className="space-y-3">
      <div className="rounded-md bg-neutral-100 p-2 text-xs">
        <div className="flex flex-wrap gap-x-4 gap-y-1 font-medium">
          <span className="text-green-700">
            Valid: {detectedAnalysis.valid.length}
          </span>
          <span className="text-yellow-700">
            Duplicates: {detectedAnalysis.duplicates.size}
          </span>
          <span className="text-red-600">
            Invalid: {detectedAnalysis.invalid.length}
          </span>
        </div>
        <p className="mt-1 text-muted-foreground">
          Edit a number if needed. Keep camera on the next bond — scanning
          continues.
        </p>
      </div>

      {previewNumbers.length === 0 ? (
        <div className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No bonds detected yet. Put the 7-digit number inside the green box.
        </div>
      ) : (
        <div className="space-y-3">
          {previewNumbers
            .map((numObj, index) => ({ ...numObj, index }))
            .reverse()
            .map((numObj) => {
              const { value } = numObj;
              const isInvalid = detectedAnalysis.invalid.includes(value);
              const isDuplicate = detectedAnalysis.duplicates.has(value);
              const doubtful =
                numObj.minConfidence !== undefined &&
                numObj.minConfidence < DOUBTFUL_THRESHOLD;

              return (
                <div
                  key={numObj.index}
                  className={`space-y-2 rounded-lg border p-2 ${
                    isInvalid
                      ? "border-red-300 bg-red-50"
                      : isDuplicate
                        ? "border-yellow-300 bg-yellow-50"
                        : doubtful
                          ? "border-orange-300 bg-orange-50"
                          : "border-gray-200 bg-white"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <div
                      className="h-16 flex-1 rounded border border-gray-200 bg-gray-50 bg-contain bg-center bg-no-repeat"
                      style={
                        numObj.lineCrop
                          ? { backgroundImage: `url(${numObj.lineCrop})` }
                          : undefined
                      }
                    >
                      {!numObj.lineCrop && (
                        <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                          No preview
                        </div>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => handleDetectedRemove(numObj.index)}
                      aria-label="Remove detected bond"
                    >
                      x
                    </Button>
                  </div>

                  <Input
                    value={value}
                    inputMode="numeric"
                    maxLength={7}
                    placeholder="7-digit bond number"
                    onFocus={(e) => e.target.select()}
                    onChange={(e) =>
                      handleDetectedNumberChange(numObj.index, e.target.value)
                    }
                    aria-label={`Bond number ${numObj.index + 1}`}
                    className={`h-10 w-full text-center text-lg font-semibold tracking-[0.2em] ${
                      isInvalid
                        ? "border-red-400 bg-red-50 text-red-900"
                        : isDuplicate
                          ? "border-yellow-400 bg-yellow-50 text-yellow-900"
                          : doubtful
                            ? "border-orange-400 bg-orange-50 text-orange-900"
                            : "border-gray-300 bg-white text-gray-900"
                    }`}
                  />
                </div>
              );
            })}
        </div>
      )}
    </div>
  );

  return (
    <>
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

      <canvas ref={canvasRef} className="hidden" />

      {!stream && previewNumbers.length > 0 && (
        <div className="mt-4 space-y-3 rounded-lg border border-neutral-300 p-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">Detected Bonds</h4>
            <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium">
              {previewNumbers.length}
            </span>
          </div>
          <div className="max-h-80 overflow-auto">
            {renderDetectedContent()}
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={addingPreview}
              onClick={() => {
                setPreviewNumbers([]);
                previewNumbersRef.current = [];
              }}
            >
              Clear
            </Button>
            <Button
              onClick={handleAddDetectedBonds}
              disabled={addingPreview || validDetectedCount === 0}
              className="flex-1"
            >
              {addingPreview
                ? "Adding..."
                : `Add ${validDetectedCount} Bonds`}
            </Button>
          </div>
        </div>
      )}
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
      <RangeBondDialog
        open={isRangeOpen}
        onOpenChange={setIsRangeOpen}
        existingNumbers={existingNumbers}
        onSave={(numbers) => onAddBond(cardId, numbers)}
        disabled={isLoading}
      />
      </div>

      {stream && (
        <div className="fixed inset-0 z-50 flex h-[100dvh] flex-col gap-2 bg-neutral-950 p-2 text-white sm:gap-3 sm:p-3 md:flex-row md:p-4">
          <section className="flex min-h-0 flex-1 flex-col gap-2">
            <div
              ref={cameraPaneRef}
              className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-black"
            >
              <video
                ref={videoRef}
                className="h-full w-full object-contain"
                autoPlay
                muted
                playsInline
              />

              {cameraFit && (
                <div
                  className="pointer-events-none absolute rounded border-2 border-green-400"
                  style={{
                    left:
                      cameraFit.left +
                      (cameraFit.width * GUIDE_BOX.leftPct) / 100,
                    top:
                      cameraFit.top +
                      (cameraFit.height * GUIDE_BOX.topPct) / 100,
                    width: (cameraFit.width * GUIDE_BOX.widthPct) / 100,
                    height: (cameraFit.height * GUIDE_BOX.heightPct) / 100,
                    boxShadow: "0 0 0 9999px rgba(0,0,0,0.5)",
                  }}
                >
                  <span className="absolute -left-1 -top-1 h-3 w-3 border-l-2 border-t-2 border-green-300" />
                  <span className="absolute -right-1 -top-1 h-3 w-3 border-r-2 border-t-2 border-green-300" />
                  <span className="absolute -bottom-1 -left-1 h-3 w-3 border-b-2 border-l-2 border-green-300" />
                  <span className="absolute -bottom-1 -right-1 h-3 w-3 border-b-2 border-r-2 border-green-300" />
                  <p className="absolute -bottom-5 left-0 w-full whitespace-nowrap text-center text-[10px] font-medium text-green-400 sm:text-xs">
                    Align 7 digits inside box
                  </p>
                </div>
              )}

              <Button
                type="button"
                size="sm"
                onClick={switchCamera}
                disabled={switching}
                className="absolute right-2 top-2 z-10 gap-1.5 rounded-full bg-black/70 text-white hover:bg-black/90"
                aria-label="Switch camera"
              >
                <SwitchCamera className="h-4 w-4" />
                <span className="text-xs">Switch</span>
              </Button>
              <div className="absolute left-2 top-2 z-10 rounded-full bg-black/60 px-2 py-1 text-[11px] text-white/90">
                {facingMode === "environment" ? "Back camera" : "Front camera"}
              </div>
            </div>

            <div className="rounded-lg bg-neutral-900 px-3 py-2 text-center">
              <p
                className={`text-xs font-medium sm:text-sm ${scanStatusClass}`}
                aria-live="polite"
              >
                {scanStatus}
              </p>
            </div>
          </section>

          <aside className="flex max-h-[45dvh] min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-xl bg-white text-black md:max-h-none md:w-[420px] lg:w-[460px]">
            <div className="flex items-center justify-between border-b px-3 py-2">
              <div>
                <h2 className="text-sm font-semibold">Detected Bonds</h2>
                <p className="text-[11px] text-muted-foreground">
                  Camera stays visible while you review.
                </p>
              </div>
              <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium">
                {previewNumbers.length}
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-3">
              {renderDetectedContent()}
            </div>

            <div className="flex gap-2 border-t p-3">
              <Button
                variant="outline"
                onClick={stopCamera}
                className="border-neutral-300"
              >
                Stop
              </Button>
              <Button
                onClick={handleAddDetectedBonds}
                disabled={addingPreview || validDetectedCount === 0}
                className="flex-1"
              >
                {addingPreview
                  ? "Adding..."
                  : `Add ${validDetectedCount} Bonds`}
              </Button>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
