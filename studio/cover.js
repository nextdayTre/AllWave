// Arc cover renderer — the pre-export view of what the file will carry.
//
// Layout (512x512):
//   y   0.. 64   8x8 macro-block strip carrying the 64-byte L2 header (JPEG-safe)
//   y  76..466   mosaic: one tile per slot, the plane as it will appear in the spectrum
//   y 472..496   colour rail: per-slot average source colour (the "chroma" vector)
//   y 496..512   labels

const W = 512, H = 512;
// 64 blocks x 8 rows at 7px each = 448 x 56, centred with room for a frame.
const BLOCK = 7, BLOCK_COLS = 64, BLOCK_ROWS = 8;
const STRIP_W = BLOCK * BLOCK_COLS;
const STRIP_H = BLOCK * BLOCK_ROWS;
const STRIP_X = Math.round((W - STRIP_W) / 2);
const STRIP_Y = 8;
const MOSAIC_TOP = 76, MOSAIC_BOTTOM = 466;
const RAIL_TOP = 472, RAIL_H = 24;
const PAD = 8;

export const COVER_SIZE = W;

/**
 * Read the macro-block strip back out of a rendered cover. This is the same sampling a decoder
 * would do after recompression: one luma sample from the centre of each 8x8 block.
 */
export function extractBlocks(canvas) {
  const ctx = canvas.getContext("2d");
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const blocks = new Uint8Array(BLOCK_COLS * BLOCK_ROWS);
  for (let i = 0; i < blocks.length; i++) {
    const cx = STRIP_X + (i % BLOCK_COLS) * BLOCK + Math.floor(BLOCK / 2);
    const cy = STRIP_Y + Math.floor(i / BLOCK_COLS) * BLOCK + Math.floor(BLOCK / 2);
    const o = (cy * canvas.width + cx) * 4;
    const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    blocks[i] = lum > 127 ? 255 : 0;
  }
  return blocks;
}

export function renderCover(canvas, { blocks, tiles, colors, label = "STPG/1", info = "" }) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // backdrop
  ctx.fillStyle = "#06090d";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#0b1017";
  ctx.fillRect(0, 0, W, 12);

  // ---- data strip -----------------------------------------------------------------
  ctx.fillStyle = "#000";
  ctx.fillRect(STRIP_X - 2, STRIP_Y - 2, STRIP_W + 4, STRIP_H + 4);
  for (let i = 0; i < BLOCK_COLS * BLOCK_ROWS; i++) {
    const v = blocks && i < blocks.length ? blocks[i] : 0;
    const cx = STRIP_X + (i % BLOCK_COLS) * BLOCK;
    const cy = STRIP_Y + Math.floor(i / BLOCK_COLS) * BLOCK;
    ctx.fillStyle = v > 127 ? "#eafff2" : "#0a0f14";
    ctx.fillRect(cx, cy, BLOCK, BLOCK);
  }
  ctx.strokeStyle = "rgba(56,212,122,.45)";
  ctx.lineWidth = 1;
  ctx.strokeRect(STRIP_X - 1.5, STRIP_Y - 1.5, STRIP_W + 3, STRIP_H + 3);

  // ---- mosaic ---------------------------------------------------------------------
  const n = tiles ? tiles.length : 0;
  if (n > 0) {
    const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.15)));
    const rows = Math.max(1, Math.ceil(n / cols));
    const gap = 4;
    const areaW = W - PAD * 2;
    const areaH = MOSAIC_BOTTOM - MOSAIC_TOP;
    const tw = (areaW - (cols - 1) * gap) / cols;
    const th = (areaH - (rows - 1) * gap) / rows;

    for (let i = 0; i < cols * rows; i++) {
      const cx = PAD + (i % cols) * (tw + gap);
      const cy = MOSAIC_TOP + Math.floor(i / cols) * (th + gap);
      const tile = tiles[i];
      ctx.fillStyle = "#080d12";
      ctx.fillRect(cx, cy, tw, th);
      if (tile) {
        ctx.drawImage(tile, cx, cy, tw, th);
        ctx.strokeStyle = "rgba(56,212,122,.28)";
        ctx.strokeRect(cx + 0.5, cy + 0.5, tw - 1, th - 1);
      } else {
        ctx.strokeStyle = "rgba(120,140,160,.12)";
        ctx.strokeRect(cx + 0.5, cy + 0.5, tw - 1, th - 1);
      }
    }
  }

  // ---- colour rail ----------------------------------------------------------------
  if (colors && colors.length) {
    const cw = (W - PAD * 2) / colors.length;
    for (let i = 0; i < colors.length; i++) {
      const c = colors[i] || [0, 0, 0];
      ctx.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
      ctx.fillRect(PAD + i * cw, RAIL_TOP, Math.ceil(cw), RAIL_H);
    }
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.strokeRect(PAD + 0.5, RAIL_TOP + 0.5, W - PAD * 2 - 1, RAIL_H - 1);
  }

  // ---- labels ---------------------------------------------------------------------
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(190,205,220,.85)";
  ctx.textAlign = "left";
  ctx.fillText(label, PAD, H - 6);
  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(120,140,160,.85)";
  ctx.fillText(info, W - PAD, H - 6);
}

/** Build the per-slot plane preview canvas (C wide, P tall), same look as the filmstrip. */
export function planeTileCanvas(plane, P, C) {
  const c = document.createElement("canvas");
  c.width = C;
  c.height = P;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(C, P);
  const d = img.data;
  for (let r = 0; r < P; r++) {
    const srcRow = (P - 1 - r) * C;
    for (let col = 0; col < C; col++) {
      const v = Math.min(1, Math.max(0, plane[srcRow + col]));
      const o = (r * C + col) * 4;
      d[o] = Math.round(Math.pow(v, 2.2) * 180);
      d[o + 1] = Math.round(v * 255);
      d[o + 2] = Math.round(Math.pow(v, 1.8) * 140);
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Average colour of an RGBA source, used for the chroma rail. */
export function averageColor(rgba, w, h) {  let r = 0, g = 0, b = 0, n = 0;
  const step = Math.max(1, Math.floor((w * h) / 4096));
  for (let i = 0; i < w * h; i += step) {
    const o = i * 4;
    r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2];
    n++;
  }
  n = Math.max(1, n);
  return [r / n, g / n, b / n];
}
