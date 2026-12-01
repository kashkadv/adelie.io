import { describe, expect, it } from 'vitest';
import {
  applyHomography,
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

  it("is an edit of the room, the outline the rug's footprint and its size", () => {
    const p = placementPrompt(base);
    expect(p.startsWith('Edit image 1 (a room photo).')).toBe(true);
    expect(p).toContain("the outline is the rug's footprint");
    expect(p).toContain('200 x 220 cm, which is exactly the size of that outline');
    expect(p).toContain('top edge of image 4');
    expect(p).toContain('no fringe');
    expect(p).not.toContain('close-up');
  });

  it('names the close-ups after the main photo', () => {
    expect(placementPrompt({ ...base, refs: 1 })).toContain('Image 5 is a close-up');
    expect(placementPrompt({ ...base, refs: 2 })).toContain('Images 5-6 are close-ups');
  });

  it('names the fringed edges of the outline', () => {
    const p = placementPrompt({ ...base, fringe: 'short', fringeCm: 6, turn: 90 });
    expect(p).toContain('ONLY on its two short ends');
    expect(p).toContain('the left edge and the right edge of the outline');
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
