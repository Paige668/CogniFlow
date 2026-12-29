/**
 * Starts the MCP server as an MCP client does, as a process that talks over stdin and stdout,
 * on a real PostgreSQL. A local HTTP server stands in for OpenAI's embedding endpoint.
 *
 * Run from apps/api with Docker running: npm run test:int
 */
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../src/prisma.service';
import { connectToSeparateDatabase } from './separate-database';

const API_DIR = join(__dirname, '..');
const COMMAND = [
  '-r',
  require.resolve('ts-node/register/transpile-only'),
  join(API_DIR, 'src/mcp/main.ts'),
];
const VECTOR = [1, ...new Array<number>(1535).fill(0)];

describe('MCP server over stdio', () => {
  let prisma: PrismaService;
  let openai: Server;
  let env: Record<string, string>;

  beforeAll(async () => {
    prisma = await connectToSeparateDatabase('cogniflow_test');
    await prisma.document.deleteMany();
    for (const userId of ['user_a', 'user_b']) {
      const { id } = await prisma.document.create({
        data: {
          userId,
          content: '',
          status: 'READY',
          metadata: { originalName: `${userId}.md` },
        },
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO document_chunks
          ("documentId", "userId", "chunkIndex", "startOffset", "endOffset", content, embedding)
        VALUES (${id}, ${userId}, 0, 0, 1, ${`text of ${userId}`},
          ${JSON.stringify(VECTOR)}::vector)`);
    }

    openai = createServer((_, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [{ index: 0, embedding: VECTOR }],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
      );
    });
    await new Promise<void>((done) => openai.listen(0, '127.0.0.1', done));

    const url = new URL(process.env.DATABASE_URL ?? '');
    url.pathname = '/cogniflow_test';
    env = {
      PATH: process.env.PATH ?? '',
      TS_NODE_PROJECT: join(API_DIR, 'tsconfig.json'),
      DATABASE_URL: url.toString(),
      SEARCH_BACKEND: 'pgvector',
      OPENAI_API_KEY: 'test',
      OPENAI_BASE_URL: `http://127.0.0.1:${(openai.address() as AddressInfo).port}`,
    };
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    openai?.close();
  });

  it("answers from its user's documents, with nothing but the protocol on stdout", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: COMMAND,
      cwd: tmpdir(), // clients do not start it from apps/api
      env: { ...env, COGNIFLOW_USER_ID: 'user_a' },
      stderr: 'pipe',
    });
    let logs = '';
    transport.stderr?.on('data', (data: Buffer) => (logs += data.toString()));
    const client = new Client({ name: 'test', version: '1.0.0' });
    const unreadable: Error[] = []; // stdout lines that are not protocol messages
    client.onerror = (error) => unreadable.push(error);
    await client.connect(transport);

    const json = async (name: string, args = {}) => {
      const result = (await client.callTool({
        name,
        arguments: args,
      })) as CallToolResult;
      return JSON.parse(
        (result.content[0] as { text: string }).text,
      ) as unknown;
    };
    expect(await json('list_documents')).toEqual([
      expect.objectContaining({ document: 'user_a.md', status: 'READY' }),
    ]);
    expect(await json('search_documents', { query: 'anything' })).toEqual([
      {
        document: 'user_a.md',
        chunk: 0,
        content: 'text of user_a',
        similarity: 1,
      },
    ]);
    await client.close();

    expect(unreadable).toEqual([]);
    expect(logs).toContain('Found 1 relevant chunks'); // logs exist, on stderr
  });

  it('does not start without a user', () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, COMMAND, {
      env,
      encoding: 'utf8',
    });
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toContain('COGNIFLOW_USER_ID');
  });
});
