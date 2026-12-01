/**
 * The shape of the owner's zone on the floor (ADR-0044): 4 corners on the photo are a rectangle seen in perspective;
 * with the camera's focal length its true proportions come back. Owner, 2026-12-01: "can I see the zone's proportions,
 * to know whether we hit the size I typed?"
 *
 * Corners in pixels of the shown photo: far-left, far-right, near-right, near-left. Width = along the far edge.
 */
export type Pt = [number, number];

/** The homography taking the unit square (0,0) (1,0) (1,1) (0,1) to 4 points, as a 3x3 row-major matrix (h33 = 1). */
export function squareTo(q: Pt[]): number[] | null {
  const A: number[][] = [];
  const src: Pt[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!;
    const [u, v] = q[i]!;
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
  return [...A.map((row, i) => row[8]! / row[i]!), 1];
}

export function apply(h: number[], x: number, y: number): Pt {
  const w = h[6]! * x + h[7]! * y + h[8]!;
  return [(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w];
}

/**
 * A typical lens of our generated interiors when the corners cannot tell it (a zone facing the camera: its far and
 * near edges level) - 65° across the photo's longer side.
 */
export const typicalFocal = (w: number, h: number) =>
  Math.max(w, h) / 2 / Math.tan((65 / 2) * (Math.PI / 180));

export interface ZoneShape {
  /** Width (along the far edge) to depth, on the floor. */
  ratio: number;
  /**
   * The focal length came from the corners themselves - exact. Else a typical lens: an estimate, off by up to ~20 % for
   * a scene shot at 55-75° (tested).
   */
  measured: boolean;
  /** The corners cannot be a rectangle lying on the floor. */
  skewed: boolean;
  /** The homography (unit square -> photo px, centred) to move the corners by. */
  h: number[];
}

/** The zone's true proportions from its 4 corners on a photo of w x h px. */
export function zoneShape(corners: Pt[], w: number, h: number): ZoneShape | null {
  // centred on the photo: the camera looks through its middle
  const q = corners.map(([x, y]) => [x - w / 2, y - h / 2] as Pt);
  const H = squareTo(q);
  if (!H) return null;
  const [h11, h12, , h21, h22, , h31, h32] = H as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // the two sides are at right angles on the floor: (h11 h12 + h21 h22) / f^2 + h31 h32 = 0
  const tiny = 1e-9 * Math.max(w, h);
  let f = typicalFocal(w, h);
  let measured = false;
  let skewed = false;
  if (Math.abs(h31 * h32) > tiny * 1e-6) {
    const f2 = -(h11 * h12 + h21 * h22) / (h31 * h32);
    const long = Math.max(w, h);
    if (f2 > 0 && Math.sqrt(f2) > 0.25 * long && Math.sqrt(f2) < 4 * long) {
      f = Math.sqrt(f2);
      measured = true;
    } else if (f2 <= 0) skewed = true;
  }
  const n1 = Math.hypot(h11 / f, h21 / f, h31);
  const n2 = Math.hypot(h12 / f, h22 / f, h32);
  if (!n1 || !n2) return null;
  return { ratio: n1 / n2, measured, skewed, h: H };
}

/**
 * The near corners moved so that the zone has the product's proportions (width along the far edge : depth), the far
 * edge kept - in the floor's own perspective. Returns corners in the same px as given.
 */
export function fitDepth(corners: Pt[], w: number, h: number, productRatio: number): Pt[] | null {
  const shape = zoneShape(corners, w, h);
  if (!shape || !(productRatio > 0)) return null;
  // the zone's depth is 1 on the unit square; the product's depth there is ratio / productRatio
  const v = shape.ratio / productRatio;
  const back = ([x, y]: Pt): Pt => [x + w / 2, y + h / 2];
  return [corners[0]!, corners[1]!, back(apply(shape.h, 1, v)), back(apply(shape.h, 0, v))];
}
