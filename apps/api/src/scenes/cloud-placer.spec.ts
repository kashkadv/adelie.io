import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { keepRoom, productBox } from './cloud-placer.service.js';

const W = 400;
const H = 300;
const grey = (noise: number) =>
  sharp(Buffer.from(Array.from({ length: W * H * 3 }, (_, i) => 120 + ((i * 7919) % noise))), {
    raw: { width: W, height: H, channels: 3 },
  })
    .png()
    .toBuffer();

describe('keepRoom', () => {
  it('keeps the whole product even when the model laid it wider than the area', async () => {
    const scene = await grey(5);
    // the model's frame: the room re-drawn a little (other noise) and a light rug far past the area on the left
    const rug = await sharp({
      create: { width: 300, height: 80, channels: 3, background: { r: 235, g: 230, b: 220 } },
    })
      .png()
      .toBuffer();
    const generated = await sharp(await grey(9))
      .composite([{ input: rug, left: 40, top: 200 }])
      .png()
      .toBuffer();
    const area: [number, number][] = [
      [0.55, 0.68],
      [0.85, 0.68],
      [0.85, 0.92],
      [0.55, 0.92],
    ];
    const out = await keepRoom(scene, generated, area);
    expect(out.restored).toBe(true);
    const { data } = await sharp(out.image).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => data[(y * W + x) * 3]!;
    expect(px(60, 240)).toBeGreaterThan(200); // the rug's far left, 2x the area away: kept
    expect(px(200, 240)).toBeGreaterThan(200);
    expect(px(60, 60)).toBeLessThan(140); // the room above: the scene's
  });
});

describe('productBox', () => {
  it('finds the product on a plain backdrop, as shares of the photo', async () => {
    const product = await sharp({
      create: { width: 100, height: 60, channels: 3, background: { r: 120, g: 40, b: 40 } },
    })
      .png()
      .toBuffer();
    const photo = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 250, g: 250, b: 248 } },
    })
      .composite([{ input: product, left: 50, top: 30 }])
      .png()
      .toBuffer();
    const box = await productBox(photo);
    expect(box.x).toBeCloseTo(50 / 400, 2);
    expect(box.y).toBeCloseTo(30 / 300, 2);
    expect(box.w).toBeCloseTo(100 / 400, 2);
    expect(box.h).toBeCloseTo(60 / 300, 2);
  });
});
