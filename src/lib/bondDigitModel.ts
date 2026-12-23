import { clahe40 } from "./clahe";

export const GUIDE_BOX = {
  leftPct: 20,
  topPct: 45,
  widthPct: 60,
  heightPct: 30,
};

export const DOUBTFUL_THRESHOLD = 0.95;
export const HIGH_CONFIDENCE_THRESHOLD = 0.9;
export const DARK_BRIGHTNESS_THRESHOLD = 75;
export const BLUR_SHARPNESS_THRESHOLD = 12;
export const WORK_WIDTH = 480;
export const DIGIT_SIZE = 40;

export interface DigitResult {
  digit: number;
  confidence: number;
  doubtful: boolean;
  cropDataUrl: string;
}

export interface FrameRecognition {
  status: "ok" | "dark" | "blurry" | "no-number" | "error";
  message: string;
  number?: string;
  digits?: DigitResult[];
  minConfidence?: number;
  lineCropDataUrl?: string;
  brightness?: number;
  sharpness?: number;
}

interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  area: number;
}

interface OrtHandle {
  ort: typeof import("onnxruntime-web");
  session: import("onnxruntime-web").InferenceSession;
}

let modelPromise: Promise<OrtHandle> | null = null;

async function getModel(): Promise<OrtHandle> {
  if (!modelPromise) {
    modelPromise = (async () => {
      const ort = await import("onnxruntime-web");
      ort.env.wasm.wasmPaths =
        "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
      ort.env.wasm.numThreads = 1;
      const session = await ort.InferenceSession.create(
        "/models/bond_digit_cnn.onnx",
        { executionProviders: ["wasm"] },
      );
      return { ort, session };
    })().catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

export async function preloadDigitModel(): Promise<void> {
  await getModel();
}

function imageDataToGray(imageData: Uint8ClampedArray, count: number): Uint8Array {
  const gray = new Uint8Array(count);
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    gray[i] = Math.round(
      0.299 * imageData[p] + 0.587 * imageData[p + 1] + 0.114 * imageData[p + 2],
    );
  }
  return gray;
}

function makeGrayFromCanvas(source: HTMLCanvasElement): GrayImage {
  const workW = WORK_WIDTH;
  const workH = Math.max(
    1,
    Math.round((source.height / Math.max(1, source.width)) * workW),
  );
  const work = document.createElement("canvas");
  work.width = workW;
  work.height = workH;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return { data: new Uint8Array(0), width: 0, height: 0 };
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, workW, workH);
  const imageData = ctx.getImageData(0, 0, workW, workH).data;
  return {
    data: imageDataToGray(imageData, workW * workH),
    width: workW,
    height: workH,
  };
}

function makeFullResGray(source: HTMLCanvasElement): GrayImage {
  const ctx = source.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { data: new Uint8Array(0), width: 0, height: 0 };
  const imageData = ctx.getImageData(0, 0, source.width, source.height).data;
  return {
    data: imageDataToGray(imageData, source.width * source.height),
    width: source.width,
    height: source.height,
  };
}

function blur3(src: Uint8Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const l = src[row + Math.max(0, x - 1)];
      const c = src[row + x];
      const r = src[row + Math.min(w - 1, x + 1)];
      tmp[row + x] = (l + 2 * c + r) / 4;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = Math.max(0, y - 1) * w;
    const mid = y * w;
    const down = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      out[mid + x] = (tmp[up + x] + 2 * tmp[mid + x] + tmp[down + x]) / 4;
    }
  }
  return out;
}

function laplacianVariance(gray: Uint8Array, w: number, h: number): number {
  if (w < 3 || h < 3) return 0;
  const blurred = blur3(gray, w, h);
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap =
        4 * blurred[i] -
        blurred[i - 1] -
        blurred[i + 1] -
        blurred[i - w] -
        blurred[i + w];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

function boxBlurDifference(gray: Uint8Array, w: number, h: number): Uint8Array {
  const integral = new Int32Array((w + 1) * (h + 1));
  const stride = w + 1;
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const row = y * w;
    const prev = y * stride;
    const cur = (y + 1) * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[row + x];
      integral[cur + x + 1] = integral[prev + x + 1] + rowSum;
    }
  }

  const diff = new Uint8Array(w * h);
  const radius = 7;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      const area = (y1 - y0 + 1) * (x1 - x0 + 1);
      const bg = sum / area;
      const d = Math.round(bg - gray[y * w + x]);
      diff[y * w + x] = d > 0 ? (d > 255 ? 255 : d) : 0;
    }
  }
  return diff;
}

