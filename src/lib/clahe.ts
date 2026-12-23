export function clahe(
  src: Uint8Array,
  width: number,
  height: number,
  clipLimit = 2.0,
  tiles = 4,
): Uint8Array {
  const tileW = Math.ceil(width / tiles);
  const tileH = Math.ceil(height / tiles);
  const luts = new Uint8Array(tiles * tiles * 256);

  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const y0 = ty * tileH;
      const y1 = Math.min(y0 + tileH, height);
      const x0 = tx * tileW;
      const x1 = Math.min(x0 + tileW, width);
      const tileArea = Math.max(1, (y1 - y0) * (x1 - x0));

      const hist = new Int32Array(256);
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          hist[src[row + x]]++;
        }
      }

      const clip = Math.max(1, Math.floor((clipLimit * tileArea) / 256));
      let excess = 0;
      for (let i = 0; i < 256; i++) {
        if (hist[i] > clip) {
          excess += hist[i] - clip;
          hist[i] = clip;
        }
      }
      const add = Math.floor(excess / 256);
      let residual = excess - add * 256;
      for (let i = 0; i < 256; i++) hist[i] += add;
      if (residual > 0) {
        const step = Math.max(1, Math.floor(256 / residual));
        for (let i = 0; i < 256 && residual > 0; i += step, residual--) {
          hist[i]++;
        }
      }

      let sum = 0;
      const lutOffset = (ty * tiles + tx) * 256;
      for (let i = 0; i < 256; i++) {
        sum += hist[i];
        luts[lutOffset + i] = Math.max(
          0,
          Math.min(255, Math.round((sum * 255) / tileArea)),
        );
      }
    }
  }

  const out = new Uint8Array(width * height);
  const ax = new Float32Array(width);
  const tx0 = new Int32Array(width);
  const tx1 = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    const f = (x + 0.5) / tileW - 0.5;
    let t0 = Math.floor(f);
    let a = f - t0;
    if (t0 < 0) {
      t0 = 0;
      a = 0;
    } else if (t0 >= tiles - 1) {
      t0 = tiles - 1;
      a = 0;
    }
    tx0[x] = t0;
    tx1[x] = Math.min(tiles - 1, t0 + 1);
    ax[x] = a;
  }

  for (let y = 0; y < height; y++) {
    const f = (y + 0.5) / tileH - 0.5;
    let t0 = Math.floor(f);
    let a = f - t0;
    if (t0 < 0) {
      t0 = 0;
      a = 0;
    } else if (t0 >= tiles - 1) {
      t0 = tiles - 1;
      a = 0;
    }
    const ty0 = t0;
    const ty1 = Math.min(tiles - 1, t0 + 1);
    const ay = a;
    const row = y * width;

    for (let x = 0; x < width; x++) {
      const v = src[row + x];
      const x0 = tx0[x];
      const x1 = tx1[x];
      const wx = ax[x];

      const v00 = luts[(ty0 * tiles + x0) * 256 + v];
      const v01 = luts[(ty0 * tiles + x1) * 256 + v];
      const v10 = luts[(ty1 * tiles + x0) * 256 + v];
      const v11 = luts[(ty1 * tiles + x1) * 256 + v];

      const top = v00 * (1 - wx) + v01 * wx;
      const bottom = v10 * (1 - wx) + v11 * wx;
      out[row + x] = Math.max(
        0,
        Math.min(255, Math.round(top * (1 - ay) + bottom * ay)),
      );
    }
  }

  return out;
}

export function clahe40(src: Uint8Array): Uint8Array {
  return clahe(src, 40, 40, 2.0, 4);
}
