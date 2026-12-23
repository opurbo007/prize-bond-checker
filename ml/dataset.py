import csv
import glob
import json
import os
import re

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from segment import padded_digit_crop, segment_digits

DIGIT_RAW_DIR = "ml/digit_raw"
SYNTH_DIR = "ml/synthetic_raw"
INPUT_SIZE = 40

BANGLA_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"]

FONT_FILES = [
    r"C:\Windows\Fonts\Nirmala.ttf",
    r"C:\Windows\Fonts\NirmalaB.ttf",
    r"C:\Windows\Fonts\NirmalaS.ttf",
    "ml/fonts/NotoSansBengali.ttf",
    "ml/fonts/HindSiliguri-Regular.ttf",
    "ml/fonts/HindSiliguri-Bold.ttf",
    "ml/fonts/BalooDa2.ttf",
    "ml/fonts/NotoSerifBengali.ttf",
]


def natural_key(path: str):
    m = re.search(r"\((\d+)\)", os.path.basename(path))
    return int(m.group(1)) if m else 0


def load_labels():
    rows = []
    with open("train/labels.csv", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            number = row["number"].strip()
            if not number:
                continue
            rows.append(row)
    rows.sort(key=lambda r: natural_key(r["filename"]))
    return rows


def photo_mean_brightness(filename: str) -> float:
    img = Image.open(os.path.join("train", filename)).convert("L")
    return float(np.asarray(img, dtype=np.float32).mean())


def extract_all_raw(force: bool = False):
    os.makedirs(DIGIT_RAW_DIR, exist_ok=True)
    manifest = []
    rows = load_labels()
    for row in rows:
        filename = row["filename"]
        number = row["number"]
        slug = filename.replace(".jpeg", "")
        crop_path = os.path.join("ml", "crops", filename.replace(".jpeg", ".png"))
        gray = cv2.imread(crop_path, 0)
        boxes = segment_digits(gray)
        if boxes is None or len(boxes) != 7:
            raise RuntimeError(f"Segmentation failed for {filename}: {boxes}")
        brightness = photo_mean_brightness(filename)
        for pos, box in enumerate(boxes):
            raw, padded_box = padded_digit_crop(gray, box, pad_ratio=0.30)
            out_path = os.path.join(DIGIT_RAW_DIR, f"{slug}_p{pos}.png")
            if force or not os.path.exists(out_path):
                cv2.imwrite(out_path, raw)
            manifest.append(
                {
                    "filename": filename,
                    "pos": pos,
                    "digit": int(number[pos]),
                    "number": number,
                    "path": out_path,
                    "box": padded_box,
                    "photo_brightness": brightness,
                }
            )
    with open(os.path.join(DIGIT_RAW_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    return manifest


def load_manifest():
    with open(os.path.join(DIGIT_RAW_DIR, "manifest.json"), encoding="utf-8") as f:
        return json.load(f)


def _border_bg(gray: np.ndarray) -> int:
    border = np.concatenate(
        [gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]]
    )
    return int(np.median(border))


def square_canvas(gray: np.ndarray, bg: int | None = None) -> np.ndarray:
    if bg is None:
        bg = _border_bg(gray)
    h, w = gray.shape
    s = max(h, w)
    canvas = np.full((s, s), bg, dtype=np.uint8)
    y0 = (s - h) // 2
    x0 = (s - w) // 2
    canvas[y0 : y0 + h, x0 : x0 + w] = gray
    return canvas


def clahe_48(img_gray: np.ndarray) -> np.ndarray:
    resized = cv2.resize(
        img_gray,
        (INPUT_SIZE, INPUT_SIZE),
        interpolation=cv2.INTER_AREA if img_gray.shape[0] > INPUT_SIZE else cv2.INTER_CUBIC,
    )
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4))
    enhanced = clahe.apply(resized)
    return enhanced.astype(np.float32) / 255.0


def preprocess_raw(raw: np.ndarray) -> np.ndarray:
    return clahe_48(square_canvas(raw))


