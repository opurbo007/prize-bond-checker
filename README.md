# Prize Bond Checker

A Next.js web app for managing Bangladeshi prize bonds, with a browser-based ONNX digit recognizer that reads 7-digit bond numbers from a live camera.

## Features

- **Live camera bond scanning**
  - Guide box overlay with automatic number-line crop and 7-digit segmentation.
  - Runs a lightweight ONNX CNN entirely in the browser via `onnxruntime-web`.
  - Same preprocessing as training, including a JavaScript CLAHE implementation.
  - Rejects frames that are too dark or too blurry.
  - Accepts a number only after multiple high-confidence frames agree.
  - Highlights low-confidence digits individually in the review dialog.
  - Review dialog shows the line crop and per-digit crops, with editable digit boxes before saving.
  - Front/back camera switch (no flashlight button).
- **Bond cards**
  - Create, edit, and delete bond cards.
  - Add a single bond or add multiple serial ranges.
  - Range entry supports Bangla or English digits, keeps leading zeros, validates 7-digit values, rejects reversed/oversized ranges, counts unique numbers, and skips duplicates.
- **Card details**
  - View and manage bonds, mark results, export bonds to Excel.
- **Authentication**
  - JWT cookie-based login/register.

## Tech Stack

- Next.js 15 (App Router), React 19, TypeScript
- Tailwind CSS, Radix UI-based shadcn components
- MongoDB + Mongoose
- PyTorch (training), ONNX + `onnxruntime-web` (inference)
- `tesseract.js` is still present as a legacy dependency but is no longer used by the camera scanner.

## Getting Started

### Prerequisites

- Node.js 18+ (Node 20 recommended)
- Python 3.10+ if you want to retrain the model
- MongoDB database (local or Atlas)

### Install and run

```bash
npm install
```

Create `.env` (or `.env.local`) with:

```env
MONGODB_URI=mongodb://localhost:27017/prizebond
JWT_SECRET=your-secret-key
```

Start the development server:

```bash
npm run dev
```

Open http://localhost:3000.

### Production build

```bash
npm run build
npm start
```

## Live Camera Model

- Model: `public/models/bond_digit_cnn.onnx`
- Input: `[batch, 1, 40, 40]` grayscale float32, normalized after CLAHE.
- Output: `[batch, 10]` logits for digits 0–9.
- Preprocessing pipeline in `src/lib/bondDigitModel.ts`:
  1. Crop the guide-box region from the video frame.
  2. Convert to grayscale and normalize to 480px working width.
  3. Check brightness and Laplacian sharpness; reject dark/blurry frames.
  4. Locate and merge glyphs, group them into a line, and select the 7 digits.
  5. Pad each digit crop, center on a square background, resize to 40×40.
  6. Apply CLAHE (clip limit 2.0, 4×4 tiles) from `src/lib/clahe.ts`.
  7. Run the ONNX model and softmax over 10 classes.
- Acceptance rules:
  - At least 3 high-confidence frames must agree on the same 7-digit number.
  - High confidence means every digit has confidence ≥ 0.90.
  - Any digit below 0.95 confidence is highlighted as doubtful in the review dialog.
- `onnxruntime-web` loads its WASM runtime from jsDelivr CDN by default (`wasmPaths` in `src/lib/bondDigitModel.ts`), so the browser needs network access to that CDN unless you self-host the runtime files.

## Training Pipeline (`ml/`)

The training folder is intentionally excluded from Git. Place original photos in `train/` (never modified by scripts) and maintain `train/labels.csv` with columns `filename,number,note`.

### Scripts

- `ml/prefill_labels.py` – OCR prefill guesses for manual verification (EasyOCR).
- `ml/review_server.py` – local review page at http://localhost:8765 for verifying/editing labels against upright crops.
- `ml/make_crops.py` – upright number-line crop generation.
- `ml/segment.py` – automatic 7-digit segmentation.
- `ml/dataset.py` – digit raw extraction, CLAHE preprocessing, augmentation, synthetic Bangla digit rendering.
- `ml/train_cv.py` – 5-fold grouped cross-validation by bond number, final model training, and ONNX export.
- `ml/eval_report.json` – saved CV metrics.

### Preprocessing and augmentation

- 7-digit handling: digits extracted with padding so top/bottom strokes of ১ and ৯ are preserved.
- Training-only augmentation: darkness, shadows, low contrast, noise, blur, small rotation (±7°), small perspective/shear, scaling. No flips.
- Extra augmentation and synthetic samples for ১ (1) and ৯ (9).
- Synthetic digits rendered using open-source Bengali fonts in `ml/fonts/` plus system Nirmala variants.

### 5-Fold Cross-Validation Results

Split by photo, grouped by bond number so duplicate photos of the same bond remain in the same fold. Final model trained on all labels. Reported on held-out real photos using the fold model belonging to each photo.

- Clean real photos: **83/83 = 100.0%** full 7-digit accuracy, **581/581 = 100.0%** per-digit accuracy.
- Naturally dark photos (brightness < 100, 19 photos): **19/19 = 100.0%**.
- Simulated low-light: **69/83 = 83.1%** full 7-digit accuracy, **567/581 = 97.6%** per-digit accuracy.
- All 1/9 mistakes occurred in simulated low-light; none on clean real photos. This motivates the low-confidence highlighting and dark/blur rejection in the camera UI.
- Full pipeline evaluation on all original photos using each photo's CV fold model, with no manual crops: **83/83 = 100.0%** full 7-digit accuracy and **581/581** per-digit accuracy.

### Retraining

```bash
pip install torch torchvision onnx onnxscript onnxruntime opencv-python-headless easyocr pillow numpy
python ml/train_cv.py
```

This writes `ml/final_model.pt` and exports `public/models/bond_digit_cnn.onnx`.

## Project Structure

```text
src/
  app/
    (auth)/              Login/register pages
    (main)/              Dashboard and card details
    api/                 Auth and card/bond API routes
  components/
    BondCard.tsx         Card UI + live camera scanning + review dialog
    RangeBondDialog.tsx  Multiple serial range entry
    ui/                  shadcn-style UI primitives
  lib/
    bondDigitModel.ts    Browser ONNX inference and segmentation
    clahe.ts             JS CLAHE matching training preprocessing
    bondNumbers.ts       Range parsing/validation
ml/                      Training and evaluation scripts (artifacts partly ignored)
public/models/           Exported ONNX model
train/                   Private photos and labels (Git-ignored)
```

## Notes

- Original photos in `train/` are never modified by the scripts.
- Derived training artifacts (`ml/crops`, `ml/digit_raw`, `ml/synthetic_raw`, `ml/eval_mistakes`) are Git-ignored.
- Configure `MONGODB_URI` and `JWT_SECRET` before running.
