import { readFile, unlink } from 'node:fs/promises';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { Prisma } from '@adelie/db';
import { assetFile, MIME_EXT, readBinary, saveAsset } from '../assets/storage.js';
import { CONNECT_ROLES } from '../social/connect.service.js';
import { PrismaService } from '../prisma.service.js';
import { visibleProjectsWhere } from '../workspaces/project-visibility.js';
import {
  WorkspaceAccessGuard,
  WorkspaceRoles,
  type WorkspaceRequestContext,
} from '../workspaces/workspace-access.guard.js';
import { config } from '../config.js';
import { MAX_REFS } from './cloud-placement.js';
import { CloudPlacerService, productBox } from './cloud-placer.service.js';
import { parsePlacement, productPhotos } from './product-shot.js';
import { estimateFloor, saveFloor, type Floor } from './scene-floor.js';
import { improveRefineRequest } from './refine-request.js';
import { seedsFor } from './scenes.js';

type Ctx = { workspace: WorkspaceRequestContext };

const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

const isId = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * "Product in a scene" (ADR-0043): the owner puts a catalogue product on the floor of a library scene - the product's
 * photo, its real size and the 4 corners it lies on; the owner's PC places it (`product_in_scene`) and the frames come
 * back as product shots of the scene's location.
 */
