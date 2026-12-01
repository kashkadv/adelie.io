import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { Prisma, type PrismaClient } from '@adelie/db';
import { assetFile } from '../assets/storage.js';
import { config } from '../config.js';

/**
 * The floor's perspective of a library scene (ADR-0044): the point where its lines running away from the camera meet
 * (floor boards, tiles, a side wall's foot). The editor draws a grid from it and fits the owner's zone to it - owner,
 * 2026-12-01: a zone whose sides spread faster than the floor boards is no rectangle on that floor, and neither the
 * size check nor the model can make sense of it.
 */
export type Pt = [number, number];
export interface Floor {
  /** The vanishing point, as shares of the frame (may lie outside it). */
  vp: Pt;
  /** The lines it came from, as shares (for a look); empty when the owner set the point. */
  lines: [Pt, Pt][];
  source: 'ai' | 'owner';
}

/**
 * The point nearest to all the lines (least squares), the lines that miss it most dropped one by one while they miss
 * by more than 2 % of the frame (tested 2026-12-01: of 6 lines a model gave, 2 ran along a sofa's edge, not the floor).
 */
export function vanishingPoint(
  segs: [Pt, Pt][],
  size: number,
): { vp: Pt; rms: number; used: number } | null {
  let lines = segs.filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6);
  const fit = (ls: [Pt, Pt][]) => {
    // normals n and offsets c of each line n·p = c; minimise sum (n·p - c)^2
    let a11 = 0;
    let a12 = 0;
    let a22 = 0;
    let b1 = 0;
    let b2 = 0;
    for (const [[x1, y1], [x2, y2]] of ls) {
      let nx = y2 - y1;
      let ny = -(x2 - x1);
      const n = Math.hypot(nx, ny);
      nx /= n;
      ny /= n;
      const c = nx * x1 + ny * y1;
      a11 += nx * nx;
      a12 += nx * ny;
      a22 += ny * ny;
      b1 += nx * c;
      b2 += ny * c;
    }
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-12) return null;
    const vp: Pt = [(b1 * a22 - b2 * a12) / det, (a11 * b2 - a12 * b1) / det];
    const miss = ls.map(([[x1, y1], [x2, y2]]) => {
      const nx = y2 - y1;
      const ny = -(x2 - x1);
      return Math.abs(nx * (vp[0] - x1) + ny * (vp[1] - y1)) / Math.hypot(nx, ny);
    });
    return { vp, miss };
  };
  for (;;) {
    if (lines.length < 2) return null;
    const r = fit(lines);
    if (!r) return null;
    const worst = r.miss.indexOf(Math.max(...r.miss));
    if (r.miss[worst]! > 0.02 * size && lines.length > 3) {
      lines = lines.filter((_, i) => i !== worst);
      continue;
    }
    const rms = Math.sqrt(r.miss.reduce((s, m) => s + m * m, 0) / r.miss.length);
    return { vp: r.vp, rms, used: lines.length };
  }
}

const PROMPT =
  'Find straight lines ON THE FLOOR of this room photo that run AWAY from the camera, into the depth of the room: ' +
  'seams between floor boards or tiles, the edges of a rug, the line where a side wall meets the floor. Give 8 such ' +
  'lines, spread across the floor (left, middle, right), each as two points far apart on the same line, in [y, x] ' +
  'coordinates normalized to 0-1000. Only lines that are really visible on the floor - not furniture edges. JSON only: ' +
  '{"lines": [[[y1, x1], [y2, x2]], ...]}';

type GeminiAnswer = {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  error?: { message?: string };
};

/** Asks the vision model for the floor's lines of a scene, stores the point in its params; null when it could not. */
export async function estimateFloor(
  db: PrismaClient,
  scene: { id: string; workspaceId: string; projectId: string; assetId: string | null },
  userId: string | null,
): Promise<Floor | null> {
  const img = config.image;
  if (!img || !scene.assetId) return null;
  const asset = await db.asset.findFirst({
    where: { id: scene.assetId, projectId: scene.projectId },
    select: { path: true },
  });
  const file = asset && assetFile(asset.path);
  if (!file) return null;
  const photo = await sharp(await readFile(file))
    .rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  const meta = await sharp(photo).metadata();
  const W = meta.width!;
  const H = meta.height!;
  let body = null as GeminiAnswer | null;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${img.vision.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': img.apiKey },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inline_data: { mime_type: 'image/jpeg', data: photo.toString('base64') } },
                { text: PROMPT },
              ],
            },
          ],
          generationConfig: { responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(90_000),
      },
    );
    body = (await res.json().catch(() => null)) as GeminiAnswer | null;
  } catch {
    body = null;
  }
  const u = body?.usageMetadata ?? {};
  const inputTokens = u.promptTokenCount ?? 0;
  const outputTokens = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
  let floor: Floor | null = null;
  let error: string | null = body?.error?.message ?? (body ? null : 'no answer');
  try {
    const text = body?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text ?? '';
    const raw = (JSON.parse(text) as { lines?: unknown }).lines;
    const segs: [Pt, Pt][] = [];
    for (const l of Array.isArray(raw) ? raw : []) {
      const [a, b] = l as [[number, number], [number, number]];
      if (![a?.[0], a?.[1], b?.[0], b?.[1]].every((v) => typeof v === 'number')) continue;
      segs.push([
        [(a[1] * W) / 1000, (a[0] * H) / 1000],
        [(b[1] * W) / 1000, (b[0] * H) / 1000],
      ]);
    }
    const vp = vanishingPoint(segs, Math.max(W, H));
    if (vp) {
      floor = {
        vp: [vp.vp[0] / W, vp.vp[1] / H],
        lines: segs.map(([p, q]) => [
          [p[0] / W, p[1] / H],
          [q[0] / W, q[1] / H],
        ]),
        source: 'ai',
      };
    } else error = error ?? 'no vanishing point';
  } catch {
    error = error ?? 'unusable answer';
  }
  await db.aiRun.create({
    data: {
      workspaceId: scene.workspaceId,
      projectId: scene.projectId,
      userId,
      kind: 'scene_floor',
      provider: 'google',
      model: img.vision.model,
      status: floor ? 'ok' : 'error',
      inputTokens,
      outputTokens,
      costMicros: Math.round(
        inputTokens * img.vision.price.input + outputTokens * img.vision.price.output,
      ),
      input: { sceneId: scene.id } as Prisma.InputJsonValue,
      output: floor ? (floor as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      error: floor ? null : error,
    },
  });
  if (floor) await saveFloor(db, scene.id, floor);
  return floor;
}

/** The floor into the scene's params (kept beside its camera and prompt). */
export async function saveFloor(db: PrismaClient, sceneId: string, floor: Floor) {
  const s = await db.scene.findUnique({ where: { id: sceneId }, select: { params: true } });
  if (!s) return;
  await db.scene.update({
    where: { id: sceneId },
    data: {
      params: {
        ...(s.params as Record<string, unknown>),
        floor,
      } as unknown as Prisma.InputJsonValue,
    },
  });
}
