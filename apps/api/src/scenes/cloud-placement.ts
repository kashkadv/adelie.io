/**
 * "Place a product" in the cloud (ADR-0044): what Nano Banana is told and shown, built from the editor's data
 * (ADR-0043) - the pure part, without images or the network.
 */
import type { Fringe, Turn } from './product-shot.js';

export type Pt = [number, number];

/** The area's edges, in the corners' order: far-left→far-right, →near-right, →near-left, →far-left. */
export const EDGES = ['far', 'right', 'near', 'left'] as const;
export type Edge = (typeof EDGES)[number];

/**
 * Corner i of the photo (top-left, top-right, bottom-right, bottom-left) lands on corner (i + 3·turn/90) of the area,
 * as the editor's overlay and the PC turn it.
 */
export function photoCornersOnArea(corners: Pt[], turn: Turn): Pt[] {
  const k = turn / 90;
  return [0, 1, 2, 3].map((i) => corners[(i + 3 * k) % 4]!);
}

/** The area's edge that photo edge i (0 top, 1 right, 2 bottom, 3 left) lands on. */
export const photoEdgeOnArea = (i: number, turn: Turn): Edge => EDGES[(i + 3 * (turn / 90)) % 4]!;

/** The photo edges with a fringe: the product's long side is the photo's longer side (as the editor draws it). */
export function fringeEdges(fringe: Fringe, photo: { w: number; h: number }): number[] {
  if (fringe === 'none') return [];
  const longAcross = photo.w >= photo.h;
  return (fringe === 'long') === longAcross ? [0, 2] : [1, 3];
}

