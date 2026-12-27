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
});
