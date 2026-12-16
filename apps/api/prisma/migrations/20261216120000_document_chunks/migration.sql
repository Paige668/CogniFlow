-- Search moves from one vector per document to one vector per chunk.

-- CreateTable
CREATE TABLE "document_chunks" (
    "documentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chunkIndex" INTEGER NOT NULL,
    "startOffset" INTEGER NOT NULL,
    "endOffset" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" vector(1536) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_chunks_pkey" PRIMARY KEY ("documentId","chunkIndex")
);

-- CreateIndex
CREATE INDEX "document_chunks_userId_idx" ON "document_chunks"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "documents_id_userId_key" ON "documents"("id", "userId");

-- AddForeignKey
-- (documentId, userId) must match a document's (id, userId): a chunk always has its document's owner,
-- and deleting the document deletes its chunks.
ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_documentId_userId_fkey" FOREIGN KEY ("documentId", "userId") REFERENCES "documents"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill (hand-written).
-- Documents embedded before this migration have no chunks, so search can no longer find them.
-- Say so instead of leaving them READY. PENDING documents are left alone: their queued job runs
-- the new worker code, which creates the chunks.
UPDATE "documents"
SET "status" = 'FAILED',
    "error" = 'Uploaded before documents were split into chunks, so it cannot be searched. Delete and re-upload this document.'
WHERE "status" = 'READY';

-- AlterTable
ALTER TABLE "documents" DROP COLUMN "embedding";
