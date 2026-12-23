import csv
import glob
import os
import re

import easyocr
import numpy as np
from PIL import Image

BANGLA = "০১২৩৪৫৬৭৮৯"
TO_EN = str.maketrans(BANGLA, "0123456789")


def natural_key(path: str):
    m = re.search(r"\((\d+)\)", os.path.basename(path))
    return int(m.group(1)) if m else 0


def extract_candidates(result):
    cands = []
    for box, text, conf in result:
        digits = re.sub(r"[^0-9০-৯]", "", text).translate(TO_EN)
        if len(digits) < 7:
            continue
        digits = digits[-7:] if len(digits) > 7 else digits
        cands.append((float(conf), digits, text))
    return cands


def read_best(reader, path: str):
    img = Image.open(path).convert("RGB")
    w, h = img.size
    rotate_first = w > h and w >= 500
    angles = [90, 0] if rotate_first else ([0, 90] if w > h else [0])

    best = None
    for angle in angles:
        frame = img if angle == 0 else img.rotate(angle, expand=True)
        arr = np.array(frame)
        cands = extract_candidates(reader.readtext(arr, detail=1))
        if cands:
            cand = max(cands, key=lambda c: c[0])
            if best is None or cand[0] > best[0]:
                best = (cand[0], cand[1], cand[2], angle)
        if best is not None:
            break
    return best


def main():
    files = sorted(
        glob.glob("train/*.jpeg") + glob.glob("train/*.jpg"), key=natural_key
    )
    existing = {}
    if os.path.exists("train/labels.csv"):
        with open("train/labels.csv", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                if row.get("number"):
                    existing[row["filename"]] = row["number"]

    reader = easyocr.Reader(["bn", "en"], gpu=False, verbose=False)

    with open("train/labels.csv", "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["filename", "number"])
        f.flush()
        for path in files:
            name = os.path.basename(path)
            if name in existing:
                writer.writerow([name, existing[name]])
                f.flush()
                print(f"{name}: {existing[name]} (cached)", flush=True)
                continue
            best = read_best(reader, path)
            if best is None:
                writer.writerow([name, ""])
                f.flush()
                print(f"{name}: NO READ", flush=True)
            else:
                conf, digits, raw, angle = best
                writer.writerow([name, digits])
                f.flush()
                print(
                    f"{name}: {digits}  conf={conf:.2f}  rot={angle}  raw={raw!r}",
                    flush=True,
                )

    print("\nDone writing train/labels.csv")


if __name__ == "__main__":
    main()
