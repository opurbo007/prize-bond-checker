import json
import os
import sys
import time
from collections import Counter, defaultdict

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(__file__))
from dataset import (  # noqa: E402
    INPUT_SIZE,
    augment_tensor,
    build_synthetic_pool,
    clahe_48,
    load_manifest,
    lowlight_tensor,
    preprocess_raw,
)

SEED = 42
EPOCHS = 14
BATCH_SIZE = 128
COPIES = {d: 8 for d in range(10)}
COPIES.update({1: 20, 9: 20, 3: 24, 5: 14, 6: 14})
MISTAKE_DIR = "ml/eval_mistakes"


class DigitCNN(nn.Module):
    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 16, 3, padding=1, bias=False),
            nn.BatchNorm2d(16),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),
            nn.Conv2d(16, 32, 3, padding=1, bias=False),
            nn.BatchNorm2d(32),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),
            nn.Conv2d(32, 64, 3, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),
            nn.Conv2d(64, 64, 3, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.AdaptiveAvgPool2d(2),
            nn.Flatten(),
            nn.Dropout(0.15),
            nn.Linear(64 * 4, 10),
        )

    def forward(self, x):
        return self.features(x)


def make_folds(manifest, n_folds=5):
    groups = defaultdict(list)
    for item in manifest:
        groups[item["number"]].append(item)
    total = np.zeros(10, dtype=np.float64)
    group_counts = {}
    for key, items in groups.items():
        c = np.zeros(10, dtype=np.float64)
        for item in items:
            c[item["digit"]] += 1
        group_counts[key] = c
        total += c

    target = total / n_folds
    fold_counts = [np.zeros(10, dtype=np.float64) for _ in range(n_folds)]
    folds = [[] for _ in range(n_folds)]
    order = sorted(
        groups.keys(), key=lambda k: (-group_counts[k].sum(), k)
    )
    for key in order:
        gc = group_counts[key]
        best_f = None
        best_cost = None
        for f in range(n_folds):
            before = fold_counts[f]
            after = before + gc
            cost = float(
                np.sum((after - target) ** 2) - np.sum((before - target) ** 2)
            )
            if best_cost is None or cost < best_cost:
                best_cost = cost
                best_f = f
        fold_counts[best_f] += gc
        folds[best_f].append(key)
    photo_to_fold = {}
    for f, keys in enumerate(folds):
        for key in keys:
            for item in groups[key]:
                photo_to_fold[item["filename"]] = f
    return folds, photo_to_fold


def build_training_tensors(manifest, train_photos, seed):
    rng = np.random.default_rng(seed)
    xs, ys = [], []
    for item in manifest:
        if item["filename"] not in train_photos:
            continue
        d = item["digit"]
        raw = cv2.imread(item["path"], 0)
        n = COPIES[d]
        for k in range(n):
            strong = rng.random() < 0.3
            if d in (1, 9) and rng.random() < 0.45:
                strong = True
            xs.append(augment_tensor(raw, rng, strong=strong))
            ys.append(d)
    synth_x, synth_y = build_synthetic_pool(per_digit=180, per_19=320)
    xs.extend(list(synth_x))
    ys.extend(list(synth_y))
    X = np.stack(xs).astype(np.float32)[:, None, :, :]
    y = np.array(ys, dtype=np.int64)
    return X, y


def train_model(X, y, seed, epochs=EPOCHS):
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    model = DigitCNN()
    counts = np.bincount(y, minlength=10).astype(np.float64)
    weights = (counts.sum() / (10.0 * np.maximum(counts, 1.0))) ** 0.5
    weights = weights / weights.mean()
    criterion = nn.CrossEntropyLoss(
        weight=torch.tensor(weights, dtype=torch.float32), label_smoothing=0.03
    )
    optimizer = torch.optim.AdamW(model.parameters(), lr=1.5e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)
    n = len(y)
    model.train()
    for epoch in range(epochs):
        perm = rng.permutation(n)
        total_loss = 0.0
        for start in range(0, n, BATCH_SIZE):
            idx = perm[start : start + BATCH_SIZE]
            xb = torch.from_numpy(X[idx])
            yb = torch.from_numpy(y[idx])
            optimizer.zero_grad()
            logits = model(xb)
            loss = criterion(logits, yb)
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item()) * len(idx)
        scheduler.step()
        if (epoch + 1) % 4 == 0 or epoch == epochs - 1:
            print(
                f"    epoch {epoch + 1}/{epochs} loss={total_loss / n:.4f}",
                flush=True,
            )
    model.eval()
    return model