@Controller('workspaces/:workspaceId/projects/:projectId')
@UseGuards(WorkspaceAccessGuard)
export class ProductShotsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloud: CloudPlacerService,
  ) {}

  private async project(ctx: WorkspaceRequestContext, projectId: string) {
    const project = await this.prisma.client.project.findFirst({
      where: { id: projectId, ...visibleProjectsWhere(ctx) },
      select: { id: true },
    });
    if (!project) throw new NotFoundException();
  }

  private async product(ctx: WorkspaceRequestContext, projectId: string, id: string) {
    const product = await this.prisma.client.shopProduct.findFirst({
      where: { id, projectId, workspaceId: ctx.workspaceId },
      select: { id: true, title: true, imageUrl: true, imageUrls: true },
    });
    if (!product) throw new NotFoundException();
    return product;
  }

  /** The product's photos (its own and the owner's uploads) and the size it was placed at last time. */
  @Get('products/:id/photos')
  async photos(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: Ctx,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    const product = await this.product(ctx, projectId, id);
    const db = this.prisma.client;
    const [uploads, last] = await Promise.all([
      db.asset.findMany({
        where: {
          projectId,
          role: 'product_photo',
          origin: 'upload',
          recipe: { path: ['productId'], equals: id },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true },
      }),
      db.productShot.findFirst({
        where: { projectId, productId: id },
        orderBy: { createdAt: 'desc' },
        select: { params: true },
      }),
    ]);
    const p = (last?.params ?? null) as Record<string, unknown> | null;
    return {
      product: { id: product.id, title: product.title },
      /** Nano Banana is on (ADR-0044): the editor offers it and the reference photos. */
      cloud: !!config.image,
      maxRefs: MAX_REFS,
      photos: [
        ...uploads.map((a) => ({ assetId: a.id })),
        ...productPhotos(product).map((url) => ({ url })),
      ],
      last: p
        ? {
            widthCm: p['widthCm'],
            lengthCm: p['lengthCm'],
            // shots before base and pile were apart: all of their thickness was the base
            baseMm: p['baseMm'] ?? p['thicknessMm'],
            pileMm: p['pileMm'] ?? 0,
            fringe: p['fringe'] ?? null,
            fringeCm: p['fringeCm'] ?? null,
          }
        : null,
    };
  }

  /** The owner's own photo of the product (the body: PNG, JPEG or WebP). */
  @Post('products/:id/photos')
  @WorkspaceRoles(...CONNECT_ROLES)
  async upload(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: Ctx & Request,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    await this.product(ctx, projectId, id);
    const mime = String(request.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!MIME_EXT[mime]) throw new BadRequestException({ errors: { photo: 'type' } });
    const data = await readBinary(request, MAX_PHOTO_BYTES);
    if (!data?.length) throw new BadRequestException({ errors: { photo: 'size' } });
    const asset = await saveAsset(this.prisma.client, {
      workspaceId: ctx.workspaceId,
      projectId,
      role: 'product_photo',
      origin: 'upload',
      mime,
      data,
      recipe: { productId: id },
    });
    return { assetId: asset.id };
  }

  /**
   * The chosen photo as a library file: an upload as it is, a product photo downloaded once (only from the product's
   * own photo addresses - never an arbitrary URL) and reused next time.
   */
  private async photoAsset(
    ctx: WorkspaceRequestContext,
    projectId: string,
    product: { id: string; imageUrl: string | null; imageUrls: string[] },
    photo: unknown,
  ): Promise<string> {
    const db = this.prisma.client;
    const p = (photo ?? {}) as { url?: unknown; assetId?: unknown };
    if (isId(p.assetId)) {
      const a = await db.asset.findFirst({
        where: { id: p.assetId, projectId, role: 'product_photo' },
        select: { id: true },
      });
      if (!a) throw new BadRequestException({ errors: { photo: 'invalid' } });
      return a.id;
    }
    const url = typeof p.url === 'string' ? p.url : '';
    if (!productPhotos(product).includes(url)) {
      throw new BadRequestException({ errors: { photo: 'invalid' } });
    }
    const have = await db.asset.findFirst({
      where: { projectId, role: 'product_photo', recipe: { path: ['url'], equals: url } },
      select: { id: true },
    });
    if (have) return have.id;
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new BadRequestException({ errors: { photo: 'download' } });
    }
    const mime = String(res.headers.get('content-type') ?? '')
      .split(';')[0]!
      .trim();
    if (!res.ok || !MIME_EXT[mime])
      throw new BadRequestException({ errors: { photo: 'download' } });
    const data = Buffer.from(await res.arrayBuffer());
    if (!data.length || data.length > MAX_PHOTO_BYTES) {
      throw new BadRequestException({ errors: { photo: 'size' } });
    }
    const asset = await saveAsset(db, {
      workspaceId: ctx.workspaceId,
      projectId,
      role: 'product_photo',
      origin: 'download',
      mime,
      data,
      recipe: { productId: product.id, url },
    });
    return asset.id;
  }

  /**
   * Where the product is on the chosen photo (its backdrop trimmed off), as shares of the photo: the editor lays exactly
   * that part on the corners, as the cloud's mock-up does (ADR-0044). The photo is fetched into the library once.
   */
  @Post('products/:id/photo-box')
  @WorkspaceRoles(...CONNECT_ROLES)
  async photoBox(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown> | undefined,
    @Req() request: Ctx,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    const product = await this.product(ctx, projectId, id);
    const assetId = await this.photoAsset(ctx, projectId, product, body?.['photo']);
    const asset = await this.prisma.client.asset.findUniqueOrThrow({
      where: { id: assetId },
      select: { path: true },
    });
    const file = assetFile(asset.path);
    if (!file) throw new NotFoundException();
    const { width: _w, height: _h, ...box } = await productBox(await readFile(file));
    return { box };
  }

  /**
   * The scene's floor perspective for the editor's grid (ADR-0044): kept on the scene; read by the vision model the
   * first time (a scene kept to the library before this existed), ~$0.002.
   */
  @Get('scenes/:id/floor')
  async floor(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Req() request: Ctx,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    const scene = await this.prisma.client.scene.findFirst({
      where: { id, projectId, workspaceId: ctx.workspaceId },
      select: { id: true, workspaceId: true, projectId: true, assetId: true, params: true },
    });
    if (!scene) throw new NotFoundException();
    const have = (scene.params as { floor?: Floor } | null)?.floor;
    if (have) return { floor: have };
    return { floor: await estimateFloor(this.prisma.client, scene, session.user.id) };
  }

  /** The owner's own vanishing point (dragged in the editor when the grid missed the floor), as shares. */
  @Put('scenes/:id/floor')
  @WorkspaceRoles(...CONNECT_ROLES)
  async setFloor(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown> | undefined,
    @Req() request: Ctx,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    const vp = body?.['vp'];
    const ok =
      Array.isArray(vp) &&
      vp.length === 2 &&
      vp.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 20);
    if (!ok) throw new BadRequestException({ errors: { vp: 'invalid' } });
    const scene = await this.prisma.client.scene.findFirst({
      where: { id, projectId, workspaceId: ctx.workspaceId },
      select: { id: true },
    });
    if (!scene) throw new NotFoundException();
    const floor: Floor = { vp: [vp[0] as number, vp[1] as number], lines: [], source: 'owner' };
    await saveFloor(this.prisma.client, id, floor);
    return { floor };
  }

  /** Queues the PC: the product on the scene's floor at its real size, `count` variants. */
  @Post('scenes/:id/place-product')
  @WorkspaceRoles(...CONNECT_ROLES)
  async place(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown> | undefined,
    @Session() session: UserSession,
    @Req() request: Ctx,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    const db = this.prisma.client;
    const scene = await db.scene.findFirst({
      where: { id, projectId, workspaceId: ctx.workspaceId },
      select: { id: true, locationId: true, assetId: true, sceneType: true },
    });
    if (!scene?.assetId) throw new NotFoundException();
    if (!isId(body?.['productId']))
      throw new BadRequestException({ errors: { productId: 'required' } });
    const product = await this.product(ctx, projectId, body['productId']);
    const parsed = parsePlacement(body);
    if (!parsed.ok) throw new BadRequestException({ errors: { [parsed.error]: 'invalid' } });
    // who does it (ADR-0044): Nano Banana in the cloud when the server has its key, else the owner's PC
    const executor = body?.['executor'] === 'pc' || !config.image ? 'pc' : 'cloud';
    if (body?.['executor'] === 'cloud' && !config.image)
      throw new BadRequestException({ errors: { executor: 'unavailable' } });
    const photoAssetId = await this.photoAsset(ctx, projectId, product, body?.['photo']);
    // more photos of the product as references (the cloud only; the PC places the main photo)
    const rawRefs = Array.isArray(body?.['refs']) ? body['refs'] : [];
    if (rawRefs.length > MAX_REFS) throw new BadRequestException({ errors: { refs: 'too_many' } });
    const refAssetIds =
      executor === 'cloud'
        ? [
            ...new Set(
              await Promise.all(rawRefs.map((r) => this.photoAsset(ctx, projectId, product, r))),
            ),
          ].filter((id) => id !== photoAssetId)
        : [];
    const pl = parsed.placement;
    // the owner's wish in any language -> one concrete English sentence for the model (as "Refine"); without AI as is
    const notesEn = pl.notes
      ? ((await improveRefineRequest(db, {
          workspaceId: ctx.workspaceId,
          projectId,
          userId: session.user.id,
          request: `About the rug placed on the floor (only the rug, its fringe and edges): ${pl.notes}`,
          area: false,
          sceneType: scene.sceneType,
          location: null,
        })) ?? pl.notes)
      : '';
    const params = {
      locationId: scene.locationId,
      sceneId: scene.id,
      sceneType: scene.sceneType,
      sourceAssetId: scene.assetId,
      photoAssetId,
      refAssetIds,
      executor,
      productId: product.id,
      productTitle: product.title,
      ...pl,
      notesEn,
      // one more request when the rug left the zone - only when the owner turns it on (ADR-0044)
      sizeRetry: executor === 'cloud' && body?.['sizeRetry'] === true,
      seeds: seedsFor(pl.count),
    };
    const job = await db.gpuJob.create({
      data: {
        workspaceId: ctx.workspaceId,
        projectId,
        kind: 'product_in_scene',
        executor,
        // a cloud job is the API's own: it runs at once
        ...(executor === 'cloud' ? { status: 'running', claimedAt: new Date() } : {}),
        params: params as unknown as Prisma.InputJsonValue,
      },
      select: { id: true, status: true, createdAt: true },
    });
    if (executor === 'cloud') this.cloud.start(job.id, session.user.id);
    return job;
  }

  @Delete('product-shots/:id')
  @WorkspaceRoles(...CONNECT_ROLES)
  async remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: Ctx,
  ) {
    const ctx = request.workspace;
    await this.project(ctx, projectId);
    const db = this.prisma.client;
    const shot = await db.productShot.findFirst({
      where: { id, projectId, workspaceId: ctx.workspaceId },
      select: { id: true, assetId: true, params: true },
    });
    if (!shot) throw new NotFoundException();
    // the frame and, for a cloud shot (ADR-0044), the model's own frame kept beside it
    const raw = (shot.params as { rawAssetId?: unknown } | null)?.rawAssetId;
    const ids = [shot.assetId, ...(typeof raw === 'string' && isId(raw) ? [raw] : [])];
    const assets = await db.asset.findMany({
      where: { id: { in: ids }, projectId },
      select: { path: true },
    });
    await db.productShot.delete({ where: { id } });
    await db.asset.deleteMany({ where: { id: { in: ids }, projectId } });
    for (const a of assets) {
      const file = assetFile(a.path);
      if (file) await unlink(file).catch(() => undefined);
    }
    return { ok: true };
  }
}
