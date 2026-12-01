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
  // The lens from the corners themselves - the two sides at right angles on the floor:
  // (h11 h12 + h21 h22) / f^2 + h31 h32 = 0. Only when BOTH pairs of opposite edges clearly converge: with the far and
  // near edges nearly parallel (a zone facing the camera) a pixel's slip changes that lens many times over - owner,
  // 2026-12-01: a zone 1-2° off level read "200 x 63 cm". Then a typical lens, an estimate.
  let f = typicalFocal(w, h);
  let measured = false;
  let skewed = false;
  const converge = (a: Pt, b: Pt, c: Pt, d: Pt) => {
    const t1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const t2 = Math.atan2(c[1] - d[1], c[0] - d[0]);
    let diff = Math.abs(t1 - t2) % Math.PI;
    if (diff > Math.PI / 2) diff = Math.PI - diff;
    return diff > (5 * Math.PI) / 180;
  };
  const [p0, p1, p2, p3] = q as [Pt, Pt, Pt, Pt];
  if (converge(p0, p1, p2, p3) && converge(p0, p3, p2, p1)) {
    const f2 = -(h11 * h12 + h21 * h22) / (h31 * h32);
    const long = Math.max(w, h);
    if (f2 > 0 && Math.sqrt(f2) > 0.3 * long && Math.sqrt(f2) < 3 * long) {
      f = Math.sqrt(f2);
      measured = true;
    } else if (f2 <= 0) skewed = true;
  } else {
    // A zone facing the camera: its far and near edges level, so its sides run straight away from the camera and meet
    // on the horizon above the photo's middle. Meeting far to one side, they cannot be a rug lying there (the chalet
    // zone of 2026-12-01: one side upright, the other leaning out).
    const [x0, y0] = p0;
    const [x3, y3] = p3;
    const [x1, y1] = p1;
    const [x2, y2] = p2;
    const den = (x0 - x3) * (y1 - y2) - (y0 - y3) * (x1 - x2);
    if (Math.abs(den) > 1e-9) {
      const a = x0 * y3 - y0 * x3;
      const b = x1 * y2 - y1 * x2;
      const vx = (a * (x1 - x2) - (x0 - x3) * b) / den;
      if (Math.abs(vx) > 0.3 * w) skewed = true;
    }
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
