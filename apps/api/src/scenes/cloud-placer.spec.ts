import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cleanLines, productBox } from './cloud-placer.service.js';

const W = 400;
const H = 300;
const grey = (noise: number) =>
  sharp(Buffer.from(Array.from({ length: W * H * 3 }, (_, i) => 120 + ((i * 7919) % noise))), {
    raw: { width: W, height: H, channels: 3 },
  })
    .png()
    .toBuffer();

describe('cleanLines', () => {
  it("takes the map's copied lines out, the scene's pixels there", async () => {
    const scene = await grey(5);
    const line = await sharp({
      create: { width: 300, height: 4, channels: 3, background: { r: 255, g: 0, b: 255 } },
    })
      .png()
      .toBuffer();
    const rug = await sharp({
      create: { width: 200, height: 60, channels: 3, background: { r: 235, g: 230, b: 220 } },
    })
      .png()
      .toBuffer();
    const generated = await sharp(await grey(9))
      .composite([
        { input: rug, left: 100, top: 200 },
        { input: line, left: 50, top: 190 },
      ])
      .png()
      .toBuffer();
    const out = await cleanLines(scene, generated);
    expect(out.cleaned).toBe(true);
    const { data } = await sharp(out.image).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];
    expect(at(200, 191)[1]).toBeGreaterThan(90); // no magenta left where the line was
    expect(at(200, 230)[0]).toBeGreaterThan(200); // the rug stays the model's
  });

  it('leaves a frame without lines as it is', async () => {
    const generated = await grey(9);
    expect((await cleanLines(await grey(5), generated)).cleaned).toBe(false);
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