function connectedGlyphBoxes(
  diff: Uint8Array,
  w: number,
  h: number,
  t: number,
  relaxed: boolean,
): Box[] {
  const visited = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const boxes: Box[] = [];

  for (let start = 0; start < diff.length; start++) {
    if (visited[start] || diff[start] <= t) continue;
    let top = 0;
    stack[top++] = start;
    visited[start] = 1;
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    let area = 0;

    while (top > 0) {
      const idx = stack[--top];
      const y = Math.floor(idx / w);
      const x = idx - y * w;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const xStart = Math.max(0, x - 1);
      const xEnd = Math.min(w - 1, x + 1);
      const yStart = Math.max(0, y - 1);
      const yEnd = Math.min(h - 1, y + 1);
      for (let ny = yStart; ny <= yEnd; ny++) {
        const row = ny * w;
        for (let nx = xStart; nx <= xEnd; nx++) {
          const ni = row + nx;
          if (!visited[ni] && diff[ni] > t) {
            visited[ni] = 1;
            stack[top++] = ni;
          }
        }
      }
    }

    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    if (relaxed) {
      if (ch >= 4 && area >= 8 && cw >= 2 && cw <= 60 && ch <= 90) {
        boxes.push({ x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1, area });
      }
    } else if (ch >= 8 && area >= 25 && cw >= 4 && cw <= 60 && ch <= 90) {
      boxes.push({ x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1, area });
    }
  }
  return boxes;
}

function mergeBoxes(input: Box[]): Box[] {
  let boxes = input.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const used = new Uint8Array(boxes.length);
    const next: Box[] = [];
    for (let i = 0; i < boxes.length; i++) {
      if (used[i]) continue;
      let x0 = boxes[i].x0;
      let y0 = boxes[i].y0;
      let x1 = boxes[i].x1;
      let y1 = boxes[i].y1;
      let area = boxes[i].area;
      let merged = true;
      while (merged) {
        merged = false;
        for (let j = i + 1; j < boxes.length; j++) {
          if (used[j]) continue;
          const a = boxes[j];
          const xOverlap = Math.min(x1, a.x1) - Math.max(x0, a.x0);
          const yOverlap = Math.min(y1, a.y1) - Math.max(y0, a.y0);
          const hMin = Math.min(y1 - y0, a.y1 - a.y0);
          const wMin = Math.min(x1 - x0, a.x1 - a.x0);
          const gap = Math.max(a.x0 - x1, x0 - a.x1);
          const vGap = Math.max(a.y0 - y1, y0 - a.y1);
          const near = gap <= 3 || xOverlap > 0;
          const stacked = xOverlap > 0.5 * wMin && vGap <= 6;
          if ((near && yOverlap > 0.25 * hMin) || stacked) {
            x0 = Math.min(x0, a.x0);
            y0 = Math.min(y0, a.y0);
            x1 = Math.max(x1, a.x1);
            y1 = Math.max(y1, a.y1);
            area += a.area;
            used[j] = 1;
            merged = true;
            changed = true;
          }
        }
      }
      used[i] = 1;
      next.push({ x0, y0, x1, y1, area });
    }
    boxes = next;
  }
  return boxes;
}

