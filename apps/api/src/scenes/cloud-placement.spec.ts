import { describe, expect, it } from 'vitest';
import {
  applyHomography,
  kindText,
  productKind,
  footprintFit,
  fringeEdges,
  homography,
  imageCostMicros,
  nearestAspect,
  photoCornersOnArea,
  photoEdgeOnArea,
  placementPrompt,
  readGeminiImage,
  volumeText,
  type Pt,
} from './cloud-placement.js';

const area: Pt[] = [
  [0.3, 0.7],
  [0.5, 0.7],
  [0.65, 0.88],
  [0.25, 0.88],
];

describe('orientation', () => {
  it('puts the photo top on the far edge unturned, and moves it on with each turn', () => {
    expect(photoEdgeOnArea(0, 0)).toBe('far');
    expect(photoEdgeOnArea(0, 90)).toBe('left');
    expect(photoEdgeOnArea(0, 180)).toBe('near');
    expect(photoEdgeOnArea(0, 270)).toBe('right');
    // as the editor's overlay: photo corner i on area corner (i + 3k) % 4
    expect(photoCornersOnArea(area, 90)[0]).toEqual(area[3]);
  });

  it('finds the fringed photo edges from the longer side', () => {
    expect(fringeEdges('short', { w: 900, h: 1200 })).toEqual([0, 2]);
    expect(fringeEdges('long', { w: 900, h: 1200 })).toEqual([1, 3]);
    expect(fringeEdges('none', { w: 900, h: 1200 })).toEqual([]);
  });
});

describe('homography', () => {
  it('maps the corners onto the corners', () => {
    const src: Pt[] = [
      [0, 0],
      [100, 0],
      [100, 200],
      [0, 200],
    ];
    const h = homography(src, area)!;
    const [x, y] = applyHomography(h, 100, 200);
    expect(x).toBeCloseTo(0.65);
    expect(y).toBeCloseTo(0.88);
    expect(homography(src, [area[0]!, area[0]!, area[0]!, area[0]!])).toBeNull();
  });
});

describe('placementPrompt', () => {
  const base = {
    widthCm: 200,
    lengthCm: 220,
    baseMm: 6,
    pileMm: 0,
    turn: 0 as const,
    fringe: 'none' as const,
    fringeCm: 0,
    photo: { w: 900, h: 1200 },
    notesEn: '',
    refs: 0,
  };

  it('is an edit of the room by the solid footprint on the map, its size', () => {
    const p = placementPrompt(base);
    expect(p.startsWith('Edit image 1 (a room photo).')).toBe(true);
    expect(p).toContain("the magenta shape is the rug's exact footprint");
    expect(p).toContain('200 x 220 cm, which is exactly the size of that shape');
    expect(p).toContain(
      'the top edge of image 3 lies along the far edge (away from the camera) of the shape',
    );
    expect(p).not.toContain('cyan');
    expect(p).toContain('by no more than 10-15% of the shape');
    expect(p).toContain('no magenta and no marks');
    expect(p).toContain('no fringe');
    expect(p).not.toContain('close-up');
  });

  it('names the close-ups after the main photo', () => {
    expect(placementPrompt({ ...base, refs: 1 })).toContain('Image 4 is a close-up');
    expect(placementPrompt({ ...base, refs: 2 })).toContain('Images 4-5 are close-ups');
  });

  it('names the fringed edges of the shape', () => {
    const p = placementPrompt({ ...base, fringe: 'short', fringeCm: 6, turn: 90 });
    expect(p).toContain('ONLY on its two short ends');
    expect(p).toContain('the left edge and the right edge of the shape');
  });
});

describe('nearestAspect', () => {
  it('picks the supported ratio nearest to the scene', () => {
    expect(nearestAspect(1728, 1152)).toBe('3:2');
    expect(nearestAspect(832, 1248)).toBe('2:3');
    expect(nearestAspect(1000, 1000)).toBe('1:1');
  });
});

describe('readGeminiImage', () => {
  it('takes the image and the tokens', () => {
    const r = readGeminiImage({
      candidates: [
        { content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } },
      ],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 1680 },
    });
    expect(r.ok && [...r.data]).toEqual([1, 2, 3]);
    expect(r.usage).toEqual({ inputTokens: 900, outputTokens: 1680 });
    expect(imageCostMicros(r.usage, { input: 0.5, output: 60 })).toBe(101_250);
  });

  it('says why there is no image', () => {
    expect(readGeminiImage({ promptFeedback: { blockReason: 'SAFETY' } })).toMatchObject({
      ok: false,
      error: 'blocked: SAFETY',
    });
    expect(
      readGeminiImage({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'no' }] } }],
      }),
    ).toMatchObject({ ok: false, error: 'no image (STOP): no' });
  });
});

describe('volumeText', () => {
  it('tells the base and the pile apart; a long pile high, only its tips past the outline', () => {
    expect(volumeText(4, 0)).toContain('flat weave');
    expect(volumeText(10, 0)).toContain('edges stand a little above the floor');
    expect(volumeText(5, 10)).toContain('short dense pile');
    const gunia = volumeText(5, 150);
    expect(gunia).toContain('stands about 15 cm high');
    expect(gunia).toContain('only the tips of the strands may reach a little past it');
  });
});

describe('footprintFit', () => {
  const w = 100;
  const h = 100;
  const zone: [number, number][] = [
    [30, 30],
    [70, 30],
    [70, 70],
    [30, 70],
  ];
  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w;
      const y = (i - x) / w;
      return x >= x0 && x < x1 && y >= y0 && y < y1 ? 1 : 0;
    });

  it('takes a rug on its zone, refuses one spread past it', () => {
    expect(footprintFit(rect(30, 30, 70, 70), w, h, zone).ok).toBe(true);
    const wide = footprintFit(rect(10, 30, 70, 70), w, h, zone);
    expect(wide.ok).toBe(false);
    expect(wide.outside).toBeGreaterThan(0.2);
    expect(footprintFit(rect(30, 30, 50, 50), w, h, zone).ok).toBe(false); // covers a quarter
  });
});

describe('productKind', () => {
  it('tells a runner from a rug by its proportions', () => {
    expect(productKind(70, 150)).toBe('runner');
    expect(productKind(160, 80)).toBe('runner');
    expect(productKind(120, 180)).toBe('rug');
    expect(productKind(150, 200)).toBe('rug');
  });

  it('gives a runner its own words, a rug the general ones', () => {
    expect(kindText('runner', 80, 160)).toContain('narrow RUNNER');
    expect(kindText('runner', 80, 160)).toContain('2 times as long as it is wide');
    expect(kindText('rug', 120, 180)).not.toContain('RUNNER');
  });
});
