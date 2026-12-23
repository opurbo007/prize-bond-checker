import csv
import json
import os
import re

import easyocr
import numpy as np
from PIL import Image

CROPS_DIR = "ml/crops"
BANGLA = "০১২৩৪৫৬৭৮৯"
TO_EN = str.maketrans(BANGLA, "0123456789")


def natural_key(path: str):
    m = re.search(r"\((\d+)\)", os.path.basename(path))
    return int(m.group(1)) if m else 0


def load_upright_pil(path: str):
    img = Image.open(path).convert("RGB")
    if img.width > img.height and img.width >= 500:
        img = img.rotate(90, expand=True)
    return img


def main():
    os.makedirs(CROPS_DIR, exist_ok=True)
    with open("train/labels.csv", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    rows.sort(key=lambda r: natural_key(r["filename"]))

    reader = easyocr.Reader(["bn", "en"], gpu=False, verbose=False)
    boxes = {}

    for row in rows:
        name = row["filename"]
        img = load_upright_pil(os.path.join("train", name))
        result = reader.readtext(np.array(img), detail=1)

        best = None
        for box, text, conf in result:
            digits = re.sub(r"[^0-9০-৯]", "", text).translate(TO_EN)
            if len(digits) < 5:
                continue
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            bw, bh = max(xs) - min(xs), max(ys) - min(ys)
            if bw < 80 or bw < bh * 1.5:
                continue
            score = (len(digits), float(conf))
            if best is None or score > best[0]:
                best = (score, box, text)

        if best is None:
            print(f"{name}: NO LINE FOUND, using full image", flush=True)
            crop = img
            boxes[name] = [0, 0, img.width, img.height]
        else:
            _score, box, text = best
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            x0, x1 = int(min(xs)), int(max(xs))
            y0, y1 = int(min(ys)), int(max(ys))
            pad_x = max(12, int((x1 - x0) * 0.04))
            pad_y = max(10, int((y1 - y0) * 0.25))
            x0 = max(0, x0 - pad_x)
            y0 = max(0, y0 - pad_y)
            x1 = min(img.width, x1 + pad_x)
            y1 = min(img.height, y1 + pad_y)
            crop = img.crop((x0, y0, x1, y1))
            boxes[name] = [x0, y0, x1 - x0, y1 - y0]
            print(f"{name}: {boxes[name]} from {text!r}", flush=True)

        out_path = os.path.join(CROPS_DIR, name.replace(".jpeg", ".png"))
        crop.save(out_path)

    with open(os.path.join(CROPS_DIR, "boxes.json"), "w", encoding="utf-8") as f:
        json.dump(boxes, f, indent=2)
    print("Done")


if __name__ == "__main__":
    main()