function lineGroups(glyphs: Box[]): Box[][] {
  const n = glyphs.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (a: number): number => {
    let x = a;
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = glyphs[i];
      const b = glyphs[j];
      const hMin = Math.min(a.y1 - a.y0, b.y1 - b.y0);
      const yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const gap = Math.max(b.x0 - a.x1, a.x0 - b.x1);
      if (yOverlap > 0.35 * hMin && gap < 70) union(i, j);
    }
  }

  const groups = new Map<number, Box[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const arr = groups.get(r) ?? [];
    arr.push(glyphs[i]);
    groups.set(r, arr);
  }
  return Array.from(groups.values()).map((g) => g.slice().sort((a, b) => a.x0 - b.x0));
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function segmentDigits(
  gray: Uint8Array,
  w: number,
  h: number,
  relaxed = false,
): Box[] | null {
  const diff = boxBlurDifference(gray, w, h);
  let best: { score: number; boxes: Box[] } | null = null;
  const thresholds = relaxed ? [15, 20, 30, 40, 50] : [15, 30, 40, 50];

  for (const t of thresholds) {
    const raw = connectedGlyphBoxes(diff, w, h, t, relaxed);
    const merged = mergeBoxes(raw).filter(
      (b) =>
        b.y1 - b.y0 >= (relaxed ? 4 : 10) &&
        b.x1 - b.x0 >= (relaxed ? 2 : 5) &&
        b.x1 - b.x0 <= 55 &&
        b.y1 - b.y0 <= 90,
    );
    for (const group of lineGroups(merged)) {
      if (group.length < 7 || (relaxed && group.length > 14)) continue;
      const window = group.slice(-7);
      const hs = window.map((b) => b.y1 - b.y0);
      const ws = window.map((b) => b.x1 - b.x0);
      const medH = median(hs);
      if (relaxed) {
        if (medH < 5 || medH > 75) continue;
        if (Math.min(...hs) < 0.45 * medH || Math.max(...hs) > 1.8 * medH) continue;
        if (Math.min(...ws) < 2 || Math.max(...ws) > 45) continue;
      } else {
        if (medH < 14 || medH > 75) continue;
        const minH = Math.min(...hs);
        const maxH = Math.max(...hs);
        if (minH < 0.55 * medH || maxH > 1.65 * medH) continue;
        if (Math.min(...ws) < 7 || Math.max(...ws) > 45) continue;
      }
      const gaps: number[] = [];
      for (let i = 0; i < 6; i++) gaps.push(window[i + 1].x0 - window[i].x1);
      if (Math.min(...gaps) < -6 || Math.max(...gaps) > 55) continue;
      const totalW =
        Math.max(...window.map((b) => b.x1)) - Math.min(...window.map((b) => b.x0));
      const minTotalW = relaxed ? 60 : 130;
      if (totalW < minTotalW || totalW > 560) continue;

      const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
      const std = (arr: number[]) => {
        const m = mean(arr);
        return Math.sqrt(mean(arr.map((v) => (v - m) ** 2)));
      };
      const heightCv = std(hs) / (mean(hs) + 1e-6);
      const widthCv = std(ws) / (mean(ws) + 1e-6);
      const gapCv =
        std(gaps) / (mean(gaps.map((g) => Math.max(g, 1))) + 1e-6);
      const score =
        heightCv * 3.0 +
        widthCv * 1.2 +
        gapCv * 0.5 +
        Math.abs(group.length - 9) * 0.05;
      if (!best || score < best.score) best = { score, boxes: window };
    }
  }
  return best ? best.boxes : null;
}

function paddedDigitCrop(
  gray: Uint8Array,
  width: number,
  height: number,
  box: Box,
): GrayImage {
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  const px = Math.max(3, Math.round(bw * 0.18));
  const py = Math.max(4, Math.round(bh * 0.3));
  const x0 = Math.max(0, box.x0 - px);
  const y0 = Math.max(0, box.y0 - py);
  const x1 = Math.min(width, box.x1 + px);
  const y1 = Math.min(height, box.y1 + py);
  const outW = x1 - x0;
  const outH = y1 - y0;
  const out = new Uint8Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    const srcRow = (y0 + y) * width + x0;
    out.set(gray.subarray(srcRow, srcRow + outW), y * outW);
  }
  return { data: out, width: outW, height: outH };
}

function resizeGrayBilinear(
  src: Uint8Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Uint8Array {
  const out = new Uint8Array(dw * dh);
  const scaleX = sw / dw;
  const scaleY = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dw; x++) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const v00 = src[y0 * sw + x0];
      const v01 = src[y0 * sw + x1];
      const v10 = src[y1 * sw + x0];
      const v11 = src[y1 * sw + x1];
      const top = v00 * (1 - fx) + v01 * fx;
      const bottom = v10 * (1 - fx) + v11 * fx;
      out[y * dw + x] = Math.round(top * (1 - fy) + bottom * fy);
    }
  }
  return out;
}

