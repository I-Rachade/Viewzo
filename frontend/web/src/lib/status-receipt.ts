// The pay receipt as a status image (1080 × 1920), drawn on a canvas so it
// works offline and needs no server. Same layout as the mobile app's.
// Never on it: the phone number, the family name.

import { count, day } from "./format";

export type ReceiptTheme = "clair" | "sombre";

export interface StatusReceipt {
  amount: number;
  hideAmount: boolean;
  firstName: string | null;
  operator: string;
  paidAt: string;
  reference: string;
  theme: ReceiptTheme;
}

const W = 1080;
const H = 1920;

const COLORS = {
  clair: { bg: "#F7F7FB", glow: "#E6E0FF", text: "#16151D", muted: "#5C5A6B", card: "#FFFFFF", line: "#E3E2EC", accent: "#FF6B6B" },
  sombre: { bg: "#16151D", glow: "#2A2440", text: "#FFFFFF", muted: "#A3A1B5", card: "#1F1E29", line: "#2D2B3A", accent: "#FF6B6B" },
};

/** The families next/font gave Sora and DM Sans on this page. */
function fonts() {
  const css = getComputedStyle(document.documentElement);
  const display = css.getPropertyValue("--font-display").trim() || "sans-serif";
  const body = css.getPropertyValue("--font-body").trim() || "sans-serif";
  return { display, body };
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

/** The Viewzo tile: dark square, gradient ring, white V (logo.tsx at 64). */
function drawLogo(g: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const k = size / 64;
  g.save();
  g.translate(x, y);
  g.scale(k, k);
  g.fillStyle = "#16151D";
  roundRect(g, 0, 0, 64, 64, 16);
  g.fill();
  const ring = g.createLinearGradient(0, 0, 64, 64);
  ring.addColorStop(0, "#8B74FF");
  ring.addColorStop(1, "#FF6B6B");
  drawRing(g, 32, 32, 21, 4.5, [22.4, 4], ring);
  drawV(g, [23, 25, 32, 41, 41, 25], 6.5, "#fff");
  g.restore();
}

function drawRing(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  width: number,
  dash: [number, number],
  color: string | CanvasGradient,
) {
  g.save();
  g.translate(cx, cy);
  g.rotate((-80 * Math.PI) / 180);
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineCap = "round";
  g.setLineDash(dash);
  g.beginPath();
  g.arc(0, 0, r, 0, Math.PI * 2);
  g.stroke();
  g.restore();
}

function drawV(g: CanvasRenderingContext2D, p: number[], width: number, color: string) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(p[0], p[1]);
  g.lineTo(p[2], p[3]);
  g.lineTo(p[4], p[5]);
  g.stroke();
  g.restore();
}

/** The seal (verified-seal.tsx), with its words around the ring. */
function drawSeal(g: CanvasRenderingContext2D, cx: number, cy: number, size: number, display: string) {
  const k = size / 120;
  g.save();
  g.translate(cx - size / 2, cy - size / 2);
  g.scale(k, k);
  g.fillStyle = "#5B3DF5";
  g.beginPath();
  g.arc(60, 60, 58, 0, Math.PI * 2);
  g.fill();
  drawRing(g, 60, 60, 34, 3.5, [17.8, 3.6], "#fff");
  drawV(g, [47, 53, 60, 73, 73, 53], 8, "#fff");
  // The words, letter by letter along a circle of radius 44, from the left.
  const words = "VUES VÉRIFIÉES · VIEWZO · CODE VZ · ";
  g.fillStyle = "#fff";
  g.font = `700 10.4px ${display}`;
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  const step = (Math.PI * 2) / words.length;
  [...words].forEach((ch, i) => {
    const a = Math.PI + i * step + step / 2;
    g.save();
    g.translate(60 + 44 * Math.cos(a), 60 + 44 * Math.sin(a));
    g.rotate(a + Math.PI / 2);
    g.fillText(ch, 0, 0);
    g.restore();
  });
  g.restore();
}

