import { readFile } from 'node:fs/promises';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import sharp, { type Sharp } from 'sharp';
import { Prisma, type PrismaClient } from '@adelie/db';
import { assetFile } from '../assets/storage.js';
import { config } from '../config.js';
import { PrismaService } from '../prisma.service.js';
import {
  footprintFit,
  imageCostMicros,
  insidePolygon,
  nearestAspect,
  photoEdgeOnArea,
  placementPrompt,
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

/**
 * The map for the model: the room with the zone filled solid magenta (the rug's exact footprint) and the edge for the
 * photo's top in cyan - owner's pick of 2026-12-01 (see placementPrompt). Sent beside the clean room, never edited.
 */
export async function silhouetteMap(scene: Buffer, corners: Pt[], topEdge: number) {
  const meta = await sharp(scene).metadata();
  const w = meta.width!;
  const h = meta.height!;
  const px = corners.map(([x, y]) => [x * w, y * h] as Pt);
  const stroke = Math.max(3, Math.round(w / 350));
  const [a, b] = [px[topEdge]!, px[(topEdge + 1) % 4]!];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
<polygon points="${px.map((p) => p.join(',')).join(' ')}" fill="#ff00ff"/>
<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#00ffff" stroke-width="${stroke * 2}"/>
</svg>`;
  return sharp(scene)
    .composite([{ input: Buffer.from(svg) }])
    .jpeg({ quality: 90 })
    .toBuffer();
}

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

/**
 * Where the model laid the rug: the blob that differs strongly from the room (the model keeps the room, re-drawing only
 * fine detail), the one overlapping the zone most - at a quarter of the size. Then how it fits the owner's zone.
 */
export async function footprint(scene: Buffer, generated: Buffer, corners: Pt[]) {
  const meta = await sharp(generated).metadata();
  const w = Math.max(1, Math.round(meta.width! / 4));
  const h = Math.max(1, Math.round(meta.height! / 4));
  const small = (b: Buffer) => raw3(sharp(b).resize(w, h, { fit: 'fill' }).blur(1.5));
  const [a, g] = await Promise.all([small(scene), small(generated)]);
  let m: Uint8Array = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const d =
      (Math.abs(a.data[i * 3]! - g.data[i * 3]!) +
        Math.abs(a.data[i * 3 + 1]! - g.data[i * 3 + 1]!) +
        Math.abs(a.data[i * 3 + 2]! - g.data[i * 3 + 2]!)) /
      3;
    m[i] = d > 20 ? 1 : 0;
  }
  m = morph(morph(m, w, h, 2, true), w, h, 2, false);
  const zone = corners.map(([x, y]) => [x * w, y * h] as Pt);
  // label the blobs; the rug is the one with the most pixels in the zone
  const label = new Int32Array(w * h);
  const overlap = [0];
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (!m[i] || label[i]) continue;
    const id = overlap.length;
    overlap.push(0);
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w;
      const y = (j - x) / w;
      if (insidePolygon(zone, x + 0.5, y + 0.5)) overlap[id]!++;
      for (const k of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w]) {
        if (k >= 0 && k < w * h && m[k] && !label[k]) {
          label[k] = id;
          stack.push(k);
        }
      }
    }
  }
  const best = overlap.indexOf(Math.max(...overlap));
  const blob = Uint8Array.from(label, (l) => (best && l === best ? 1 : 0));
  // its holes are the rug too: dark motifs on a dark floor differ little (the flower rug's leaves on wood, 2026-12-01)
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    const y = (i - x) / w;
    if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && !blob[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const j = stack.pop()!;
    const x = j % w;
    for (const k of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w]) {
      if (k >= 0 && k < w * h && !blob[k] && !outside[k]) {
        outside[k] = 1;
        stack.push(k);
      }
    }
  }
  return footprintFit(
    Uint8Array.from(outside, (o) => (o ? 0 : 1)),
    w,
    h,
    zone,
  );
}

/**
 * The map's lines out of the model's frame: the model sometimes copies the outline (tested 2026-12-01 - Nano Banana 2
 * drew its own larger outline, Pro a cyan line along the far edge). Pixels near pure magenta or cyan, a little grown,
 * take the scene's pixels there (the room is the same; the model only re-draws fine detail). The frame stays the
 * model's otherwise, at its own size - the owner does not mind the slightly re-drawn room (2026-12-01), and putting the
 * scene back around the product left a blurred edge and pale patches.
 */
export async function cleanLines(scene: Buffer, generated: Buffer) {
  const gen = await raw3(sharp(generated));
  const { width: W, height: H } = gen;
  const room = await raw3(sharp(scene).resize(W, H, { fit: 'fill' }));
  const hit = new Uint8Array(W * H);
  let found = 0;
  for (let i = 0; i < W * H; i++) {
    const [r, g, b] = [gen.data[i * 3]!, gen.data[i * 3 + 1]!, gen.data[i * 3 + 2]!];
    const magenta = r > 190 && b > 190 && g < 90;
    const cyan = g > 190 && b > 190 && r < 90;
    if (magenta || cyan) {
      hit[i] = 1;
      found++;
    }
  }
  // a few stray pixels are a product's own colour, not a line
  if (found < W * 0.5) return { image: generated, cleaned: false };
  const r = Math.max(2, Math.round(W / 600));
  const grown = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!hit[y * W + x]) continue;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < W && yy < H) grown[yy * W + xx] = 1;
        }
    }
  const out = Buffer.from(gen.data);
  for (let i = 0; i < W * H; i++) {
    if (!grown[i]) continue;
    out[i * 3] = room.data[i * 3]!;
    out[i * 3 + 1] = room.data[i * 3 + 1]!;
    out[i * 3 + 2] = room.data[i * 3 + 2]!;
  }
  return {
    image: await fromRaw({ data: out, width: W, height: H }).jpeg({ quality: 93 }).toBuffer(),
    cleaned: true,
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
    sizeRetry?: boolean;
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
  const [zone, box, photo, refs] = await Promise.all([
    silhouetteMap(scene, corners, topEdge),
    productBox(photoFile),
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
    // the product's own sides (not the backdrop's) decide which edges are long
    photo: { w: box.w * box.width, h: box.h * box.height },
    notesEn: p.notesEn ?? '',
    refs: refs.length,
  });
  const aspect = nearestAspect(meta.width!, meta.height!);
  // the room with the tinted zone is the photo to edit (see placementPrompt)
  // the clean room to edit, the map with the footprint, the product (see placementPrompt)
  const parts = [part(scene), part(zone), part(photo), ...refs.map(part), { text: prompt }];

  const count = Math.max(1, Math.min(4, Number(p.count) || 1));
  /** One request, logged in ai_run; null when the budget is spent (the job is failed then). */
  const ask = async (n: number, attempt: number) => {
    const spent = await db.aiRun.aggregate({
      where: { projectId: job.projectId, provider: 'google', createdAt: { gte: monthStart() } },
      _sum: { costMicros: true },
    });
    if ((spent._sum.costMicros ?? 0) >= img.monthlyLimitUsd * 1e6) {
      await fail(`the monthly image budget is spent ($${img.monthlyLimitUsd})`);
      return null;
    }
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
        input: { jobId, number: n, attempt, prompt, aspect } as Prisma.InputJsonValue,
        output: Prisma.DbNull,
        error: answer.ok ? null : answer.error,
      },
    });
    if (!answer.ok) {
      await fail(`Nano Banana: ${answer.error}`);
      return null;
    }
    return { data: answer.data, fit: await footprint(scene, answer.data, corners) };
  };
  for (let n = 1; n <= count; n++) {
    const current = await db.gpuJob.findUnique({ where: { id: jobId }, select: { status: true } });
    if (current?.status !== 'running') return;
    await progress(Math.round((100 * (n - 1)) / count) + 3, null);
    let made = await ask(n, 1);
    if (!made) return;
    // the size holds in about half of the frames (test 2026-12-01): one more try when the rug left the zone
    // only when the owner asked for it in the editor (owner, 2026-12-01: "I would not want it to retry on its own")
    if (!made.fit.ok && img.sizeRetry && p.sizeRetry === true) {
      await progress(Math.round((100 * (n - 0.6)) / count), null);
      const again = await ask(n, 2);
      if (!again) return;
      const off = (f: { outside: number; covered: number }) => f.outside + (1 - f.covered);
      if (off(again.fit) < off(made.fit)) made = again;
    }
    await progress(Math.round((100 * (n - 0.2)) / count), 'uploading');
    const shot = await cleanLines(scene, made.data);
    await recordShot(db, job, {
      data: shot.image,
      mime: 'image/jpeg',
      number: n,
      meta: {
        executor: 'cloud',
        model: img.model,
        linesCleaned: shot.cleaned,
        footprint: {
          outside: Math.round(made.fit.outside * 100) / 100,
          covered: Math.round(made.fit.covered * 100) / 100,
          ok: made.fit.ok,
        },
        prompt,
      },
    });
  }
  await db.gpuJob.update({
    where: { id: jobId },
    data: { status: 'done', progress: 100, stage: null, finishedAt: new Date() },
  });
}