function preprocessDigitTo40(raw: GrayImage): Uint8Array {
  const { data, width, height } = raw;
  const border: number[] = [];
  for (let x = 0; x < width; x++) {
    border.push(data[x], data[(height - 1) * width + x]);
  }
  for (let y = 0; y < height; y++) {
    border.push(data[y * width], data[y * width + width - 1]);
  }
  border.sort((a, b) => a - b);
  const bg = border[Math.floor(border.length / 2)] ?? 200;
  const s = Math.max(width, height);
  const square = new Uint8Array(s * s);
  square.fill(bg);
  const offY = Math.floor((s - height) / 2);
  const offX = Math.floor((s - width) / 2);
  for (let y = 0; y < height; y++) {
    square.set(data.subarray(y * width, y * width + width), (offY + y) * s + offX);
  }
  const resized = resizeGrayBilinear(square, s, s, DIGIT_SIZE, DIGIT_SIZE);
  return clahe40(resized);
}

function grayToDataUrl(
  gray: Uint8Array,
  width: number,
  height: number,
  scale = 1,
): string {
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = width;
  srcCanvas.height = height;
  const sctx = srcCanvas.getContext("2d");
  if (!sctx) return "";
  const imageData = sctx.createImageData(width, height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const v = gray[i];
    imageData.data[p] = v;
    imageData.data[p + 1] = v;
    imageData.data[p + 2] = v;
    imageData.data[p + 3] = 255;
  }
  sctx.putImageData(imageData, 0, 0);
  if (scale === 1) return srcCanvas.toDataURL("image/png");
  const out = document.createElement("canvas");
  out.width = Math.round(width * scale);
  out.height = Math.round(height * scale);
  const octx = out.getContext("2d");
  if (!octx) return srcCanvas.toDataURL("image/png");
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = "high";
  octx.drawImage(srcCanvas, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

function canvasPreviewDataUrl(source: HTMLCanvasElement): string {
  const maxW = 360;
  if (source.width <= 0 || source.height <= 0) return "";
  const scale = Math.min(1, maxW / source.width);
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(source.width * scale));
  out.height = Math.max(1, Math.round(source.height * scale));
  const ctx = out.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(source, 0, 0, out.width, out.height);
  return out.toDataURL("image/jpeg", 0.8);
}

function tightSharpness(
  gray: Uint8Array,
  w: number,
  h: number,
  boxes: Box[],
): number {
  const x0 = Math.max(0, Math.min(...boxes.map((b) => b.x0)) - 16);
  const y0 = Math.max(0, Math.min(...boxes.map((b) => b.y0)) - 16);
  const x1 = Math.min(w, Math.max(...boxes.map((b) => b.x1)) + 16);
  const y1 = Math.min(h, Math.max(...boxes.map((b) => b.y1)) + 16);
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw < 3 || bh < 3) return 0;
  const sub = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    const srcRow = (y0 + y) * w + x0;
    sub.set(gray.subarray(srcRow, srcRow + bw), y * bw);
  }
  return laplacianVariance(sub, bw, bh);
}

function softmax(logits: Float32Array, offset: number): { digit: number; confidence: number } {
  let max = -Infinity;
  for (let i = 0; i < 10; i++) {
    const v = logits[offset + i];
    if (v > max) max = v;
  }
  let sum = 0;
  let bestIdx = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < 10; i++) {
    const e = Math.exp(logits[offset + i] - max);
    sum += e;
    if (e > bestVal) {
      bestVal = e;
      bestIdx = i;
    }
  }
  return { digit: bestIdx, confidence: bestVal / sum };
}

