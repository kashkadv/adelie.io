import { createReadStream } from 'node:fs';
import { Controller, Get, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';
import { Prisma } from '@adelie/db';
import { assetFile, MIME_EXT, readBinary, saveAsset } from '../assets/storage.js';
import { PrismaService } from '../prisma.service.js';
import { SIZE_CLASSES, type SizeClass } from '../scenes/scenes.js';
import { hashWorkerKey, isWorkerKey, STALE_RUNNING_MS } from './gpu.js';

const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

/**
 * The agent on the owner's PC (ADR-0041): it calls these routes, Adelie never calls the PC. Authenticated by the
 * worker key (`Authorization: Bearer gpw_…`). Heartbeat → claim a job → upload results → done / failed.
 */
@Controller('gpu')
@AllowAnonymous()
export class GpuAgentController {
  constructor(private readonly prisma: PrismaService) {}

  private async worker(req: Request) {
    const header = String(req.headers.authorization ?? '');
    const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!isWorkerKey(key)) return null;
    return this.prisma.client.gpuWorker.findFirst({
      where: { keyHash: hashWorkerKey(key), revokedAt: null },
      select: { id: true, workspaceId: true },
    });
  }

  /** The PC is alive: its state (ready / busy) and free VRAM; 'offline' when the agent stops. */
  @Post('heartbeat')
  async heartbeat(@Req() req: Request, @Res() res: Response) {
    const w = await this.worker(req);
    if (!w) return res.status(401).json({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { state?: unknown; vramFreeMb?: unknown; info?: unknown };
    await this.prisma.client.gpuWorker.update({
      where: { id: w.id },
      data: {
        // 'offline': the agent is shutting down - the PC shows offline at once, not after the 90 s timeout
        lastSeenAt: body.state === 'offline' ? null : new Date(),
        state: body.state === 'ready' ? 'ready' : body.state === 'offline' ? 'offline' : 'busy',
        vramFreeMb: typeof body.vramFreeMb === 'number' ? Math.round(body.vramFreeMb) : null,
        ...(body.info && typeof body.info === 'object'
          ? { info: body.info as Prisma.InputJsonValue }
          : {}),
      },
    });
    return res.json({ ok: true });
  }

  /**
   * Takes the oldest queued job of the worker's workspace (atomically, so two agents never take the same one). A
   * running job whose worker went silent goes back to the queue first.
   */
  @Post('claim')
  async claim(@Req() req: Request, @Res() res: Response) {
    const w = await this.worker(req);
    if (!w) return res.status(401).json({ error: 'unauthorized' });
    const db = this.prisma.client;
    await db.gpuJob.updateMany({
      where: {
        workspaceId: w.workspaceId,
        status: 'running',
        updatedAt: { lt: new Date(Date.now() - STALE_RUNNING_MS) },
      },
      data: { status: 'queued', workerId: null, progress: 0 },
    });
    const [row] = await db.$queryRaw<{ id: string }[]>`
      UPDATE gpu_job SET status = 'running', "workerId" = ${w.id}::uuid, "claimedAt" = now(), "updatedAt" = now()
      WHERE id = (
        SELECT id FROM gpu_job WHERE "workspaceId" = ${w.workspaceId}::uuid AND status = 'queued'
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED
      ) RETURNING id`;
    if (!row) return res.status(204).end();
    const job = await db.gpuJob.findUniqueOrThrow({
      where: { id: row.id },
      select: { id: true, kind: true, params: true, projectId: true },
    });
    return res.json(job);
  }

  private async ownJob(req: Request, id: string) {
    const w = await this.worker(req);
    if (!w) return null;
    return this.prisma.client.gpuJob.findFirst({
      where: { id, workerId: w.id, status: 'running' },
      select: { id: true, workspaceId: true, projectId: true, kind: true, params: true },
    });
  }

  @Post('jobs/:id/progress')
  async progress(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const job = await this.ownJob(req, id);
    if (!job) return res.status(404).json({ error: 'job' });
    const body = (req.body ?? {}) as { progress?: unknown; stage?: unknown };
    const p = Number(body.progress);
    const stage = typeof body.stage === 'string' ? body.stage.slice(0, 40) : undefined;
    await this.prisma.client.gpuJob.update({
      where: { id },
      data: {
        progress: Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : 0,
        ...(stage !== undefined ? { stage } : {}),
      },
    });
    return res.json({ ok: true });
  }

  /**
   * One generated scene candidate: the image as the body (image/png or image/jpeg), its number and recipe in
   * headers (`X-Number`, `X-Meta` = base64 JSON: prompt, seed, model, camera and mock-up).
   */
  @Post('jobs/:id/scenes')
  async scene(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    if (!job || !['scene_candidates', 'scene_refine'].includes(job.kind))
      return res.status(404).json({ error: 'job' });
    const mime = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!MIME_EXT[mime]) return res.status(415).json({ error: 'type' });
    const data = await readBinary(req, MAX_IMAGE_BYTES);
    if (!data) return res.status(413).json({ error: 'too_large' });
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(
        Buffer.from(String(req.headers['x-meta'] ?? ''), 'base64').toString('utf8') || '{}',
      );
    } catch {
      return res.status(400).json({ error: 'meta' });
    }
    const number = Number(req.headers['x-number'] ?? 1);
    const p = job.params as Record<string, unknown>;
    const db = this.prisma.client;
    const asset = await saveAsset(db, {
      workspaceId: job.workspaceId,
      projectId: job.projectId,
      role: 'scene',
      origin: 'generated',
      mime,
      data,
      recipe: meta,
    });
    const size = SIZE_CLASSES[p['sizeClass'] as SizeClass];
    const scene = await db.scene.create({
      data: {
        workspaceId: job.workspaceId,
        projectId: job.projectId,
        locationId: String(p['locationId']),
        number: Number.isInteger(number) ? number : 1,
        sceneType: (p['sceneType'] as string) ?? (p['room'] as string) ?? null,
        style: (p['style'] as string) || null,
        light: (p['light'] as string) ?? null,
        angle: (p['angle'] as string) ?? null,
        sizeClass: (p['sizeClass'] as string) ?? null,
        placement: (p['placement'] as string) ?? 'floor',
        productTypes: (p['productTypes'] as string[]) ?? [],
        minCm: size?.minCm ?? null,
        maxCm: size?.maxCm ?? null,
        params: meta as Prisma.InputJsonValue,
        assetId: asset.id,
        jobId: job.id,
      },
      select: { id: true },
    });
    return res.json({ sceneId: scene.id, assetId: asset.id });
  }

  /** The image a refine job edits (the scene the owner asked to refine), or reference n (1..) of a request. */
  @Get('jobs/:id/source')
  async source(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    const assetId = (job?.params as { sourceAssetId?: unknown } | undefined)?.sourceAssetId;
    if (!job || typeof assetId !== 'string') return res.status(404).json({ error: 'job' });
    return this.sendAsset(job.projectId, assetId, res);
  }

  /** The product photo of a "Product in a scene" job (ADR-0043). */
  @Get('jobs/:id/photo')
  async photo(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    const assetId = (job?.params as { photoAssetId?: unknown } | undefined)?.photoAssetId;
    if (!job || typeof assetId !== 'string') return res.status(404).json({ error: 'job' });
    return this.sendAsset(job.projectId, assetId, res);
  }

  /** One frame of a "Product in a scene" job: the image as the body, its number and recipe in headers. */
  @Post('jobs/:id/shots')
  async shot(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    if (!job || job.kind !== 'product_in_scene') return res.status(404).json({ error: 'job' });
    const mime = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!MIME_EXT[mime]) return res.status(415).json({ error: 'type' });
    const data = await readBinary(req, MAX_IMAGE_BYTES);
    if (!data) return res.status(413).json({ error: 'too_large' });
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(
        Buffer.from(String(req.headers['x-meta'] ?? ''), 'base64').toString('utf8') || '{}',
      );
    } catch {
      return res.status(400).json({ error: 'meta' });
    }
    const number = Number(req.headers['x-number'] ?? 1);
    const p = job.params as Record<string, unknown>;
    const db = this.prisma.client;
    const asset = await saveAsset(db, {
      workspaceId: job.workspaceId,
      projectId: job.projectId,
      role: 'product_shot',
      origin: 'generated',
      mime,
      data,
      recipe: meta,
    });
    const { seeds: _s, ...placed } = p;
    const productId = typeof p['productId'] === 'string' ? p['productId'] : null;
    const product =
      productId &&
      (await db.shopProduct.findFirst({
        where: { id: productId, projectId: job.projectId },
        select: { id: true },
      }));
    const sceneId = typeof p['sceneId'] === 'string' ? p['sceneId'] : null;
    const scene =
      sceneId &&
      (await db.scene.findFirst({
        where: { id: sceneId, projectId: job.projectId },
        select: { id: true },
      }));
    const shot = await db.productShot.create({
      data: {
        workspaceId: job.workspaceId,
        projectId: job.projectId,
        locationId: String(p['locationId']),
        sceneId: scene ? scene.id : null,
        productId: product ? product.id : null,
        title:
          (typeof p['productTitle'] === 'string' ? p['productTitle'].slice(0, 300) : '') || '—',
        number: Number.isInteger(number) ? number : 1,
        params: { ...placed, ...meta } as Prisma.InputJsonValue,
        assetId: asset.id,
        jobId: job.id,
      },
      select: { id: true },
    });
    return res.json({ shotId: shot.id, assetId: asset.id });
  }

  /** The owner's mask of a "Refine an area" job (white = change). */
  @Get('jobs/:id/mask')
  async mask(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    const assetId = (job?.params as { maskAssetId?: unknown } | undefined)?.maskAssetId;
    if (!job || typeof assetId !== 'string') return res.status(404).json({ error: 'job' });
    return this.sendAsset(job.projectId, assetId, res);
  }

  @Get('jobs/:id/refs/:n')
  async reference(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('n') n: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const job = await this.ownJob(req, id);
    const refs = (job?.params as { refAssetIds?: unknown } | undefined)?.refAssetIds;
    const assetId = Array.isArray(refs) ? refs[Number(n) - 1] : undefined;
    if (!job || typeof assetId !== 'string') return res.status(404).json({ error: 'job' });
    return this.sendAsset(job.projectId, assetId, res);
  }

  /** The words the PC wrote for reference n: kept on the file, so the next request with it skips describing. */
  @Post('jobs/:id/refs/:n/description')
  async describe(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('n') n: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const job = await this.ownJob(req, id);
    const refs = (job?.params as { refAssetIds?: unknown } | undefined)?.refAssetIds;
    const assetId = Array.isArray(refs) ? refs[Number(n) - 1] : undefined;
    const raw = (req.body as { text?: unknown })?.text;
    const text = typeof raw === 'string' ? raw.trim().slice(0, 2000) : '';
    if (!job || typeof assetId !== 'string' || !text) return res.status(404).json({ error: 'job' });
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, projectId: job.projectId },
      select: { recipe: true },
    });
    if (!asset) return res.status(404).json({ error: 'asset' });
    await this.prisma.client.asset.update({
      where: { id: assetId },
      data: {
        recipe: {
          ...(asset.recipe as Record<string, unknown> | null),
          description: text,
        } as Prisma.InputJsonValue,
      },
    });
    return res.json({ ok: true });
  }

  private async sendAsset(projectId: string, assetId: string, res: Response) {
    const asset = await this.prisma.client.asset.findFirst({
      where: { id: assetId, projectId },
      select: { path: true, mime: true, bytes: true },
    });
    const file = asset && assetFile(asset.path);
    if (!asset || !file) return res.status(404).json({ error: 'asset' });
    res.setHeader('Content-Type', asset.mime);
    res.setHeader('Content-Length', String(asset.bytes));
    createReadStream(file)
      .on('error', () => res.status(404).end())
      .pipe(res);
  }

  @Post('jobs/:id/done')
  async done(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    if (!job) return res.status(404).json({ error: 'job' });
    await this.prisma.client.gpuJob.update({
      where: { id },
      data: { status: 'done', progress: 100, finishedAt: new Date() },
    });
    return res.json({ ok: true });
  }

  @Post('jobs/:id/fail')
  async fail(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const job = await this.ownJob(req, id);
    if (!job) return res.status(404).json({ error: 'job' });
    const raw = (req.body as { error?: unknown })?.error;
    const error = (typeof raw === 'string' && raw ? raw : 'failed').slice(0, 2000);
    await this.prisma.client.gpuJob.update({
      where: { id },
      data: { status: 'failed', error, finishedAt: new Date() },
    });
    return res.json({ ok: true });
  }
}