/** The homography taking 4 points to 4 points (as 8 numbers a..h: u = (ax+by+c)/(gx+hy+1), v = (dx+ey+f)/(…)). */
export function homography(src: Pt[], dst: Pt[]): number[] | null {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!;
    const [u, v] = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let best = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[best]![c]!)) best = r;
    if (Math.abs(A[best]![c]!) < 1e-12) return null;
    [A[c], A[best]] = [A[best]!, A[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let k = c; k < 9; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return A.map((row, i) => row[8]! / row[i]!);
}

export function applyHomography(h: number[], x: number, y: number): Pt {
  const w = h[6]! * x + h[7]! * y + 1;
  return [(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w];
}

/** The area grown around its middle (the model may put the product a little larger: it corrects the proportions). */
export function grow(corners: Pt[], k: number): Pt[] {
  const cx = corners.reduce((s, p) => s + p[0], 0) / corners.length;
  const cy = corners.reduce((s, p) => s + p[1], 0) / corners.length;
  return corners.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
}

export function insidePolygon(poly: Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const polygonArea = (p: Pt[]) =>
  0.5 *
  Math.abs(
    p.reduce((s, [x, y], i) => {
      const [nx, ny] = p[(i + 1) % p.length]!;
      return s + x * ny - nx * y;
    }, 0),
  );

/** The aspect ratios Nano Banana makes; the frame is asked in the one nearest to the scene's. */
export const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

export function nearestAspect(width: number, height: number): string {
  const r = Math.log(width / height);
  let best = ASPECTS[0]!;
  for (const a of ASPECTS) {
    const [w, h] = a.split(':').map(Number) as [number, number];
    const [bw, bh] = best.split(':').map(Number) as [number, number];
    if (Math.abs(Math.log(w / h) - r) < Math.abs(Math.log(bw / bh) - r)) best = a;
  }
  return best;
}

const EDGE_WORDS: Record<Edge, string> = {
  far: 'the far edge (away from the camera)',
  right: 'the right edge',
  near: 'the near edge (toward the camera)',
  left: 'the left edge',
};

export interface PromptInput {
  widthCm: number;
  lengthCm: number;
  baseMm: number;
  pileMm: number;
  turn: Turn;
  fringe: Fringe;
  fringeCm: number;
  /** The product photo's size (which side is longer decides "short" and "long" edges). */
  photo: { w: number; h: number };
  /** The owner's wish, already in English. */
  notesEn: string;
  /** How many more photos of the same product follow the main one (other views, close-ups); 0..MAX_REFS. */
  refs: number;
}

/** Extra product photos per request: with the main photo, the room, the map and the mock-up - within Gemini's 14. */
export const MAX_REFS = 5;

const cmText = (mm: number) => `${Math.round(mm / 5) / 2} cm`;

/**
 * How thick it looks - the base and the pile apart (owner, 2026-12-01: a gunia placed at "10 mm" looked a little flat;
 * a gunia's base is thin and its pile long, a lizhnyk is all base). The model takes millimetres literally and the
 * mock-up is flat, so the pile is described as volume.
 */
export function volumeText(baseMm: number, pileMm: number): string {
  const base =
    baseMm < 8
      ? `Its woven base is thin, about ${baseMm} mm`
      : `Its woven base is about ${baseMm} mm thick: the edges stand visibly above the floor with a soft side`;
  if (pileMm <= 0)
    return `${base}; it has no pile - a flat weave lying close to the floor, with a soft shadow under its edges.`;
  if (pileMm < 20)
    return `${base}, with a short dense pile about ${pileMm} mm high on top: a soft surface with a little depth and a soft shadow under the edges.`;
  return (
    `${base}, with a long shaggy pile: strands about ${cmText(pileMm)} long standing up from it and lying over each other. ` +
    'Show its full volume - raised, rounded, irregular edges with strands hanging over them onto the floor, depth and ' +
    'shading between the strands, and a soft shadow under the edges. It must not look flat or printed on the floor.'
  );
}

/**
 * The words for the model. Tested 2026-12-01: without saying where the photo's top goes the model redraws a free
 * pattern (leaves moved, once mirrored); with the area, the top edge and the mock-up it kept the drawing and the size.
 */
export function placementPrompt(p: PromptInput): string {
  const long = Math.max(p.widthCm, p.lengthCm);
  const short = Math.min(p.widthCm, p.lengthCm);
  const top = EDGE_WORDS[photoEdgeOnArea(0, p.turn)];
  const fringed = fringeEdges(p.fringe, p.photo);
  const fringeText =
    fringed.length === 0
      ? 'It has no fringe: all its edges are plain, exactly as in the photo.'
      : `It has a fringe about ${p.fringeCm} cm long ONLY on its two ${p.fringe === 'short' ? 'short ends' : 'long edges'} ` +
        `(in the area: ${fringed.map((e) => EDGE_WORDS[photoEdgeOnArea(e, p.turn)]).join(' and ')}); ` +
        'the other two edges are plain.';
  const refs = Math.max(0, Math.min(MAX_REFS, Math.round(p.refs)));
  const room = 2 + refs;
  return [
    `Image 1 is the main photo of a handmade wool product (a rug) seen from above, ${short} x ${long} cm.`,
    refs === 1
      ? 'Image 2 is another photo of the SAME product (another view or a close-up): use it only for the texture, edges and colours.'
      : refs > 1
        ? `Images 2-${1 + refs} are more photos of the SAME product (other views, close-ups): use them only for the texture, edges and colours.`
        : '',
    `Image ${room} is a room. Image ${room + 1} is the same room with the target area on the floor outlined in red; the blue line marks the edge where the TOP of the main product photo goes.`,
    `Image ${room + 2} is a rough mock-up: the main photo pasted flat into exactly that area. It shows the exact position, size, orientation and perspective the product must have - it is flat only as a guide, the real product has its own thickness.`,
    `Place exactly this product lying flat on the floor of image ${room} so that its outline matches the red area and the mock-up: the same corners, not larger, not smaller, not moved.`,
    `Orientation: the top of the main photo is at ${top}, as in the mock-up; do not rotate or mirror it.`,
    'Keep the product identical to image 1: the same drawing - every shape in the same place, size and colour - the same pile or weave texture and the same colours.',
    volumeText(p.baseMm, p.pileMm),
    fringeText,
    p.notesEn,
    "A soft contact shadow, the room's light on the product. Do not draw any lines or marks. Do not change anything else in the room. Photorealistic interior photo.",
  ]
    .filter(Boolean)
    .join(' ');
}

/** Cost in millionths of a dollar from prices per million tokens. */
export const imageCostMicros = (
  usage: { inputTokens: number; outputTokens: number },
  price: { input: number; output: number },
) => Math.round(usage.inputTokens * price.input + usage.outputTokens * price.output);

/** Reads a Gemini generateContent answer: the image, or why there is none. */
export function readGeminiImage(body: unknown):
  | {
      ok: true;
      data: Buffer;
      mime: string;
      usage: { inputTokens: number; outputTokens: number };
    }
  | { ok: false; error: string; usage: { inputTokens: number; outputTokens: number } } {
  const b = (body ?? {}) as {
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
    candidates?: {
      finishReason?: string;
      content?: {
        parts?: { inlineData?: { mimeType?: string; data?: string }; text?: string }[];
      };
    }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };
  const usage = {
    inputTokens: b.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: b.usageMetadata?.candidatesTokenCount ?? 0,
  };
  if (b.error?.message) return { ok: false, error: b.error.message.slice(0, 500), usage };
  if (b.promptFeedback?.blockReason)
    return { ok: false, error: `blocked: ${b.promptFeedback.blockReason}`, usage };
  const c = b.candidates?.[0];
  const img = c?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
  if (!img?.data) {
    const text = c?.content?.parts?.find((p) => p.text)?.text;
    return {
      ok: false,
      error: `no image (${c?.finishReason ?? 'no answer'})${text ? `: ${text.slice(0, 200)}` : ''}`,
      usage,
    };
  }
  return {
    ok: true,
    data: Buffer.from(img.data, 'base64'),
    mime: img.mimeType ?? 'image/png',
    usage,
  };
}
