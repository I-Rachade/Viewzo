// Fake-view detector, lot 1: a visual fingerprint of each screenshot (dHash,
// 64 bits), so the same image sent again after being re-saved, resized or
// recompressed is still found. sha256 only finds the very same file.
//
// Decoded in the Worker, without any paid service: PNG with the runtime's own
// inflate, JPEG with jpeg-js. Other formats (WebP, GIF) get no fingerprint.

import { decode as decodeJpegJs } from "jpeg-js";

/** Grey levels of an image, one byte per pixel. */
interface Grey {
  width: number;
  height: number;
  data: Uint8Array;
}

// Phone screenshots stay well under this; a bigger image is not worth the memory.
const MAX_PIXELS = 20_000_000;

async function inflate(bytes: Uint8Array) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const grey = (r: number, g: number, b: number) => (r * 299 + g * 587 + b * 114) / 1000;

/** 8-bit, non-interlaced PNG (what phones write for screenshots). */
export async function decodePng(bytes: Uint8Array): Promise<Grey | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colorType = -1;
  let palette: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const depth = bytes[at + 16];
      colorType = bytes[at + 17];
      if (depth !== 8 || bytes[at + 20] !== 0) return null;
    } else if (type === "PLTE") palette = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (!channels || !width || !height || width * height > MAX_PIXELS || (colorType === 3 && !palette)) return null;
  const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let o = 0;
  for (const d of idat) {
    joined.set(d, o);
    o += d.length;
  }
  const raw = await inflate(joined);
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const out = new Uint8Array(width * height);
  let prev = new Uint8Array(stride);
  let row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const i = x * channels;
      if (colorType === 0 || colorType === 4) out[y * width + x] = row[i];
      else if (colorType === 3) {
        const p = row[i] * 3;
        out[y * width + x] = grey(palette![p], palette![p + 1], palette![p + 2]);
      } else out[y * width + x] = grey(row[i], row[i + 1], row[i + 2]);
    }
    [prev, row] = [row, prev];
  }
  return { width, height, data: out };
}

function decodeJpeg(bytes: Uint8Array): Grey | null {
  const img = decodeJpegJs(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 256 });
  const data = new Uint8Array(img.width * img.height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) data[i] = grey(img.data[p], img.data[p + 1], img.data[p + 2]);
  return { width: img.width, height: img.height, data };
}

/** The image shrunk to 9×8 by averaging, then each pixel compared to its right neighbour. */
export function dHash(img: Grey): string {
  const cells = new Float64Array(72);
  for (let cy = 0; cy < 8; cy++) {
    const y0 = Math.floor((cy * img.height) / 8);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * img.height) / 8));
    for (let cx = 0; cx < 9; cx++) {
      const x0 = Math.floor((cx * img.width) / 9);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * img.width) / 9));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += img.data[y * img.width + x];
      cells[cy * 9 + cx] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  let hex = "";
  for (let cy = 0; cy < 8; cy++) {
    let byte = 0;
    for (let cx = 0; cx < 8; cx++) byte = (byte << 1) | (cells[cy * 9 + cx] > cells[cy * 9 + cx + 1] ? 1 : 0);
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** The fingerprint of a PNG or JPEG, or null when it cannot be decoded. */
export async function visualHash(bytes: Uint8Array, mime: string | null): Promise<string | null> {
  try {
    const img = mime === "image/png" ? await decodePng(bytes) : mime === "image/jpeg" ? decodeJpeg(bytes) : null;
    return img && img.width >= 9 && img.height >= 8 ? dHash(img) : null;
  } catch {
    return null;
  }
}

/** Bits that differ between two fingerprints (0 to 64). */
export function hashDistance(a: string, b: string) {
  let n = 0;
  for (let i = 0; i < 16; i += 4) {
    let x = parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
}

/** Four 16-bit bands: two fingerprints 3 bits apart or less share at least one. */
export const hashBands = (hash: string) => [0, 1, 2, 3].map((i) => `${i}:${hash.slice(i * 4, i * 4 + 4)}`);

/** Fingerprints this close are the same image. */
export const NEAR_DUPLICATE_BITS = 5;

/** A plain screen (all one colour) has an empty fingerprint: it says nothing. */
export const meaningfulHash = (hash: string) => hash !== "0000000000000000";
