import { describe, expect, it } from 'vitest';
import { vanishingPoint, type Pt } from './scene-floor.js';

const toward = (vp: Pt, from: Pt, t: number): [Pt, Pt] => [
  from,
  [from[0] + (vp[0] - from[0]) * t, from[1] + (vp[1] - from[1]) * t],
];

describe('vanishingPoint', () => {
  it('finds where the floor lines meet, a stray line (a sofa edge) left out', () => {
    const vp: Pt = [716, 351];
    const lines: [Pt, Pt][] = [
      toward(vp, [380, 1150], 0.6),
      toward(vp, [540, 1150], 0.5),
      toward(vp, [670, 1150], 0.55),
      toward(vp, [940, 1150], 0.6),
      toward(vp, [1230, 1150], 0.5),
      toward(vp, [1510, 1150], 0.45),
      // along a sofa's edge, nowhere near the point
      [
        [250, 1130],
        [630, 820],
      ],
    ];
    const r = vanishingPoint(lines, 1728)!;
    expect(r.used).toBe(6);
    expect(r.vp[0]).toBeCloseTo(716, 0);
    expect(r.vp[1]).toBeCloseTo(351, 0);
  });

  it('gives up on parallel or too few lines', () => {
    expect(
      vanishingPoint(
        [
          [
            [0, 0],
            [0, 10],
          ],
          [
            [5, 0],
            [5, 10],
          ],
        ],
        100,
      ),
    ).toBeNull();
    expect(vanishingPoint([], 100)).toBeNull();
  });
});