def _apply_geometry(square: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    s = square.shape[0]
    bg = int(np.median(square))
    big = int(round(s * 1.5))
    canvas = np.full((big, big), bg, dtype=np.uint8)
    off = (big - s) // 2
    canvas[off : off + s, off : off + s] = square

    angle = rng.uniform(-7.0, 7.0)
    scale = rng.uniform(0.90, 1.08)
    shear = rng.uniform(-0.08, 0.08)
    cx = cy = big / 2.0

    use_persp = rng.random() < 0.35
    if use_persp:
        jitter = big * 0.04
        src = np.array(
            [[0, 0], [big - 1, 0], [big - 1, big - 1], [0, big - 1]], dtype=np.float32
        )
        dst = src + rng.uniform(-jitter, jitter, size=(4, 2)).astype(np.float32)
        matrix = cv2.getPerspectiveTransform(src, dst)
        warped = cv2.warpPerspective(
            canvas, matrix, (big, big), flags=cv2.INTER_LINEAR, borderValue=bg
        )
    else:
        rot = cv2.getRotationMatrix2D((cx, cy), angle, scale)
        tx = rng.uniform(-0.05, 0.05) * s
        ty = rng.uniform(-0.05, 0.05) * s
        shear_m = np.array([[1.0, shear, 0.0], [0.0, 1.0, 0.0]], dtype=np.float64)
        rot3 = np.vstack([rot, [0, 0, 1]])
        shear3 = np.vstack([shear_m, [0, 0, 1]])
        center_shift = np.array(
            [[1, 0, tx], [0, 1, ty], [0, 0, 1]], dtype=np.float64
        )
        # shear around center: translate back and forth
        t1 = np.array([[1, 0, -cx], [0, 1, -cy], [0, 0, 1]], dtype=np.float64)
        t2 = np.array([[1, 0, cx], [0, 1, cy], [0, 0, 1]], dtype=np.float64)
        full = center_shift @ t2 @ shear3 @ t1 @ rot3
        warped = cv2.warpAffine(
            canvas,
            full[:2],
            (big, big),
            flags=cv2.INTER_LINEAR,
            borderValue=bg,
        )

    out = warped[off : off + s, off : off + s]
    return out


def _apply_photometric(img: np.ndarray, rng: np.random.Generator, strong=False) -> np.ndarray:
    out = img.astype(np.float32)
    h, w = out.shape
    bg = float(np.median(out))

    # Low contrast
    contrast = rng.uniform(0.45, 1.0) if strong else rng.uniform(0.65, 1.05)
    if rng.random() < 0.75:
        out = (out - bg) * contrast + bg

    # Gamma / darkness
    if rng.random() < (0.65 if strong else 0.5):
        gamma = rng.uniform(0.9, 2.2) if strong else rng.uniform(0.6, 1.6)
        norm = np.clip(out / 255.0, 1e-4, 1.0)
        out = (norm ** gamma) * 255.0

    # Global brightness, biased dark in low-light
    if rng.random() < (0.8 if strong else 0.55):
        factor = rng.uniform(0.35, 0.85) if strong else rng.uniform(0.55, 1.15)
        out = out * factor

    # Directional shadow / lighting gradient
    if rng.random() < (0.65 if strong else 0.4):
        angle = rng.uniform(0, 2 * np.pi)
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        proj = (xx / max(w - 1, 1) - 0.5) * np.cos(angle) + (
            yy / max(h - 1, 1) - 0.5
        ) * np.sin(angle)
        proj = (proj - proj.min()) / (proj.max() - proj.min() + 1e-6)
        strength = rng.uniform(0.25, 0.7) if strong else rng.uniform(0.1, 0.55)
        shadow = 1.0 - strength * proj
        out = out * shadow

    # Blur
    if rng.random() < (0.45 if strong else 0.3):
        k = int(rng.choice([3, 5]))
        sigma = rng.uniform(0.4, 1.2)
        out = cv2.GaussianBlur(out, (k, k), sigma)

    # Noise
    if rng.random() < (0.85 if strong else 0.55):
        sigma = rng.uniform(4, 22) if strong else rng.uniform(2, 14)
        out = out + rng.normal(0, sigma, size=out.shape).astype(np.float32)

    return np.clip(out, 0, 255).astype(np.uint8)


def augment_raw(raw: np.ndarray, rng: np.random.Generator, strong=False) -> np.ndarray:
    sq = square_canvas(raw)
    geo = _apply_geometry(sq, rng)
    photo = _apply_photometric(geo, rng, strong=strong)
    return photo


def augment_tensor(raw: np.ndarray, rng: np.random.Generator, strong=False) -> np.ndarray:
    return clahe_48(augment_raw(raw, rng, strong=strong))


def lowlight_tensor(raw: np.ndarray, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    sq = square_canvas(raw)
    photo = _apply_photometric(sq, rng, strong=True)
    return clahe_48(photo)


def render_synthetic_digit(digit: int, rng: np.random.Generator) -> np.ndarray:
    size = 64
    bg_val = int(rng.integers(120, 235))
    fg_val = int(rng.integers(5, 90))
    img = Image.new("L", (size, size), bg_val)
    draw = ImageDraw.Draw(img)

    font_path = FONT_FILES[int(rng.integers(0, len(FONT_FILES)))]
    weight = "bold" if rng.random() < 0.35 else "normal"
    font = ImageFont.truetype(font_path, int(rng.integers(40, 54)))
    try:
        if weight == "bold":
            draw.text(
                (size // 2, size // 2),
                BANGLA_DIGITS[digit],
                font=font,
                fill=fg_val,
                anchor="mm",
                stroke_width=int(rng.integers(0, 2)),
                stroke_fill=fg_val,
            )
        else:
            draw.text(
                (size // 2, size // 2),
                BANGLA_DIGITS[digit],
                font=font,
                fill=fg_val,
                anchor="mm",
            )
    except Exception:
        draw.text((size // 2, size // 2), BANGLA_DIGITS[digit], font=font, fill=fg_val, anchor="mm")
    arr = np.array(img)
    return arr


def build_synthetic_pool(per_digit: int = 260, per_19: int = 420, seed: int = 1234):
    os.makedirs(SYNTH_DIR, exist_ok=True)
    path = os.path.join(SYNTH_DIR, f"pool_{INPUT_SIZE}.npz")
    if os.path.exists(path):
        data = np.load(path)
        return data["x"], data["y"]
    rng = np.random.default_rng(seed)
    xs, ys = [], []
    for digit in range(10):
        n = per_19 if digit in (1, 9) else per_digit
        for _ in range(n):
            raw = render_synthetic_digit(digit, rng)
            tensor = augment_tensor(raw, rng, strong=(digit in (1, 9) and rng.random() < 0.5))
            xs.append(tensor)
            ys.append(digit)
    x = np.stack(xs).astype(np.float32)
    y = np.array(ys, dtype=np.int64)
    np.savez_compressed(path, x=x, y=y)
    return x, y