export async function recognizeBondFrame(
  sourceCanvas: HTMLCanvasElement,
): Promise<FrameRecognition> {
  try {
    if (sourceCanvas.width < 40 || sourceCanvas.height < 20) {
      return {
        status: "no-number",
        message: "Align all 7 digits inside the guide box",
      };
    }

    const grayImage = makeGrayFromCanvas(sourceCanvas);
    if (grayImage.width === 0 || grayImage.height === 0) {
      return { status: "error", message: "Camera frame unavailable" };
    }
    const { data: gray, width: w, height: h } = grayImage;

    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const brightness = sum / gray.length;

    if (brightness < DARK_BRIGHTNESS_THRESHOLD) {
      return {
        status: "dark",
        message: "Too dark — move to brighter light",
        brightness,
        sharpness: 0,
      };
    }

    let boxes = segmentDigits(gray, w, h, false);
    if (!boxes) boxes = segmentDigits(gray, w, h, true);
    if (!boxes || boxes.length !== 7) {
      const sharpness = laplacianVariance(gray, w, h);
      if (sharpness < 5) {
        return {
          status: "blurry",
          message: "Too blurry — hold steady and focus",
          brightness,
          sharpness,
        };
      }
      return {
        status: "no-number",
        message: "Align all 7 digits inside the guide box",
        brightness,
        sharpness,
      };
    }

    const sharpness = tightSharpness(gray, w, h, boxes);
    if (sharpness < BLUR_SHARPNESS_THRESHOLD) {
      return {
        status: "blurry",
        message: "Too blurry — hold steady and focus",
        brightness,
        sharpness,
      };
    }

    const fullGray = makeFullResGray(sourceCanvas);
    const scaleX = fullGray.width > 0 ? fullGray.width / w : 1;
    const scaleY = fullGray.height > 0 ? fullGray.height / h : 1;

    const tensors: Float32Array[] = [];
    const digitCrops: string[] = [];
    for (const box of boxes) {
      const sbox: Box = {
        x0: Math.max(0, Math.min(fullGray.width - 1, Math.round(box.x0 * scaleX))),
        y0: Math.max(0, Math.min(fullGray.height - 1, Math.round(box.y0 * scaleY))),
        x1: Math.max(1, Math.min(fullGray.width, Math.round(box.x1 * scaleX))),
        y1: Math.max(1, Math.min(fullGray.height, Math.round(box.y1 * scaleY))),
        area: box.area,
      };
      const raw =
        fullGray.width > 0 && sbox.x1 - sbox.x0 >= 3 && sbox.y1 - sbox.y0 >= 5
          ? paddedDigitCrop(fullGray.data, fullGray.width, fullGray.height, sbox)
          : paddedDigitCrop(gray, w, h, box);
      const processed = preprocessDigitTo40(raw);
      const tensor = new Float32Array(DIGIT_SIZE * DIGIT_SIZE);
      for (let i = 0; i < processed.length; i++) {
        tensor[i] = processed[i] / 255;
      }
      tensors.push(tensor);
      const previewScale = Math.max(
        1,
        Math.min(4, 84 / Math.max(1, raw.width, raw.height)),
      );
      digitCrops.push(
        grayToDataUrl(raw.data, raw.width, raw.height, previewScale),
      );
    }

    const input = new Float32Array(7 * DIGIT_SIZE * DIGIT_SIZE);
    for (let i = 0; i < 7; i++) input.set(tensors[i], i * DIGIT_SIZE * DIGIT_SIZE);

    const { ort, session } = await getModel();
    const tensor = new ort.Tensor("float32", input, [
      7,
      1,
      DIGIT_SIZE,
      DIGIT_SIZE,
    ]);
    const outputs = await session.run({ input: tensor });
    const logitsTensor = outputs.logits ?? outputs[session.outputNames[0]];
    const logits = logitsTensor.data as Float32Array;

    const digits: DigitResult[] = [];
    for (let i = 0; i < 7; i++) {
      const { digit, confidence } = softmax(logits, i * 10);
      digits.push({
        digit,
        confidence,
        doubtful: confidence < DOUBTFUL_THRESHOLD,
        cropDataUrl: digitCrops[i],
      });
    }

    const number = digits.map((d) => d.digit).join("");
    const minConfidence = Math.min(...digits.map((d) => d.confidence));

    return {
      status: "ok",
      message:
        minConfidence >= HIGH_CONFIDENCE_THRESHOLD
          ? `Reading ${number}`
          : "Unclear result — hold steady",
      number,
      digits,
      minConfidence,
      lineCropDataUrl: canvasPreviewDataUrl(sourceCanvas),
      brightness,
      sharpness,
    };
  } catch (err) {
    console.error("Bond digit recognition failed", err);
    return {
      status: "error",
      message: "Recognition error — try again",
    };
  }
}
