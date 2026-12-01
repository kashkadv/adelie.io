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

/** The area grown (k > 1) around its middle. */
export function grow(corners: Pt[], k: number): Pt[] {
  const cx = corners.reduce((a, p) => a + p[0], 0) / corners.length;
  const cy = corners.reduce((a, p) => a + p[1], 0) / corners.length;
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

/**
 * Whether the rug lies where the owner put it: of the blob that differs from the room (the rug), the share outside the
 * zone (grown a little for loose strands and the shadow), and the share of the zone it covers.
 */
export function footprintFit(
  blob: Uint8Array,
  w: number,
  h: number,
  zone: Pt[],
): { outside: number; covered: number; ok: boolean } {
  const loose = grow(zone, 1.08);
  let size = 0;
  let out = 0;
  let inZone = 0;
  let zoneSize = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const z = insidePolygon(zone, x + 0.5, y + 0.5);
      if (z) zoneSize++;
      if (!blob[i]) continue;
      size++;
      if (z) inZone++;
      else if (!insidePolygon(loose, x + 0.5, y + 0.5)) out++;
    }
  }
  const outside = size ? out / size : 1;
  const covered = zoneSize ? inZone / zoneSize : 0;
  // tuned on 4 frames of the flower rug (2026-12-01): the two near the zone 8-9 % outside and 79-80 % covered, the
  // two that spread 16 % and 28 % outside
  return { outside, covered, ok: outside < 0.12 && covered > 0.7 };
}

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
 * How thick it looks - the base and the pile apart (owner, 2026-12-01: "two parts - the base's thickness and the pile's
 * height"). The pile's height is told apart from the footprint (test 2026-12-01, the owner's pick "b"): "a few
 * centimetres of overhang only" made it flat, a free description of volume made the model lay it wider; high and
 * plush, with only the strands' tips past the outline, kept both.
 */
export function volumeText(baseMm: number, pileMm: number): string {
  const base = baseMm >= 8 ? ' Its edges stand a little above the floor.' : '';
  if (pileMm <= 0)
    return `It is a flat weave: it lies close to the floor, with a soft shadow under its edges.${base}`;
  if (pileMm < 20)
    return `It has a short dense pile: a soft surface with a little depth and a soft shadow under its edges.${base}`;
  return (
    `It is a thick, plush long-pile rug: its wool pile stands about ${cmText(pileMm)} high above the floor, full and ` +
    'fluffy, with deep shading between the strands and a soft shadow under the rug - it must look high and soft, ' +
    'never flat. The shape is where its base lies; only the tips of the strands may reach a little past it.'
  );
}

/**
 * The words for the model (owner's pick, test 2026-12-01, a 70x150 runner beside the sofa, Pro): image 1 the clean
 * room to edit, image 2 the same room with the zone filled SOLID magenta - the footprint, image 3 the product. The
 * photo's top is said in words: a cyan line for it on the map got copied onto the floor; words kept the flower rug's
 * orientation 2 of 2. The runner lay along the zone, fringe on the short ends, 1 of 2 exactly and 1 a little
 * wider; the tinted zone (one photo) had laid the same runner twice as large, across, in the middle of the room. A
 * mock-up with the photo pasted in held the size too, but the model reused its pixels (a flat "sticker"); a solid
 * shape gives the footprint with nothing to copy.
 * Images: 1 the room, 2 the map, 3 the main photo, 4.. close-ups (optional).
 */
/** Product kinds that get their own words (owner, 2026-12-01: "different prompts for different products"). */
export type ProductKind = 'rug' | 'runner';

/**
 * A runner when the long side is 1.8x the short one or more. Narrow zones came out much wider (a 70x150 and an 80x160
 * runner laid ~2x wide, 2026-12-01) while a 120x180 rug lay exactly: to the model a rug before a sofa is a wide rug.
 */
export const productKind = (widthCm: number, lengthCm: number): ProductKind =>
  Math.max(widthCm, lengthCm) >= 1.8 * Math.min(widthCm, lengthCm) ? 'runner' : 'rug';

/** The kind's own words: what the product is and the shape to keep. */
export function kindText(kind: ProductKind, short: number, long: number): string {
  if (kind === 'runner') {
    const times = Math.round((long / short) * 10) / 10;
    return (
      `It is a narrow RUNNER (a long hallway rug), ${times} times as long as it is wide - much narrower than a usual ` +
      'living-room rug. Keep it that narrow: its width is exactly the short side of the magenta shape, never wider; ' +
      'its length runs along the long side of the shape. Do not turn it into a wide rug.'
    );
  }
  return 'It is a rug of these proportions; keep its width and length exactly as the shape shows.';
}

export function placementPrompt(p: PromptInput): string {
  const long = Math.max(p.widthCm, p.lengthCm);
  const short = Math.min(p.widthCm, p.lengthCm);
  const fringed = fringeEdges(p.fringe, p.photo);
  const refs = Math.max(0, Math.min(MAX_REFS, Math.round(p.refs)));
  const fringeText =
    fringed.length === 0
      ? 'It has no fringe.'
      : `It has a fringe about ${p.fringeCm} cm long ONLY on its two ${p.fringe === 'short' ? 'short ends' : 'long edges'} ` +
        `(${fringed.map((e) => EDGE_WORDS[photoEdgeOnArea(e, p.turn)]).join(' and ')} of the shape); the other two edges are plain.`;
  return [
    'Edit image 1 (a room photo). Put the handmade wool rug shown in image 3 on the floor so that it lies EXACTLY where',
    "the solid magenta shape is in image 2: the magenta shape is the rug's exact footprint - its four corners are the",
    `rug's four corners. The rug is ${short} x ${long} cm, which is exactly the size of that shape in this room. Do not`,
    'make it larger, wider, smaller, do not rotate or move it.',
    kindText(productKind(p.widthCm, p.lengthCm), short, long),
    "The rug must stay within the magenta shape: it may reach past its edges by no more than 10-15% of the shape's size",
    '(fringe and pile tips included), never more. If you are unsure, keep it slightly smaller rather than larger.',
    `Orientation: the top edge of image 3 lies along ${EDGE_WORDS[photoEdgeOnArea(0, p.turn)]} of the shape, and its`,
    `bottom edge along ${EDGE_WORDS[photoEdgeOnArea(2, p.turn)]}; do not rotate or mirror the drawing.`,
    refs === 1
      ? 'Image 4 is a close-up of the same rug, for its texture only.'
      : refs > 1
        ? `Images 4-${3 + refs} are close-ups of the same rug, for its texture only.`
        : '',
    "Keep the rug's pattern and colours identical to image 3: every shape in the same place, size and colour.",
    volumeText(p.baseMm, p.pileMm),
    fringeText,
    p.notesEn,
    'Image 2 is only a map for you: the result must contain no magenta and no marks. Keep',
    'everything else in image 1 unchanged.',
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