/** Draws the receipt and gives it back as a PNG. */
export async function drawStatusReceipt(r: StatusReceipt): Promise<Blob> {
  const { display, body } = fonts();
  await Promise.all(
    [`800 150px ${display}`, `700 58px ${display}`, `500 44px ${body}`, `700 34px ${body}`].map((f) =>
      document.fonts.load(f).catch(() => null),
    ),
  );
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  const t = COLORS[r.theme];

  // Background with the soft violet light at the top right.
  g.fillStyle = t.bg;
  g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W * 0.85, 0, 0, W * 0.85, 0, H * 0.7);
  glow.addColorStop(0, t.glow);
  glow.addColorStop(1, t.bg);
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);

  // Head: logo and name.
  drawLogo(g, 90, 110, 84);
  if (r.theme === "sombre") {
    // A hairline, so the dark tile stays visible on the dark background.
    g.strokeStyle = "rgba(255,255,255,0.16)";
    g.lineWidth = 2;
    roundRect(g, 91, 111, 82, 82, 20);
    g.stroke();
  }
  g.fillStyle = t.text;
  g.font = `800 46px ${display}`;
  g.textBaseline = "middle";
  g.fillText("Viewzo", 196, 152);

  // The seal, a little turned.
  g.save();
  g.translate(870, 420);
  g.rotate((-8 * Math.PI) / 180);
  drawSeal(g, 0, 0, 210, display);
  g.restore();

  g.textBaseline = "alphabetic";
  let y = 560;
  if (r.firstName) {
    g.fillStyle = t.muted;
    g.font = `500 44px ${body}`;
    g.fillText(r.firstName, 90, y);
  }
  y += 170;
  g.fillStyle = t.text;
  if (r.hideAmount) {
    g.font = `800 120px ${display}`;
    g.fillText("Payé.", 90, y);
  } else {
    const figure = count(r.amount);
    // Smaller for large sums, so "FCFA" still fits on the line.
    let size = 150;
    g.font = `800 64px ${display}`;
    const unit = g.measureText("FCFA").width + 18;
    do {
      g.font = `800 ${size}px ${display}`;
      size -= 6;
    } while (size > 70 && g.measureText(figure).width + unit > W - 180);
    g.fillStyle = t.text;
    g.fillText(figure, 90, y);
    const w = g.measureText(figure).width;
    g.fillStyle = "#1FA971";
    g.font = `800 64px ${display}`;
    g.fillText("FCFA", 90 + w + 18, y - 70);
  }
  y += 100;
  g.font = `700 58px ${display}`;
  g.fillStyle = t.text;
  g.fillText(r.hideAmount ? "avec" : "gagnés avec", 90, y);
  g.fillStyle = t.accent;
  g.fillText("mes vues.", 90, y + 68);

  // With the amount hidden, no receipt number: the public check answers
  // yes or no on an amount, which would let anyone guess the hidden one.
  const rows: [string, string][] = [
    ["Retiré sur", r.operator],
    ["Le", day(r.paidAt)],
    ...(r.hideAmount ? [] : [["Reçu n°", r.reference] as [string, string]]),
  ];
  // The card: where and when, and the receipt number.
  const top = 1040;
  g.fillStyle = t.card;
  roundRect(g, 90, top, W - 180, 40 + rows.length * 86 + 4, 40);
  g.fill();
  g.strokeStyle = t.line;
  g.lineWidth = 2;
  g.stroke();
  rows.forEach(([name, value], i) => {
    const ry = top + 70 + i * 86;
    g.font = `500 34px ${body}`;
    g.fillStyle = t.muted;
    g.textAlign = "left";
    g.fillText(name, 140, ry + 12);
    g.font = `700 34px ${display}`;
    g.fillStyle = t.text;
    g.textAlign = "right";
    g.fillText(value.replace(/\u00a0/g, " "), W - 140, ry + 12);
    if (i < rows.length - 1) {
      g.fillStyle = t.line;
      g.fillRect(140, ry + 46, W - 280, 2);
    }
  });
  g.textAlign = "left";

  // The call to action.
  const cta = 1440;
  g.fillStyle = "#5B3DF5";
  roundRect(g, 90, cta, W - 180, 300, 40);
  g.fill();
  g.fillStyle = "#fff";
  g.font = `700 46px ${display}`;
  g.fillText("Ton audience vaut de l’argent.", 140, cta + 100);
  g.fillText("Tes vues, payées.", 140, cta + 156);
  g.fillStyle = "#D9D2FF";
  g.font = `500 32px ${body}`;
  g.fillText("viewzo.app", 140, cta + 236);

  if (!r.hideAmount) {
    g.fillStyle = t.muted;
    g.font = `500 26px ${body}`;
    g.textAlign = "center";
    g.fillText(`Vérifier ce reçu : viewzo.app/verifier · ${r.reference}`, W / 2, 1830);
  }

  return new Promise((done, fail) =>
    c.toBlob((b) => (b ? done(b) : fail(new Error("Image impossible"))), "image/png"),
  );
}

/** Opens the share sheet with the image (phones), else saves it. */
export async function shareImage(blob: Blob, name: string) {
  const file = new File([blob], name, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return "shared" as const;
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancelled" as const;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "saved" as const;
}
