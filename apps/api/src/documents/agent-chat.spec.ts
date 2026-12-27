import { MockLanguageModelV3, convertArrayToReadableStream } from 'ai/test';
import { EmbeddingService } from '../embedding.service';
import { FeatureFlagsService } from '../feature-flags.service';
import { AgentService } from './agent.service';
import { ChunkSearch } from './chunk-search';

let model: MockLanguageModelV3;
jest.mock('@ai-sdk/openai', () => ({ openai: () => model }));

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

describe('AgentService.chat', () => {
  it('still answers when the model would go on searching', async () => {
    // Searches again on every call for which searching is allowed.
    model = new MockLanguageModelV3({
      doStream: (options) => {
        const answers = options.toolChoice?.type === 'none';
        return Promise.resolve({
          stream: convertArrayToReadableStream([
            ...(answers
              ? [
                  { type: 'text-start' as const, id: 't' },
                  { type: 'text-delta' as const, id: 't', delta: 'Not found.' },
                  { type: 'text-end' as const, id: 't' },
                ]
              : [
                  {
                    type: 'tool-call' as const,
                    toolCallId: `call-${model.doStreamCalls.length}`,
                    toolName: 'search_knowledge_base',
                    input: '{"query":"salary"}',
                  },
                ]),
            {
              type: 'finish' as const,
              finishReason: {
                unified: answers ? ('stop' as const) : ('tool-calls' as const),
                raw: undefined,
              },
              usage,
            },
          ]),
        });
      },
    });
    const search = jest.fn().mockResolvedValue([]);
    const agent = new AgentService(
      { search } as ChunkSearch,
      { embed: () => Promise.resolve([1]) } as unknown as EmbeddingService,
      new FeatureFlagsService(),
    );

    let answer = '';
    const { fullStream } = agent.chat(
      [{ role: 'user', content: 'What salary?' }],
      'user_a',
    );
    for await (const part of fullStream) {
      if (part.type === 'text-delta') answer += part.text;
    }

    expect(answer).toBe('Not found.');
    expect(search).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['adds the extra instructions of the environment', 'Call Kim she.', true],
    ['adds nothing when there are none', '', false],
  ])('%s', async (_, extra, added) => {
    const before = process.env.CHAT_EXTRA_INSTRUCTIONS;
    process.env.CHAT_EXTRA_INSTRUCTIONS = extra;
    try {
      model = new MockLanguageModelV3({
        doStream: {
          stream: convertArrayToReadableStream([
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: undefined },
              usage,
            },
          ]),
        },
      });
      const agent = new AgentService(
        {} as ChunkSearch,
        {} as EmbeddingService,
        new FeatureFlagsService(),
      );
      const { fullStream } = agent.chat(
        [{ role: 'user', content: 'Hi' }],
        'user_a',
      );
      for await (const part of fullStream) void part;

      const system = JSON.stringify(model.doStreamCalls[0].prompt[0]);
      expect(system.includes('ADDITIONAL INSTRUCTIONS')).toBe(added);
      if (added) expect(system).toContain(extra);
    } finally {
      if (before === undefined) delete process.env.CHAT_EXTRA_INSTRUCTIONS;
      else process.env.CHAT_EXTRA_INSTRUCTIONS = before;
    }
  });
});
