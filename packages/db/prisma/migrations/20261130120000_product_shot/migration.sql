-- AlterTable
ALTER TABLE "shop_product" ADD COLUMN     "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "product_shot" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "sceneId" UUID,
    "productId" UUID,
    "title" TEXT NOT NULL,
    "number" INTEGER NOT NULL DEFAULT 1,
    "params" JSONB NOT NULL,
    "assetId" UUID NOT NULL,
    "jobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_shot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_shot_locationId_createdAt_idx" ON "product_shot"("locationId", "createdAt");

-- CreateIndex
CREATE INDEX "product_shot_productId_idx" ON "product_shot"("productId");

-- AddForeignKey
ALTER TABLE "product_shot" ADD CONSTRAINT "product_shot_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "scene"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_shot" ADD CONSTRAINT "product_shot_productId_fkey" FOREIGN KEY ("productId") REFERENCES "shop_product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_shot" ADD CONSTRAINT "product_shot_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "gpu_job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

