import { readFile } from 'node:fs/promises';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import sharp, { type Sharp } from 'sharp';
import { Prisma, type PrismaClient } from '@adelie/db';
import { assetFile, saveAsset } from '../assets/storage.js';
import { config } from '../config.js';
import { PrismaService } from '../prisma.service.js';
import {
  applyHomography,
  homography,
  imageCostMicros,
  insidePolygon,
  nearestAspect,
  photoCornersOnArea,
  photoEdgeOnArea,
  placementPrompt,
  polygonArea,
  readGeminiImage,
  EDGES,
  MAX_REFS,
  type Pt,
} from './cloud-placement.js';
import { recordShot } from './product-shot-store.js';
import type { Placement } from './product-shot.js';

type Raw = { data: Buffer; width: number; height: number };

const raw3 = async (img: Sharp): Promise<Raw> => {
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
const fromRaw = (r: Raw) =>
  sharp(r.data, { raw: { width: r.width, height: r.height, channels: 3 } });

/** The scene with the area outlined in red and the edge for the photo's top in blue (the model's map). */
export async function guideImage(scene: Buffer, corners: Pt[], topEdge: number) {
  const meta = await sharp(scene).metadata();
  const w = meta.width!;
  const h = meta.height!;
  const px = corners.map(([x, y]) => [x * w, y * h] as Pt);
  const stroke = Math.max(3, Math.round(w / 350));
  const [a, b] = [px[topEdge]!, px[(topEdge + 1) % 4]!];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
<polygon points="${px.map((p) => p.join(',')).join(' ')}" fill="none" stroke="#ff2828" stroke-width="${stroke}"/>
<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#2878ff" stroke-width="${stroke * 2}"/>
</svg>`;
  return sharp(scene)
    .composite([{ input: Buffer.from(svg) }])
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * The mock-up: the product photo (trimmed to the product on a plain backdrop) pasted in perspective on the area, turned
 * as in the editor. It tells the model the size and orientation; its pixels are never kept.
 */
/**
 * Where the product is on its photo (a plain studio backdrop trimmed off), as shares of the photo. The editor lays
 * exactly this part on the 4 corners, and the mock-up uses the same - owner, 2026-12-01: the editor showed the whole
 * photo with its white backdrop while the model got the product alone stretched to the corners, so it came out larger.
 */
export async function productBox(photo: Buffer) {
  const turned = await sharp(photo).rotate().toBuffer();
  const meta = await sharp(turned).metadata();
  const W = meta.width!;
  const H = meta.height!;
  try {
    const { info } = await sharp(turned)
      .trim({ threshold: 25 })
      .toBuffer({ resolveWithObject: true });
    const left = -(info.trimOffsetLeft ?? 0);
    const top = -(info.trimOffsetTop ?? 0);
    // a lifestyle photo has nothing to trim, or almost all of it would go: then the whole photo
    if (info.width * info.height < W * H * 0.05) throw new Error('trimmed away');
    return { x: left / W, y: top / H, w: info.width / W, h: info.height / H, width: W, height: H };
  } catch {
    return { x: 0, y: 0, w: 1, h: 1, width: W, height: H };
  }
}

export async function mockupImage(
  scene: Buffer,
  photo: Buffer,
  corners: Pt[],
  turn: Placement['turn'],
) {
  const room = await raw3(sharp(scene));
  const box = await productBox(photo);
  const trimmed = await sharp(photo)
    .rotate()
    .extract({
      left: Math.round(box.x * box.width),
      top: Math.round(box.y * box.height),
      width: Math.max(1, Math.round(box.w * box.width)),
      height: Math.max(1, Math.round(box.h * box.height)),
    })
    .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
    .toBuffer();
  const ph = await raw3(sharp(trimmed));
  const dst = photoCornersOnArea(corners, turn).map(
    ([x, y]) => [x * room.width, y * room.height] as Pt,
  );
  const src: Pt[] = [
    [0, 0],
    [ph.width, 0],
    [ph.width, ph.height],
    [0, ph.height],
  ];
  const inv = homography(dst, src);
  if (!inv) throw new Error('corners: no area');
  const xs = dst.map((p) => p[0]);
  const ys = dst.map((p) => p[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)));
  const x1 = Math.min(room.width - 1, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(room.height - 1, Math.ceil(Math.max(...ys)));
  const out = Buffer.from(room.data);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const [u, v] = applyHomography(inv, x + 0.5, y + 0.5);
      if (u < 0 || v < 0 || u >= ph.width - 1 || v >= ph.height - 1) continue;
      const ui = Math.floor(u);
      const vi = Math.floor(v);
      const fu = u - ui;
      const fv = v - vi;
      const o = (y * room.width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const p = (yy: number, xx: number) => ph.data[(yy * ph.width + xx) * 3 + c]!;
        const top = p(vi, ui) * (1 - fu) + p(vi, ui + 1) * fu;
        const bottom = p(vi + 1, ui) * (1 - fu) + p(vi + 1, ui + 1) * fu;
        out[o + c] = Math.round(top * (1 - fv) + bottom * fv);
      }
    }
  }
  return {
    image: await fromRaw({ ...room, data: out })
      .jpeg({ quality: 90 })
      .toBuffer(),
    photo: { w: ph.width, h: ph.height },
  };
}

/** A square max (dilate) or min (erode) filter of radius r on a 0/1 mask, separable. */
function morph(m: Uint8Array, w: number, h: number, r: number, max: boolean): Uint8Array {
  const pass = (src: Uint8Array, horizontal: boolean) => {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = max ? 0 : 1;
        for (let d = -r; d <= r; d++) {
          const xx = horizontal ? x + d : x;
          const yy = horizontal ? y : y + d;
          const s = xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : src[yy * w + xx]!;
          v = max ? Math.max(v, s) : Math.min(v, s);
        }
        out[y * w + x] = v;
      }
    }
    return out;
  };
  return pass(pass(m, true), false);
}

/** The 4-connected blobs of a 0/1 mask that have a pixel where `keep(x, y)` holds (the product's area). */
function blobsTouching(
  m: Uint8Array,
  w: number,
  h: number,
  keep: (x: number, y: number) => boolean,
): Uint8Array {
  const label = new Int32Array(m.length);
  const kept = new Set<number>();
  let next = 0;
  const stack: number[] = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || label[i]) continue;
    next++;
    stack.push(i);
    label[i] = next;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w;
      const y = (j - x) / w;
      if (keep(x, y)) kept.add(next);
      for (const k of [
        x > 0 ? j - 1 : -1,
        x < w - 1 ? j + 1 : -1,
        y > 0 ? j - w : -1,
        y < h - 1 ? j + w : -1,
      ]) {
        if (k >= 0 && m[k] && !label[k]) {
          label[k] = next;
          stack.push(k);
        }
      }
    }
  }
  return Uint8Array.from(label, (l) => (l && kept.has(l) ? 1 : 0));
}

/**
 * The room stays the scene's, pixel for pixel: only the product and its shadow come from the model's frame - where the
 * two differ once blurred (fine re-drawn detail does not count), the blobs that touch the area, grown, soft-edged.
 * Tested 2026-12-01: the model re-draws stones, books and leaves, but not the composition or the colour. It may lay
 * the product wider than the area (it straightens a quad that is no rectangle in perspective): a first version kept
 * only 1.6× the area and cut such a product with a straight blurred edge (owner: "soap on the left edge").
 */
export async function keepRoom(scene: Buffer, generated: Buffer, corners: Pt[]) {
  const room = await raw3(sharp(scene));
  const { width: W, height: H } = room;
  const gen = await raw3(sharp(generated).resize(W, H, { fit: 'fill' }));
  const f = 4;
  const w = Math.max(1, Math.round(W / f));
  const h = Math.max(1, Math.round(H / f));
  const small = (r: Raw) => raw3(fromRaw(r).resize(w, h, { fit: 'fill' }).blur(1.5));
  const [a, b] = await Promise.all([small(room), small(gen)]);
  const area = corners.map(([x, y]) => [x * w, y * h] as Pt);
  let m: Uint8Array = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const d =
        (Math.abs(a.data[i * 3]! - b.data[i * 3]!) +
          Math.abs(a.data[i * 3 + 1]! - b.data[i * 3 + 1]!) +
          Math.abs(a.data[i * 3 + 2]! - b.data[i * 3 + 2]!)) /
        3;
      // 8 of 255 after blur: the product and its shadow; the model's re-drawn fine detail stays below
      m[i] = d > 8 ? 1 : 0;
    }
  }
  m = blobsTouching(morph(morph(m, w, h, 2, true), w, h, 2, false), w, h, (x, y) =>
    insidePolygon(area, x + 0.5, y + 0.5),
  );
  // grown a little more: the soft shadow under a thick product's edges stays the model's
  m = morph(m, w, h, 3, true);
  const kept = m.reduce((s, v) => s + v, 0) / (w * h);
  const areaShare = polygonArea(corners);
  // the model did not put the product where asked (or nothing differs): the frame as the model made it
  if (kept < areaShare * 0.25) return { image: generated, restored: false };
  const alpha = await sharp(Buffer.from(Uint8Array.from(m, (v) => v * 255)), {
    raw: { width: w, height: h, channels: 1 },
  })
    .resize(W, H, { fit: 'fill' })
    .blur(Math.max(1, W / 500))
    // sharp hands a one-channel image back as three channels unless told
    .extractChannel(0)
    .raw()
    .toBuffer();
  const out = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const k = alpha[i]! / 255;
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] = Math.round(room.data[i * 3 + c]! * (1 - k) + gen.data[i * 3 + c]! * k);
    }
  }
  return {
    image: await fromRaw({ data: out, width: W, height: H }).jpeg({ quality: 93 }).toBuffer(),
    restored: true,
  };
}

const part = (data: Buffer) => ({
  inline_data: { mime_type: 'image/jpeg', data: data.toString('base64') },
});

/** One Nano Banana request; a rate limit or a server error is tried once more. */
async function generate(
  parts: unknown[],
  aspectRatio: string,
  img: NonNullable<typeof config.image>,
  fetcher: typeof fetch = fetch,
) {
  let last: ReturnType<typeof readGeminiImage> | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let status = 0;
    let body: unknown = null;
    try {
      const res = await fetcher(
        `https://generativelanguage.googleapis.com/v1beta/models/${img.model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': img.apiKey },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              responseModalities: ['IMAGE'],
              imageConfig: { aspectRatio, imageSize: '2K' },
            },
          }),
          signal: AbortSignal.timeout(180_000),
        },
      );
      status = res.status;
      body = await res.json().catch(() => null);
    } catch (err) {
      last = {
        ok: false,
        error: `network: ${(err as Error).message}`,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }
    if (status) {
      last = readGeminiImage(body);
      if (last.ok || !(status === 429 || status >= 500)) return last;
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 5000));
  }
  return last!;
}

const monthStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};

/**
 * Runs "Place a product" jobs with `executor = cloud` (ADR-0044) in the API process: the library files live on its
 * volume. A job left running by a restart is marked failed on start.
 */
@Injectable()
export class CloudPlacerService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.prisma.client.gpuJob.updateMany({
      where: { executor: 'cloud', status: { in: ['queued', 'running'] } },
      data: {
        status: 'failed',
        error: 'interrupted (the server restarted)',
        finishedAt: new Date(),
      },
    });
  }

  /** Starts the job in the background; it reports progress and failure on the job itself. */
  start(jobId: string, userId: string | null) {
    void runCloudPlacement(this.prisma.client, jobId, userId).catch(async (err: unknown) => {
      await this.prisma.client.gpuJob
        .update({
          where: { id: jobId },
          data: {
            status: 'failed',
            error: String((err as Error)?.message ?? err).slice(0, 2000),
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);
    });
  }
}

async function fileOf(db: PrismaClient, projectId: string, assetId: unknown) {
  if (typeof assetId !== 'string') throw new Error('missing file');
  const a = await db.asset.findFirst({ where: { id: assetId, projectId }, select: { path: true } });
  const file = a && assetFile(a.path);
  if (!file) throw new Error('missing file');
  return readFile(file);
}

export async function runCloudPlacement(db: PrismaClient, jobId: string, userId: string | null) {
  const img = config.image;
  const job = await db.gpuJob.findUniqueOrThrow({
    where: { id: jobId },
    select: { id: true, workspaceId: true, projectId: true, params: true, status: true },
  });
  const p = job.params as unknown as Placement & {
    sourceAssetId: string;
    photoAssetId: string;
    refAssetIds?: string[];
    notesEn?: string;
  };
  const fail = (error: string) =>
    db.gpuJob.update({
      where: { id: jobId },
      data: { status: 'failed', error, finishedAt: new Date() },
    });
  if (!img) return fail('Nano Banana is off on this server (no GEMINI_API_KEY)');
  const progress = (n: number, stage: string | null) =>
    db.gpuJob.update({ where: { id: jobId }, data: { progress: n, stage } });

  await progress(2, 'mockup');
  const [sceneFile, photoFile] = await Promise.all([
    fileOf(db, job.projectId, p.sourceAssetId),
    fileOf(db, job.projectId, p.photoAssetId),
  ]);
  const scene = await sharp(sceneFile).rotate().jpeg({ quality: 92 }).toBuffer();
  const meta = await sharp(scene).metadata();
  const corners = p.corners as Pt[];
  const topEdge = EDGES.indexOf(photoEdgeOnArea(0, p.turn));
  const asPhoto = (data: Buffer) =>
    sharp(data)
      .rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
  const refIds = (p.refAssetIds ?? []).slice(0, MAX_REFS);
  const [guide, mock, photo, refs] = await Promise.all([
    guideImage(scene, corners, topEdge),
    mockupImage(scene, photoFile, corners, p.turn),
    asPhoto(photoFile),
    Promise.all(refIds.map(async (id) => asPhoto(await fileOf(db, job.projectId, id)))),
  ]);
  const prompt = placementPrompt({
    widthCm: p.widthCm,
    lengthCm: p.lengthCm,
    // shots queued before base and pile were apart: all of the thickness is the base
    baseMm: p.baseMm ?? p.thicknessMm,
    pileMm: p.pileMm ?? 0,
    turn: p.turn,
    fringe: p.fringe,
    fringeCm: p.fringeCm,
    photo: mock.photo,
    notesEn: p.notesEn ?? '',
    refs: refs.length,
  });
  const aspect = nearestAspect(meta.width!, meta.height!);
  // the room first, as the photo to edit (see placementPrompt)
  const parts = [
    part(scene),
    part(guide),
    part(mock.image),
    part(photo),
    ...refs.map(part),
    { text: prompt },
  ];

  const count = Math.max(1, Math.min(4, Number(p.count) || 1));
  for (let n = 1; n <= count; n++) {
    const current = await db.gpuJob.findUnique({ where: { id: jobId }, select: { status: true } });
    if (current?.status !== 'running') return;
    const spent = await db.aiRun.aggregate({
      where: { projectId: job.projectId, provider: 'google', createdAt: { gte: monthStart() } },
      _sum: { costMicros: true },
    });
    if ((spent._sum.costMicros ?? 0) >= img.monthlyLimitUsd * 1e6) {
      return fail(`the monthly image budget is spent ($${img.monthlyLimitUsd})`);
    }
    await progress(Math.round((100 * (n - 1)) / count) + 3, null);
    const answer = await generate(parts, aspect, img);
    await db.aiRun.create({
      data: {
        workspaceId: job.workspaceId,
        projectId: job.projectId,
        userId,
        kind: 'product_in_scene_image',
        provider: 'google',
        model: img.model,
        status: answer.ok ? 'ok' : 'error',
        inputTokens: answer.usage.inputTokens,
        outputTokens: answer.usage.outputTokens,
        costMicros: imageCostMicros(answer.usage, img.price),
        input: { jobId, number: n, prompt, aspect } as Prisma.InputJsonValue,
        output: Prisma.DbNull,
        error: answer.ok ? null : answer.error,
      },
    });
    if (!answer.ok) return fail(`Nano Banana: ${answer.error}`);
    await progress(Math.round((100 * (n - 0.3)) / count), 'uploading');
    // the model's own frame is kept too: to see what it did when a shot looks wrong (owner, 2026-12-01)
    const raw = await saveAsset(db, {
      workspaceId: job.workspaceId,
      projectId: job.projectId,
      role: 'product_shot_raw',
      origin: 'generated',
      mime: 'image/jpeg',
      data: await sharp(answer.data).jpeg({ quality: 92 }).toBuffer(),
      recipe: { jobId, number: n, model: img.model },
    });
    const kept = await keepRoom(scene, answer.data, corners);
    await recordShot(db, job, {
      data: kept.image,
      mime: 'image/jpeg',
      number: n,
      meta: {
        executor: 'cloud',
        model: img.model,
        roomRestored: kept.restored,
        rawAssetId: raw.id,
        prompt,
      },
    });
  }
  await db.gpuJob.update({
    where: { id: jobId },
    data: { status: 'done', progress: 100, stage: null, finishedAt: new Date() },
  });
}
