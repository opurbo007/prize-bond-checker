import json
import os

import cv2
import numpy as np


def _merge_boxes(boxes):
    changed = True
    while changed:
        changed = False
        out = []
        used = [False] * len(boxes)
        for i in range(len(boxes)):
            if used[i]:
                continue
            x0, y0, x1, y1, area = boxes[i]
            merged = True
            while merged:
                merged = False
                for j in range(i + 1, len(boxes)):
                    if used[j]:
                        continue
                    a0, b0, a1, b1, aarea = boxes[j]
                    x_overlap = min(x1, a1) - max(x0, a0)
                    y_overlap = min(y1, b1) - max(y0, b0)
                    h_min = min(y1 - y0, b1 - b0)
                    w_min = min(x1 - x0, a1 - a0)
                    gap = max(a0 - x1, x0 - a1)
                    vgap = max(b0 - y1, y0 - b1)
                    near = gap <= 2 or x_overlap > 0
                    stacked = x_overlap > 0.5 * w_min and vgap <= 6
                    if (near and y_overlap > 0.25 * h_min) or stacked:
                        x0, y0 = min(x0, a0), min(y0, b0)
                        x1, y1 = max(x1, a1), max(y1, b1)
                        area += aarea
                        used[j] = True
                        merged = True
                        changed = True
            used[i] = True
            out.append((x0, y0, x1, y1, area))
        boxes = out
    return boxes


def _line_groups(glyphs):
    n = len(glyphs)
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for i in range(n):
        xi0, yi0, xi1, yi1, _ = glyphs[i]
        for j in range(i + 1, n):
            xj0, yj0, xj1, yj1, _ = glyphs[j]
            hmin = min(yi1 - yi0, yj1 - yj0)
            y_overlap = min(yi1, yj1) - max(yi0, yj0)
            gap = max(xj0 - xi1, xi0 - xj1)
            if y_overlap > 0.35 * hmin and gap < 70:
                union(i, j)

    groups = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(glyphs[i])
    return [sorted(g, key=lambda b: b[0]) for g in groups.values()]


def _candidates_for_threshold(gray, t):
    bg = cv2.medianBlur(gray, 17)
    diff = cv2.subtract(bg, gray)
    diff = cv2.GaussianBlur(diff, (3, 3), 0)
    binary = cv2.threshold(diff, t, 255, cv2.THRESH_BINARY)[1]
    binary = cv2.morphologyEx(
        binary, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    )
    num, _labels, stats, _cent = cv2.connectedComponentsWithStats(binary, 8)
    h, w = gray.shape
    boxes = []
    for i in range(1, num):
        x, y, cw, ch, area = stats[i]
        if ch >= 8 and area >= 25 and 4 <= cw <= 60 and ch <= 90:
            boxes.append([int(x), int(y), int(x + cw), int(y + ch), int(area)])

    glyphs = _merge_boxes(boxes)
    glyphs = [
        g
        for g in glyphs
        if (g[3] - g[1]) >= 10
        and (g[2] - g[0]) >= 5
        and (g[2] - g[0]) <= 55
        and (g[3] - g[1]) <= 90
    ]

    scored = []
    for group in _line_groups(glyphs):
        if len(group) < 7:
            continue
        # Try the rightmost 7 glyphs in the line
        window = group[-7:]
        hs = [b[3] - b[1] for b in window]
        ws = [b[2] - b[0] for b in window]
        med_h = float(np.median(hs))
        if not (14 <= med_h <= 75):
            continue
        if min(hs) < 0.55 * med_h or max(hs) > 1.65 * med_h:
            continue
        if min(ws) < 7 or max(ws) > 45:
            continue
        gaps = [window[i + 1][0] - window[i][2] for i in range(6)]
        if min(gaps) < -6 or max(gaps) > 55:
            continue
        x0 = min(b[0] for b in window)
        x1 = max(b[2] for b in window)
        total_w = x1 - x0
        if not (130 <= total_w <= 560):
            continue
        height_cv = float(np.std(hs) / (np.mean(hs) + 1e-6))
        width_cv = float(np.std(ws) / (np.mean(ws) + 1e-6))
        gap_cv = float(np.std(gaps) / (np.mean([max(g, 1) for g in gaps]) + 1e-6))
        # Prefer lines with more total glyphs (letters + digits) and consistent digits
        score = height_cv * 3.0 + width_cv * 1.2 + gap_cv * 0.5
        score += abs(len(group) - 9) * 0.05
        scored.append((score, window, len(group)))
    return scored


def segment_digits(gray, debug=False):
    best = None
    for t in (25, 30, 35, 40, 45, 50):
        for score, window, total_glyphs in _candidates_for_threshold(gray, t):
            if best is None or score < best[0]:
                best = (score, window, t, total_glyphs)
    if best is None:
        return None
    _score, window, t, total_glyphs = best
    result = [
        [int(b[0]), int(b[1]), int(b[2] - b[0]), int(b[3] - b[1])] for b in window
    ]
    if debug:
        return result, {"threshold": t, "total_glyphs": total_glyphs, "score": best[0]}
    return result


def padded_digit_crop(gray, box, pad_ratio=0.28):
    x, y, w, h = box
    H, W = gray.shape
    px = max(3, int(round(w * 0.18)))
    py = max(4, int(round(h * pad_ratio)))
    x0 = max(0, x - px)
    y0 = max(0, y - py)
    x1 = min(W, x + w + px)
    y1 = min(H, y + h + py)
    return gray[y0:y1, x0:x1], [x0, y0, x1 - x0, y1 - y0]


if __name__ == "__main__":
    import csv
    import re

    rows = list(csv.DictReader(open("train/labels.csv", encoding="utf-8")))
    rows.sort(key=lambda r: int(re.search(r"\((\d+)\)", r["filename"]).group(1)))
    bad = []
    for row in rows:
        name = row["filename"]
        crop_path = os.path.join("ml", "crops", name.replace(".jpeg", ".png"))
        gray = cv2.imread(crop_path, 0)
        result = segment_digits(gray, debug=True)
        if result is None:
            bad.append((name, "no-segment"))
            print(name, "NO SEGMENT")
            continue
        boxes, info = result
        hs = [b[3] for b in boxes]
        ws = [b[2] for b in boxes]
        print(name, info, "h", hs, "w", ws)
        if len(boxes) != 7:
            bad.append((name, len(boxes)))
    print("BAD:", bad)
