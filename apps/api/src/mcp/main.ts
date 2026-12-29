import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AgentService } from '../documents/agent.service';
import { PrismaService } from '../prisma.service';
import { createMcpServer } from './mcp-server';
import { McpModule } from './mcp.module';

// stdout carries the protocol, one JSON message per line. A log line in between is a message the
// client cannot read, so all logs go to stderr: Nest's, and console output from libraries.
class StderrLogger extends ConsoleLogger {
  protected printMessages(
    messages: unknown[],
    context?: string,
    logLevel?: LogLevel,
  ) {
    super.printMessages(messages, context, logLevel, 'stderr');
  }
}
console.log = console.info = console.debug = console.error;

async function bootstrap() {
  const userId = process.env.COGNIFLOW_USER_ID?.trim();
  if (!userId) {
    throw new Error(
      'Set COGNIFLOW_USER_ID to the Clerk user ID whose documents this server may read.',
    );
  }

  const app = await NestFactory.createApplicationContext(McpModule, {
    logger: new StderrLogger(),
    abortOnError: false, // throw, so that the catch below reports it
  });
  const server = createMcpServer(
    userId,
    app.get(AgentService),
    app.get(PrismaService),
  );
  await server.connect(new StdioServerTransport());

  // The client ends the session by closing stdin; without this the database connection would
  // keep the process alive.
  process.stdin.once('end', () => {
    void app.close().finally(() => process.exit(0));
  });
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
