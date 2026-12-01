import { describe, expect, it } from 'vitest';
import { parsePlacement, productPhotos } from './product-shot.js';

const corners = [
  [0.4, 0.6],
  [0.7, 0.6],
  [0.8, 0.85],
  [0.3, 0.85],
];

describe('parsePlacement', () => {
  it('takes a rug of its real size on 4 floor corners', () => {
    const r = parsePlacement({
      widthCm: '150',
      lengthCm: 200,
      thicknessMm: 4,
      corners,
      turn: 270,
      fringe: 'short',
      fringeCm: '6',
      notes: ' бахрома біла ',
      count: 2,
    });
    expect(r).toEqual({
      ok: true,
      placement: {
        widthCm: 150,
        lengthCm: 200,
        thicknessMm: 4,
        baseMm: 4,
        pileMm: 0,
        corners,
        turn: 270,
        fringe: 'short',
        fringeCm: 6,
        notes: 'бахрома біла',
        count: 2,
      },
    });
    expect(parsePlacement({ widthCm: 150, lengthCm: 200, corners, fringe: 'all' })).toEqual({
      ok: false,
      error: 'fringe',
    });
  });

  it('takes the base and the pile apart, the whole thickness for the PC', () => {
    const r = parsePlacement({ widthCm: 150, lengthCm: 200, corners, baseMm: 6, pileMm: '60' });
    expect(r.ok && [r.placement.baseMm, r.placement.pileMm, r.placement.thicknessMm]).toEqual([
      6, 60, 66,
    ]);
    expect(parsePlacement({ widthCm: 150, lengthCm: 200, corners, pileMm: 200 })).toEqual({
      ok: false,
      error: 'pileMm',
    });
  });

  it('refuses a size out of range, corners on a line, an odd turn', () => {
    expect(parsePlacement({ widthCm: 5, lengthCm: 200, corners })).toEqual({
      ok: false,
      error: 'widthCm',
    });
    const line = [
      [0.1, 0.5],
      [0.2, 0.5],
      [0.3, 0.5],
      [0.4, 0.5],
    ];
    expect(parsePlacement({ widthCm: 150, lengthCm: 200, corners: line })).toEqual({
      ok: false,
      error: 'corners',
    });
    expect(parsePlacement({ widthCm: 150, lengthCm: 200, corners, turn: 45 })).toEqual({
      ok: false,
      error: 'turn',
    });
  });
});

describe('productPhotos', () => {
  it('lists the stored photos, then the old main image, https only, once each', () => {
    expect(
      productPhotos({
        imageUrls: ['https://i/1.jpg', 'http://i/2.jpg', 'https://i/3.jpg'],
        imageUrl: 'https://i/1.jpg',
      }),
    ).toEqual(['https://i/1.jpg', 'https://i/3.jpg']);
    expect(productPhotos({ imageUrls: [], imageUrl: 'https://i/m.jpg' })).toEqual([
      'https://i/m.jpg',
    ]);
  });
});