def predict_probs(model, tensors):
    model.eval()
    out = []
    with torch.no_grad():
        for start in range(0, len(tensors), 256):
            xb = torch.from_numpy(tensors[start : start + 256])
            probs = F.softmax(model(xb), dim=1).numpy()
            out.append(probs)
    return np.concatenate(out, axis=0) if out else np.zeros((0, 10), np.float32)


def save_mistake_crop(path, raw):
    up = cv2.resize(raw, None, fx=4, fy=4, interpolation=cv2.INTER_CUBIC)
    cv2.imwrite(path, up)


def main():
    torch.set_num_threads(4)
    os.makedirs(MISTAKE_DIR, exist_ok=True)
    manifest = load_manifest()
    print(f"Real digit samples: {len(manifest)}")
    digit_counts = Counter(item["digit"] for item in manifest)
    print("Real samples per digit:", {d: digit_counts[d] for d in range(10)})

    folds, photo_to_fold = make_folds(manifest, 5)
    for f in range(5):
        photos = sorted(
            {item["filename"] for item in manifest if photo_to_fold[item["filename"]] == f}
        )
        c = Counter(
            item["digit"]
            for item in manifest
            if photo_to_fold[item["filename"]] == f
        )
        print(f"Fold {f}: {len(photos)} photos, digits={sum(c.values())}, counts={dict(sorted(c.items()))}")

    clean_digit_correct = np.zeros(10, dtype=np.int64)
    clean_digit_total = np.zeros(10, dtype=np.int64)
    ll_digit_correct = np.zeros(10, dtype=np.int64)
    ll_digit_total = np.zeros(10, dtype=np.int64)
    dark_digit_correct = np.zeros(10, dtype=np.int64)
    dark_digit_total = np.zeros(10, dtype=np.int64)
    clean_confusion = np.zeros((10, 10), dtype=np.int64)
    ll_confusion = np.zeros((10, 10), dtype=np.int64)

    clean_7_total = 0
    clean_7_correct = 0
    ll_7_total = 0
    ll_7_correct = 0
    dark_7_total = 0
    dark_7_correct = 0

    all_photo_predictions = []
    mistakes_19 = []
    all_digit_mistakes = []
    cv_confidences = {"correct": [], "wrong": []}
    fold_summaries = []

    all_photos = sorted({item["filename"] for item in manifest})
    brightness_by_photo = {
        item["filename"]: item["photo_brightness"] for item in manifest
    }

    for fold in range(5):
        print(f"\n=== Fold {fold} ===", flush=True)
        t0 = time.time()
        test_photos = {
            item["filename"]
            for item in manifest
            if photo_to_fold[item["filename"]] == fold
        }
        train_photos = set(all_photos) - test_photos
        model_path = f"ml/fold_models/fold_{fold}.pt"
        if os.path.exists(model_path):
            model = DigitCNN()
            model.load_state_dict(torch.load(model_path, map_location="cpu"))
            model.eval()
            print(f"  loaded cached model {model_path}", flush=True)
        else:
            X, y = build_training_tensors(manifest, train_photos, seed=SEED + fold)
            print(
                f"  train tensors: {X.shape[0]} (real aug + synthetic), build {time.time() - t0:.1f}s",
                flush=True,
            )
            model = train_model(X, y, seed=SEED + fold)
            os.makedirs("ml/fold_models", exist_ok=True)
            torch.save(model.state_dict(), model_path)
            print(f"  trained in {time.time() - t0:.1f}s", flush=True)

        # Evaluate each test photo
        fold_clean_ok = 0
        fold_7_total = 0
        for photo in sorted(test_photos):
            items = sorted(
                [it for it in manifest if it["filename"] == photo],
                key=lambda it: it["pos"],
            )
            raws = [cv2.imread(it["path"], 0) for it in items]
            clean_tensors = np.stack([preprocess_raw(r) for r in raws])[:, None, :, :]
            clean_probs = predict_probs(model, clean_tensors)

            ll_tensors = np.stack(
                [
                    lowlight_tensor(r, seed=12345 + i + 100 * items[i]["pos"])
                    for i, r in enumerate(raws)
                ]
            )[:, None, :, :]
            ll_probs = predict_probs(model, ll_tensors)

            true_digits = [it["digit"] for it in items]
            clean_pred = clean_probs.argmax(axis=1).tolist()
            ll_pred = ll_probs.argmax(axis=1).tolist()
            true_str = "".join(str(d) for d in true_digits)
            clean_str = "".join(str(d) for d in clean_pred)
            ll_str = "".join(str(d) for d in ll_pred)
            is_dark = brightness_by_photo[photo] < 100.0

            clean_7_total += 1
            ll_7_total += 1
            if clean_str == true_str:
                clean_7_correct += 1
                fold_clean_ok += 1
            if ll_str == true_str:
                ll_7_correct += 1
            if is_dark:
                dark_7_total += 1
                if clean_str == true_str:
                    dark_7_correct += 1

            for i, it in enumerate(items):
                td = true_digits[i]
                cp = clean_pred[i]
                lp = ll_pred[i]
                cconf = float(clean_probs[i, cp])
                lconf = float(ll_probs[i, lp])
                clean_digit_total[td] += 1
                ll_digit_total[td] += 1
                clean_confusion[td, cp] += 1
                ll_confusion[td, lp] += 1
                if cp == td:
                    clean_digit_correct[td] += 1
                    cv_confidences["correct"].append(cconf)
                else:
                    cv_confidences["wrong"].append(cconf)
                if lp == td:
                    ll_digit_correct[td] += 1
                if is_dark:
                    dark_digit_total[td] += 1
                    if cp == td:
                        dark_digit_correct[td] += 1

                if cp != td and (td in (1, 9) or cp in (1, 9)):
                    mistakes_19.append(
                        {
                            "kind": "clean",
                            "fold": fold,
                            "filename": photo,
                            "pos": it["pos"],
                            "true": td,
                            "pred": cp,
                            "conf": cconf,
                            "raw_path": it["path"],
                        }
                    )
                if lp != td and (td in (1, 9) or lp in (1, 9)):
                    mistakes_19.append(
                        {
                            "kind": "lowlight",
                            "fold": fold,
                            "filename": photo,
                            "pos": it["pos"],
                            "true": td,
                            "pred": lp,
                            "conf": lconf,
                            "raw_path": it["path"],
                        }
                    )
                if cp != td:
                    all_digit_mistakes.append(
                        {
                            "kind": "clean",
                            "fold": fold,
                            "filename": photo,
                            "pos": it["pos"],
                            "true": td,
                            "pred": cp,
                            "conf": cconf,
                            "raw_path": it["path"],
                        }
                    )

            all_photo_predictions.append(
                {
                    "fold": fold,
                    "filename": photo,
                    "true": true_str,
                    "clean_pred": clean_str,
                    "lowlight_pred": ll_str,
                    "brightness": brightness_by_photo[photo],
                }
            )

        fold_summaries.append(
            {
                "fold": fold,
                "photos": len(test_photos),
                "clean_7_correct": fold_clean_ok,
            }
        )
        print(
            f"  fold {fold} 7-digit: {fold_clean_ok}/{len(test_photos)}",
            flush=True,
        )

    # Save crops for all 1/9 mistakes
    for idx, m in enumerate(mistakes_19):
        if m["kind"] == "lowlight":
            raw0 = cv2.imread(m["raw_path"], 0)
            raw_float = lowlight_tensor(raw0, seed=12345 + m["pos"] + 100 * m["pos"])
            raw = np.clip(raw_float * 255.0, 0, 255).astype(np.uint8)
        else:
            raw = cv2.imread(m["raw_path"], 0)
        fname = (
            f"{idx:03d}_{m['kind']}_f{m['fold']}_{m['filename'].replace('.jpeg','').replace(' (','_').replace(')','')}"
            f"_p{m['pos']}_true{m['true']}_pred{m['pred']}_conf{m['conf']:.2f}.png"
        )
        out_path = os.path.join(MISTAKE_DIR, fname)
        save_mistake_crop(out_path, raw)
        m["crop"] = out_path

    # Contact sheet of 1/9 mistakes
    if mistakes_19:
        crops = []
        for m in mistakes_19:
            img = cv2.imread(m["crop"], 0)
            img = cv2.resize(img, (120, 120))
            img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
            label = f"{m['kind'][:2]} {m['true']}->{m['pred']} {m['conf']:.2f}"
            cv2.putText(img, label, (3, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 255), 1, cv2.LINE_AA)
            crops.append(img)
        cols = 6
        rows = (len(crops) + cols - 1) // cols
        sheet = np.full((rows * 120, cols * 120, 3), 255, np.uint8)
        for i, c in enumerate(crops):
            r, col = divmod(i, cols)
            sheet[r * 120 : (r + 1) * 120, col * 120 : (col + 1) * 120] = c
        cv2.imwrite(os.path.join(MISTAKE_DIR, "contact_sheet_1_9.png"), sheet)

    print("\n=== 5-FOLD RESULTS ===")
    print(
        f"7-digit accuracy (clean): {clean_7_correct}/{clean_7_total} = {clean_7_correct / max(clean_7_total,1):.4f}"
    )
    print(
        f"7-digit accuracy (low-light): {ll_7_correct}/{ll_7_total} = {ll_7_correct / max(ll_7_total,1):.4f}"
    )
    print(
        f"7-digit accuracy (naturally dark subset): {dark_7_correct}/{dark_7_total} = {dark_7_correct / max(dark_7_total,1):.4f}"
    )
    print(
        f"Per-digit accuracy (clean): {clean_digit_correct.sum()}/{clean_digit_total.sum()} = {clean_digit_correct.sum() / max(clean_digit_total.sum(),1):.4f}"
    )
    print(
        f"Per-digit accuracy (low-light): {ll_digit_correct.sum()}/{ll_digit_total.sum()} = {ll_digit_correct.sum() / max(ll_digit_total.sum(),1):.4f}"
    )
    print("Per-digit clean:")
    for d in range(10):
        acc = clean_digit_correct[d] / max(clean_digit_total[d], 1)
        ll_acc = ll_digit_correct[d] / max(ll_digit_total[d], 1)
        print(
            f"  digit {d}: clean {clean_digit_correct[d]}/{clean_digit_total[d]} ({acc:.3f}) | low-light {ll_digit_correct[d]}/{ll_digit_total[d]} ({ll_acc:.3f}) | natural-dark {dark_digit_correct[d]}/{dark_digit_total[d]}"
        )
    print(f"1/9 mistakes total (clean+lowlight): {len(mistakes_19)}")
    for m in mistakes_19:
        print(
            f"  [{m['kind']}] fold {m['fold']} {m['filename']} pos {m['pos']} {m['true']}->{m['pred']} conf={m['conf']:.2f} crop={m['crop']}"
        )
    print(f"All clean digit mistakes: {len(all_digit_mistakes)}")
    clean_7_mistakes = [
        p for p in all_photo_predictions if p["clean_pred"] != p["true"]
    ]
    print(f"Clean 7-digit mistakes: {len(clean_7_mistakes)}")
    for p in clean_7_mistakes:
        print(
            f"  fold {p['fold']} {p['filename']}: true {p['true']} pred {p['clean_pred']}"
        )

    report = {
        "real_digit_counts": {str(d): int(digit_counts[d]) for d in range(10)},
        "fold_summaries": fold_summaries,
        "clean_7": [clean_7_correct, clean_7_total],
        "lowlight_7": [ll_7_correct, ll_7_total],
        "dark_7": [dark_7_correct, dark_7_total],
        "clean_digit": [
            [int(clean_digit_correct[d]), int(clean_digit_total[d])] for d in range(10)
        ],
        "lowlight_digit": [
            [int(ll_digit_correct[d]), int(ll_digit_total[d])] for d in range(10)
        ],
        "dark_digit": [
            [int(dark_digit_correct[d]), int(dark_digit_total[d])] for d in range(10)
        ],
        "clean_confusion": clean_confusion.tolist(),
        "lowlight_confusion": ll_confusion.tolist(),
        "mistakes_19": mistakes_19,
        "clean_7_mistakes": clean_7_mistakes,
        "all_clean_digit_mistakes": all_digit_mistakes,
        "photo_predictions": all_photo_predictions,
        "confidence_stats": {
            "correct_mean": float(np.mean(cv_confidences["correct"]))
            if cv_confidences["correct"]
            else 0.0,
            "correct_p05": float(np.percentile(cv_confidences["correct"], 5))
            if cv_confidences["correct"]
            else 0.0,
            "wrong_mean": float(np.mean(cv_confidences["wrong"]))
            if cv_confidences["wrong"]
            else 0.0,
        },
    }
    with open("ml/eval_report.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    # Save fold models? Only final model trained on all photos next.
    print("\n=== Training final model on all 83 photos ===", flush=True)
    t0 = time.time()
    X_all, y_all = build_training_tensors(manifest, set(all_photos), seed=SEED + 999)
    final_model = train_model(X_all, y_all, seed=SEED + 999)
    os.makedirs("public/models", exist_ok=True)
    torch.save(final_model.state_dict(), "ml/final_model.pt")
    final_model.eval()
    dummy = torch.randn(1, 1, INPUT_SIZE, INPUT_SIZE)
    onnx_path = "public/models/bond_digit_cnn.onnx"
    torch.onnx.export(
        final_model,
        dummy,
        onnx_path,
        input_names=["input"],
        output_names=["logits"],
        dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
        opset_version=17,
    )
    print(f"Final model trained in {time.time() - t0:.1f}s and exported to {onnx_path}")
    try:
        import onnxruntime as ort

        sess = ort.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
        out = sess.run(None, {"input": np.random.randn(2, 1, INPUT_SIZE, INPUT_SIZE).astype(np.float32)})
        print("ONNX output shape:", out[0].shape)
    except Exception as exc:
        print("ONNX verification failed:", exc)


if __name__ == "__main__":
    main()
