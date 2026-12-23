import csv
import json
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

LABELS_PATH = "train/labels.csv"
CROPS_DIR = "ml/crops"
PORT = 8765

BANGLA_TO_EN = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
EN_TO_BANGLA = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")


def read_labels():
    with open(LABELS_PATH, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def write_labels(rows):
    with open(LABELS_PATH, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=["filename", "number", "note"])
        writer.writeheader()
        for row in rows:
            writer.writerow(
                {
                    "filename": row["filename"],
                    "number": row.get("number", ""),
                    "note": row.get("note", ""),
                }
            )


INDEX_HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Prize Bond Label Review</title>
<style>
  :root { font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
  body { margin: 0; background: #f4f5f7; color: #111; }
  header { position: sticky; top: 0; z-index: 5; background: #fff; border-bottom: 1px solid #ddd; padding: 12px 18px; }
  h1 { font-size: 18px; margin: 0 0 6px; }
  .summary { font-size: 13px; color: #444; display: flex; gap: 16px; flex-wrap: wrap; align-items: center; }
  .legend { display: inline-flex; gap: 6px; align-items: center; }
  .pill { display: inline-block; padding: 1px 6px; border-radius: 999px; font-weight: 700; }
  .hi1 { background: #ffe1a8; color: #8a4b00; }
  .hi9 { background: #cfe3ff; color: #0b3d91; }
  .grid { display: grid; grid-template-columns: 1fr; gap: 10px; padding: 14px 18px 60px; }
  .row { background: #fff; border: 1px solid #ddd; border-radius: 10px; padding: 10px; display: grid; grid-template-columns: 320px 1fr; gap: 14px; align-items: center; }
  @media (max-width: 760px) { .row { grid-template-columns: 1fr; } }
  .crop { width: 100%; height: 110px; object-fit: contain; background: #fafafa; border: 1px solid #e3e3e3; border-radius: 6px; }
  .meta { font-size: 12px; color: #555; display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; align-items: center; }
  .badge { background: #fff0d6; color: #8a4b00; border: 1px solid #f0c98a; padding: 1px 6px; border-radius: 6px; }
  .badge.group { background: #e8e8ff; color: #333399; border-color: #bcbcf0; }
  .editor { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  input[type=text] { font-size: 18px; letter-spacing: 2px; padding: 6px 8px; width: 140px; border: 1px solid #bbb; border-radius: 6px; }
  input.note { font-size: 12px; letter-spacing: 0; width: 180px; }
  button { font-size: 13px; padding: 6px 12px; border-radius: 6px; border: 1px solid #999; background: #fff; cursor: pointer; }
  button.primary { background: #111; color: #fff; border-color: #111; }
  .preview { font-size: 20px; letter-spacing: 1px; margin-top: 6px; }
  .preview small { font-size: 11px; color: #666; letter-spacing: 0; }
  .error { color: #b00020; font-size: 12px; }
  .ok { color: #0a7a32; font-size: 12px; }
  .preview .lbl { font-size: 11px; color: #666; margin-right: 4px; }
</style>
</head>
<body>
<header>
  <h1>Prize Bond Label Review</h1>
  <div class="summary">
    <span id="summary">Loading...</span>
    <span class="legend"><span class="pill hi1">১ = 1</span><span class="pill hi9">৯ = 9</span> highlighted</span>
    <button class="primary" id="saveAll">Save all changes</button>
  </div>
</header>
<div class="grid" id="grid"></div>
<script>
const BANGLA_TO_EN = {'০':'0','১':'1','২':'2','৩':'3','৪':'4','৫':'5','৬':'6','৭':'7','৮':'8','৯':'9'};
const EN_TO_BANGLA = {'0':'০','1':'১','2':'২','3':'৩','4':'৪','5':'৫','6':'৬','7':'৭','8':'৮','9':'৯'};
function convertBangla(s){ return s.replace(/[০-৯]/g, d => BANGLA_TO_EN[d]); }
function escapeHtml(s){ return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
let rows = [];

function renderPreview(container, raw) {
  const val = convertBangla(raw.trim());
  const bangla = val.split('').map(d => EN_TO_BANGLA[d] || d).join('');
  let enHtml = '', bnHtml = '';
  for (const d of val) {
    const cls = d === '1' ? 'hi1' : d === '9' ? 'hi9' : '';
    enHtml += cls ? `<span class="pill ${cls}">${d}</span>` : escapeHtml(d);
  }
  for (const d of bangla) {
    const cls = d === '১' ? 'hi1' : d === '৯' ? 'hi9' : '';
    bnHtml += cls ? `<span class="pill ${cls}">${d}</span>` : escapeHtml(d);
  }
  container.innerHTML = `<div><span class="lbl">Bangla</span>${bnHtml || '<span class="lbl">—</span>'}</div>` +
                        `<div><span class="lbl">English</span>${enHtml || '<span class="lbl">—</span>'}</div>`;
}

function render() {
  const grid = document.getElementById('grid');
  grid.innerHTML = '';
  let filled = 0, flagged = 0;
  for (const r of rows) {
    if (r.number) filled++;
    if (r.note) flagged++;
    const div = document.createElement('div');
    div.className = 'row';
    div.innerHTML = `
      <div>
        <img class="crop" src="/crops/${encodeURIComponent(r.filename.replace('.jpeg','.png'))}" alt="${escapeHtml(r.filename)}" />
        <div class="meta">
          <strong>${escapeHtml(r.filename)}</strong>
          ${r.note ? `<span class="badge">${escapeHtml(r.note)}</span>` : ''}
          ${r.groupCount > 1 ? `<span class="badge group">group ×${r.groupCount}</span>` : ''}
        </div>
      </div>
      <div>
        <div class="editor">
          <input type="text" class="num" maxlength="7" value="${escapeHtml(r.number)}" placeholder="7 digits" />
          <input type="text" class="note" value="${escapeHtml(r.note)}" placeholder="note / unclear" />
          <button class="primary save">Save</button>
        </div>
        <div class="preview"></div>
        <div class="status"></div>
      </div>`;
    const numInput = div.querySelector('.num');
    const noteInput = div.querySelector('.note');
    const preview = div.querySelector('.preview');
    const status = div.querySelector('.status');
    renderPreview(preview, r.number);
    numInput.addEventListener('input', () => {
      numInput.value = convertBangla(numInput.value).replace(/\D/g, '').slice(0,7);
      r.number = numInput.value;
      renderPreview(preview, r.number);
    });
    noteInput.addEventListener('input', () => { r.note = noteInput.value; });
    const save = async () => {
      const number = convertBangla(numInput.value.trim());
      if (number && !/^\d{7}$/.test(number)) {
        status.innerHTML = '<span class="error">Need exactly 7 digits or leave empty.</span>';
        return;
      }
      try {
        const res = await fetch('/api/label', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ filename: r.filename, number, note: noteInput.value }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Save failed');
        r.number = number; r.note = noteInput.value;
        status.innerHTML = '<span class="ok">Saved.</span>';
        updateSummary();
      } catch (e) {
        status.innerHTML = `<span class="error">${escapeHtml(e.message)}</span>`;
      }
    };
    div.querySelector('.save').addEventListener('click', save);
    numInput.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    grid.appendChild(div);
  }
  updateSummary();
}

function updateSummary() {
  const filled = rows.filter(r => r.number).length;
  const flagged = rows.filter(r => r.note).length;
  const bad = rows.filter(r => r.number && !/^\d{7}$/.test(r.number)).length;
  document.getElementById('summary').textContent = `${rows.length} photos · ${filled} filled · ${rows.length - filled} blank · ${flagged} flagged · ${bad} invalid`;
}

document.getElementById('saveAll').addEventListener('click', async () => {
  const buttons = [...document.querySelectorAll('.row .save')];
  for (const b of buttons) b.click();
});

async function load() {
  const res = await fetch('/api/labels');
  rows = await res.json();
  render();
}
load();
</script>
</body>
</html>
"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_bytes(self, body: bytes, content_type: str, status: int = 200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        if path == "/":
            self.send_bytes(INDEX_HTML.encode("utf-8"), "text/html; charset=utf-8")
            return
        if path == "/api/labels":
            rows = read_labels()
            counts = {}
            for row in rows:
                if row["number"]:
                    counts[row["number"]] = counts.get(row["number"], 0) + 1
            payload = [
                {
                    "filename": row["filename"],
                    "number": row["number"],
                    "note": row.get("note", ""),
                    "groupCount": counts.get(row["number"], 0) if row["number"] else 1,
                }
                for row in rows
            ]
            self.send_bytes(
                json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8"
            )
            return
        if path.startswith("/crops/"):
            filename = os.path.basename(path)
            file_path = os.path.join(CROPS_DIR, filename)
            if os.path.isfile(file_path):
                with open(file_path, "rb") as f:
                    self.send_bytes(f.read(), "image/png")
            else:
                self.send_bytes(b"not found", "text/plain", 404)
            return
        self.send_bytes(b"not found", "text/plain", 404)

    def do_POST(self):
        if urlparse(self.path).path != "/api/label":
            self.send_bytes(b"not found", "text/plain", 404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self.send_bytes(
                json.dumps({"error": "bad json"}).encode("utf-8"),
                "application/json",
                400,
            )
            return
        filename = data.get("filename", "")
        number = str(data.get("number", "")).strip().translate(BANGLA_TO_EN)
        note = str(data.get("note", "")).strip()
        if number and not re.fullmatch(r"\d{7}", number):
            self.send_bytes(
                json.dumps({"error": "Number must be 7 digits or empty"}).encode("utf-8"),
                "application/json",
                400,
            )
            return
        rows = read_labels()
        found = False
        for row in rows:
            if row["filename"] == filename:
                row["number"] = number
                row["note"] = note
                found = True
                break
        if not found:
            self.send_bytes(
                json.dumps({"error": "Unknown file"}).encode("utf-8"),
                "application/json",
                404,
            )
            return
        write_labels(rows)
        self.send_bytes(
            json.dumps({"ok": True}).encode("utf-8"),
            "application/json; charset=utf-8",
        )


if __name__ == "__main__":
    print(f"Review page: http://localhost:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
