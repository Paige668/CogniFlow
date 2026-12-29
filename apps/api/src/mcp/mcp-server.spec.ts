import { Logger } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { PrismaService } from '../prisma.service';
import { createMcpServer } from './mcp-server';

const PASSAGE = {
  document: 'roadmap.md',
  chunk: 2,
  content: 'Instant payouts launch in May.',
  similarity: 0.41,
};

// A real MCP client talks to the server; only the search and the database are replaced.
describe('MCP server', () => {
  const searchKnowledgeBase = jest.fn();
  const findMany = jest.fn();
  let client: Client;

  beforeEach(async () => {
    searchKnowledgeBase.mockReset().mockResolvedValue([PASSAGE]);
    findMany.mockReset().mockResolvedValue([]);
    const server = createMcpServer('user_a', { searchKnowledgeBase }, {
      document: { findMany },
    } as unknown as PrismaService);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });

  afterEach(() => client.close());

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as CallToolResult;
    const [part] = result.content;
    if (part.type !== 'text') throw new Error('expected text');
    return { text: part.text, isError: result.isError ?? false };
  }

  it('offers two read-only tools, and neither takes a user ID', async () => {
    const { tools } = await client.listTools();

    expect(
      tools.map((tool) => [
        tool.name,
        Object.keys(tool.inputSchema.properties ?? {}),
        tool.annotations?.readOnlyHint,
      ]),
    ).toEqual([
      ['search_documents', ['query'], true],
      ['list_documents', [], true],
    ]);
  });

  it('searches as the user the server was started for, whatever the client sends', async () => {
    const { text } = await call('search_documents', {
      query: ' payouts ',
      userId: 'user_b',
    });

    expect(searchKnowledgeBase.mock.calls).toEqual([['user_a', 'payouts']]);
    expect(JSON.parse(text)).toEqual([PASSAGE]);
  });

  it('says so when there is nothing to search', async () => {
    searchKnowledgeBase.mockResolvedValue([]);
    expect(await call('search_documents', { query: 'payouts' })).toEqual({
      text: 'There are no searchable documents.',
      isError: false,
    });
  });

  it.each([{ query: '   ' }, { query: 'x'.repeat(1001) }, {}])(
    'rejects an unusable query before searching (%#)',
    async (args) => {
      expect((await call('search_documents', args)).isError).toBe(true);
      expect(searchKnowledgeBase).not.toHaveBeenCalled();
    },
  );

  it('reports a failed search as a tool error', async () => {
    searchKnowledgeBase.mockRejectedValue(new Error('Search is unavailable.'));
    expect(await call('search_documents', { query: 'payouts' })).toEqual({
      text: 'Search is unavailable.',
      isError: true,
    });
  });

  it("lists the user's documents by file name, without their content", async () => {
    const createdAt = new Date('2026-12-29T10:00:00Z');
    findMany.mockResolvedValue([
      {
        id: 'doc_2',
        metadata: { originalName: 'scan.pdf' },
        status: 'FAILED',
        error: 'The PDF holds no text.',
        createdAt,
      },
      { id: 'doc_1', metadata: {}, status: 'READY', error: null, createdAt },
    ]);

    const { text } = await call('list_documents');

    expect(JSON.parse(text)).toEqual([
      {
        document: 'scan.pdf',
        status: 'FAILED',
        error: 'The PDF holds no text.',
        uploadedAt: '2026-12-29T10:00:00.000Z',
      },
      {
        document: 'doc_1',
        status: 'READY',
        uploadedAt: '2026-12-29T10:00:00.000Z',
      },
    ]);
    const [[query]] = findMany.mock.calls as [
      [{ where: unknown; select: object }],
    ];
    expect(query.where).toEqual({ userId: 'user_a' });
    expect(query.select).not.toHaveProperty('content');
  });

  it('keeps database details out of the answer when listing fails', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    findMany.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432'));

    expect(await call('list_documents')).toEqual({
      text: 'The documents could not be listed right now.',
      isError: true,
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    log.mockRestore();
  });
});
