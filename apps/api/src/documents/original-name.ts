import type { Prisma } from '@prisma/client';

/** The uploaded file's name from a document's metadata, if it has one. */
export function originalName(
  metadata: Prisma.JsonValue | undefined,
): string | undefined {
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  if (Array.isArray(metadata)) return undefined;
  const name = metadata.originalName;
  return typeof name === 'string' ? name : undefined;
}
