/**
 * "Product in a scene" (ADR-0043): what the owner sends to place a flat product on a scene's floor, checked before it
 * becomes a PC job.
 */
export const TURNS = [0, 90, 180, 270] as const;
/** Where the product has a fringe (drawn by the model only there): none, its two short ends, its two long edges. */
export const FRINGES = ['none', 'short', 'long'] as const;
export type Fringe = (typeof FRINGES)[number];
export type Turn = (typeof TURNS)[number];

export interface Placement {
  widthCm: number;
  lengthCm: number;
  /** The whole thickness, base + pile (the PC's recipe takes this one). */
  thicknessMm: number;
  /** The woven base (owner, 2026-12-01: base and pile are two things - a gunia's base is thin, its pile long). */
  baseMm: number;
  /** The pile's height above the base; 0 = no pile (a flat weave). */
  pileMm: number;
  /** The product's 4 corners on the floor, as shares of the frame: far-left, far-right, near-right, near-left. */
  corners: [number, number][];
  turn: Turn;
  fringe: Fringe;
  /** The fringe's length, cm (when there is one). */
  fringeCm: number;
  /** The owner's wish for this frame, in any language ("the fringe is white and long"). */
  notes: string;
  count: number;
}

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN);

/** The placement, or the name of the first field that is wrong. */
export function parsePlacement(
  b: Record<string, unknown> | undefined,
): { ok: true; placement: Placement } | { ok: false; error: string } {
  const widthCm = Math.round(num(b?.['widthCm']));
  const lengthCm = Math.round(num(b?.['lengthCm']));
  // an older form sends only thicknessMm: all of it is the base
  const baseMm = Math.round(num(b?.['baseMm'] ?? b?.['thicknessMm'] ?? 5));
  const pileMm = Math.round(num(b?.['pileMm'] ?? 0));
  if (!(widthCm >= 10 && widthCm <= 600)) return { ok: false, error: 'widthCm' };
  if (!(lengthCm >= 10 && lengthCm <= 600)) return { ok: false, error: 'lengthCm' };
  if (!(baseMm >= 1 && baseMm <= 80)) return { ok: false, error: 'baseMm' };
  if (!(pileMm >= 0 && pileMm <= 150)) return { ok: false, error: 'pileMm' };
  const raw = b?.['corners'];
  if (!Array.isArray(raw) || raw.length !== 4) return { ok: false, error: 'corners' };
  const corners: [number, number][] = [];
  for (const c of raw) {
    const x = num(Array.isArray(c) ? c[0] : NaN);
    const y = num(Array.isArray(c) ? c[1] : NaN);
    // a corner may sit a little outside the frame (a rug cut by the frame edge), not far away
    if (!(x >= -0.5 && x <= 1.5 && y >= -0.5 && y <= 1.5)) return { ok: false, error: 'corners' };
    corners.push([Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4]);
  }
  // the quad must have an area (not 4 points on a line) and its far edge above its near edge
  const area =
    0.5 *
    Math.abs(
      corners.reduce((s, [x, y], i) => {
        const [nx, ny] = corners[(i + 1) % 4]!;
        return s + x * ny - nx * y;
      }, 0),
    );
  if (area < 0.002) return { ok: false, error: 'corners' };
  const turn = num(b?.['turn'] ?? 0);
  if (!(TURNS as readonly number[]).includes(turn)) return { ok: false, error: 'turn' };
  const count = num(b?.['count'] ?? 1);
  if (![1, 2, 3, 4].includes(count)) return { ok: false, error: 'count' };
  const fringe = (b?.['fringe'] ?? 'none') as Fringe;
  if (!FRINGES.includes(fringe)) return { ok: false, error: 'fringe' };
  const fringeCm = fringe === 'none' ? 0 : Math.round(num(b?.['fringeCm'] ?? 5));
  if (fringe !== 'none' && !(fringeCm >= 1 && fringeCm <= 30))
    return { ok: false, error: 'fringeCm' };
  const notes = typeof b?.['notes'] === 'string' ? b['notes'].trim().slice(0, 300) : '';
  return {
    ok: true,
    placement: {
      widthCm,
      lengthCm,
      thicknessMm: baseMm + pileMm,
      baseMm,
      pileMm,
      corners,
      turn: turn as Turn,
      fringe,
      fringeCm,
      notes,
      count,
    },
  };
}

/** The photo URLs of a product, the stored list first, then the old single image (until the next sync). */
export function productPhotos(p: { imageUrls: string[]; imageUrl: string | null }): string[] {
  const all = [...p.imageUrls, ...(p.imageUrl ? [p.imageUrl] : [])];
  return [...new Set(all.filter((u) => /^https:\/\//i.test(u)))];
}
