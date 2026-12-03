import { INVALID_PARAMS, ProtocolError, Server, type CallToolResult } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import { createBackend, localOrigin } from './backend.js';
import { tools } from './catalog.js';
import { failure } from './results.js';
import { toolHandlers } from './tools.js';

type ToolName = (typeof tools)[number]['name'];

function reviewWaitMs(raw = '120'): number {
  const seconds = Number(raw);
  if (!/^\d+$/.test(raw) || seconds < 1 || seconds > 900) {
    throw new Error('DEVDIGEST_REVIEW_WAIT_SECONDS must be an integer from 1 to 900.');
  }
  return seconds * 1000;
}

function start() {
  const handlers = toolHandlers(createBackend(localOrigin(process.env.DEVDIGEST_API_BASE_URL)),
    reviewWaitMs(process.env.DEVDIGEST_REVIEW_WAIT_SECONDS));
  const validator = new AjvJsonSchemaValidator();

  function bind<Args>(
    name: ToolName, handler: (args: Args, signal: AbortSignal) => CallToolResult | Promise<CallToolResult>,
  ) {
    const definition = tools.find(tool => tool.name === name)!;
    const checkInput = validator.getValidator<Args>(definition.inputSchema);
    const checkOutput = validator.getValidator(definition.outputSchema);
    return async (args: unknown, signal: AbortSignal): Promise<CallToolResult> => {
      const parsed = checkInput(args ?? {});
      if (!parsed.valid) {
        const required = definition.inputSchema.required;
        const extra = Object.keys(definition.inputSchema.properties).filter(key => !required.includes(key));
        const fields = [
          ...(required.length ? [`provide ${required.join(', ')}`] : []),
          ...(extra.length ? [`check optional fields ${extra.join(', ')}`] : []),
        ];
        return failure('invalid_input', fields.length
          ? `Invalid arguments for ${name}. Please ${fields.join(' and ')}.`
          : `${name} accepts an empty argument object.`);
      }
      const response = await handler(parsed.data, signal);
      if (response.structuredContent !== undefined && !checkOutput(response.structuredContent).valid) {
        return failure('upstream_error', 'DevDigest returned an invalid result. Check DevDigest Studio.');
      }
      return response;
    };
  }

  const calls = new Map<string, (args: unknown, signal: AbortSignal) => Promise<CallToolResult>>([
    ['list_agents', bind('list_agents', handlers.list_agents)],
    ['run_agent_on_pr', bind('run_agent_on_pr', handlers.run_agent_on_pr)],
    ['get_findings', bind('get_findings', handlers.get_findings)],
    ['get_conventions', bind('get_conventions', handlers.get_conventions)],
    ['get_blast_radius', bind('get_blast_radius', handlers.get_blast_radius)],
  ]);

  serveStdio(() => {
    const server = new Server({ name: 'devdigest-mcp', version: '0.1.0' }, {
      capabilities: { tools: {} },
      instructions: 'DevDigest reviews imported pull requests and retrieves findings, repository conventions, and PR impact maps.',
    });
    server.setRequestHandler('tools/list', async () => ({
      tools: [...tools], ttlMs: 60_000, cacheScope: 'public',
    }));
    server.setRequestHandler('tools/call', async ({ params }, ctx) => {
      const call = calls.get(params.name);
      if (!call) throw new ProtocolError(INVALID_PARAMS, 'Unknown DevDigest tool. Discover tools again.');
      return call(params.arguments, ctx.mcpReq.signal);
    });
    return server;
  }, { onerror: () => process.stderr.write('DevDigest MCP protocol error.\n') });
}

try {
  start();
} catch (error) {
  if (error instanceof Error && error.message.startsWith('DEVDIGEST_')) {
    process.stderr.write(`${error.message}\n`);
  } else {
    process.stderr.write('DevDigest MCP could not start. Check the local launch configuration.\n');
  }
  process.exitCode = 1;
}
