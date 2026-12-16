import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { PrismaService } from '../src/prisma.service';

const API_DIR = join(__dirname, '..');

/**
 * Connects to the database `name` on the server named by DATABASE_URL in apps/api/.env, after
 * applying the migrations to it (the database is created if missing). Used by the eval and the
 * integration tests, which delete data: they must never run against the development database.
 */
export async function connectToSeparateDatabase(
  name: string,
): Promise<PrismaService> {
  process.loadEnvFile(join(API_DIR, '.env'));
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.pathname = `/${name}`;

  // The URL is passed explicitly, not through process.env: under Jest, process.env is a copy that
  // child processes do not see, so `migrate deploy` would migrate the development database.
  execSync('npx prisma migrate deploy', {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: url.toString() },
  });
  const prisma = new PrismaService({
    datasources: { db: { url: url.toString() } },
  });

  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`
    SELECT current_database() AS db`;
  if (db !== name) {
    await prisma.$disconnect();
    throw new Error(`Connected to database ${db}, expected ${name}; stopping.`);
  }
  return prisma;
}
