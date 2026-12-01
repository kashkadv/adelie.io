import { describe, expect, it } from 'vitest';
import { fitDepth, typicalFocal, zoneShape, type Pt } from './zone-shape';

const W = 1728;
const H = 1152;

/** A rug lying on the floor seen by a camera 120 cm high, pitched down, turned by yaw: its 4 corners on the photo. */
function photograph(
  widthCm: number,
  depthCm: number,
  o: { f: number; yawDeg: number; pitchDeg?: number; at?: [number, number] },
): Pt[] {
  const pitch = ((o.pitchDeg ?? 18) * Math.PI) / 180;
  const yaw = (o.yawDeg * Math.PI) / 180;
  const [cx, cz] = o.at ?? [0, 350];
  // far-left, far-right, near-right, near-left on the floor (x right, z away from the camera)
  const local: [number, number][] = [
    [-widthCm / 2, depthCm / 2],
    [widthCm / 2, depthCm / 2],
    [widthCm / 2, -depthCm / 2],
    [-widthCm / 2, -depthCm / 2],
  ];
  return local.map(([lx, lz]) => {
    const x = cx + lx * Math.cos(yaw) - lz * Math.sin(yaw);
    const z = cz + lx * Math.sin(yaw) + lz * Math.cos(yaw);
    const y = -120; // the floor, under the camera
    // the camera pitched down: rotate about x
    const yc = y * Math.cos(pitch) + z * Math.sin(pitch);
    const zc = -y * Math.sin(pitch) + z * Math.cos(pitch);
    return [W / 2 + (o.f * x) / zc, H / 2 - (o.f * yc) / zc];
  });
}

describe('zoneShape', () => {
  it('measures the proportions of a turned rug from its corners alone', () => {
    const q = photograph(150, 200, { f: 1300, yawDeg: 25 });
    const s = zoneShape(q, W, H)!;
    expect(s.measured).toBe(true);
    expect(s.ratio).toBeCloseTo(150 / 200, 2);
  });

  it('estimates a rug facing the camera with a typical lens', () => {
    const q = photograph(150, 200, { f: typicalFocal(W, H), yawDeg: 0 });
    const s = zoneShape(q, W, H)!;
    expect(s.measured).toBe(false);
    expect(s.ratio).toBeCloseTo(150 / 200, 2);
    // the scene's real lens 55..75°: the estimate is off by up to about a fifth (the hint says so)
    for (const fov of [55, 75]) {
      const f = W / 2 / Math.tan(((fov / 2) * Math.PI) / 180);
      const s2 = zoneShape(photograph(150, 200, { f, yawDeg: 0 }), W, H)!;
      expect(Math.abs(s2.ratio / (150 / 200) - 1)).toBeLessThan(0.21);
    }
  });

  it('tells a quad that cannot lie on the floor as a rectangle', () => {
    // level far and near edges, both sides leaning hard the same way: they meet far off to the side
    const q: Pt[] = [
      [700, 700],
      [900, 700],
      [600, 1000],
      [300, 1000],
    ];
    expect(zoneShape(q, W, H)!.skewed).toBe(true);
    // a rug simply lying right of the middle, its left side nearly upright, is no skew
    const right = photograph(150, 200, { f: typicalFocal(W, H), yawDeg: 0, at: [120, 350] });
    expect(zoneShape(right, W, H)!.skewed).toBe(false);
  });

  it('keeps to the typical lens when the far and near edges are nearly level (a pixel would swing a measured one)', () => {
    // the owner's zone from the screenshot of 2026-12-01: read "200 x 63 cm" with a lens taken from a 1-2° tilt
    const q: Pt[] = [
      [350, 327],
      [575, 320],
      [722, 473],
      [262, 498],
    ];
    const s = zoneShape(q, 1061, 707)!;
    expect(s.measured).toBe(false);
    expect(200 / s.ratio).toBeGreaterThan(300); // deep, as it looks - not 63
  });
});

describe('fitDepth', () => {
  it('moves the near corners so the zone takes the product proportions, the far edge kept', () => {
    const q = photograph(150, 300, { f: 1300, yawDeg: 35 });
    const fitted = fitDepth(q, W, H, 150 / 200)!;
    expect(fitted[0]).toEqual(q[0]);
    expect(fitted[1]).toEqual(q[1]);
    expect(zoneShape(fitted, W, H)!.ratio).toBeCloseTo(150 / 200, 2);
  });
});
