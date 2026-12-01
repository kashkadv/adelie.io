import { Prisma, type PrismaClient } from '@adelie/db';
import { saveAsset } from '../assets/storage.js';

/**
 * One frame of a "Product in a scene" job (ADR-0043, ADR-0044) saved as a product shot of the scene's location - the
 * same for a frame the PC uploads and one the API made in the cloud.
 */
export async function recordShot(
  db: PrismaClient,
  job: { id: string; workspaceId: string; projectId: string; params: unknown },
  frame: { data: Buffer; mime: string; number: number; meta: Record<string, unknown> },
) {
  const p = job.params as Record<string, unknown>;
  const asset = await saveAsset(db, {
    workspaceId: job.workspaceId,
    projectId: job.projectId,
    role: 'product_shot',
    origin: 'generated',
    mime: frame.mime,
    data: frame.data,
    recipe: frame.meta,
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
      title: (typeof p['productTitle'] === 'string' ? p['productTitle'].slice(0, 300) : '') || '—',
      number: Number.isInteger(frame.number) ? frame.number : 1,
      params: { ...placed, ...frame.meta } as Prisma.InputJsonValue,
      assetId: asset.id,
      jobId: job.id,
    },
    select: { id: true },
  });
  return { shotId: shot.id, assetId: asset.id };
}
