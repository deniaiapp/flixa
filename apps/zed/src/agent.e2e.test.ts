import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as acp from '@agentclientprotocol/sdk/unstable';
import { closeMcpConnections } from '@deniai/flixa-core/node';
import { availableCommands, FlixaAgent, toAcpToolCall } from './agent.js';
import { SessionStore, type PersistedSession } from './sessionStore.js';

type Item = Record<string, unknown>;

let directory: string;
let originalFetch: typeof globalThis.fetch;
const previousKey = process.env.FLIXA_API_KEY;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'flixa-zed-e2e-'));
  // A home folder of the test's own: the rules, hooks and skills of the person running the
  // tests are not the agent's here.
  vi.stubEnv('HOME', path.join(directory, 'home'));
  vi.stubEnv('USERPROFILE', path.join(directory, 'home'));
  originalFetch = globalThis.fetch;
  process.env.FLIXA_API_KEY = 'zed-test-key';
});

afterEach(async () => {
  await closeMcpConnections();
  vi.unstubAllEnvs();
  globalThis.fetch = originalFetch;
  if (previousKey === undefined) {
    delete process.env.FLIXA_API_KEY;
  } else {
    process.env.FLIXA_API_KEY = previousKey;
  }
  await rm(directory, { recursive: true, force: true });
});

function sseResponse(output: Item[], text?: string): Response {
  const events: Item[] = [];
  if (text) {
    events.push({ type: 'response.output_text.delta', delta: text });
  }
  events.push({
    type: 'response.completed',
    response: { output, usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 } },
  });
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function message(text: string): Item {
  return {
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text }],
  };
}

/** Mock fetch: `/models` lists one model; each `/responses` call gets the next reply. */
function mockFetch(replies: Array<(body: Item) => Response>): Item[] {
  const requests: Item[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify(['openai/gpt-6-luna']), { status: 200 });
    }
    const body = JSON.parse(String(init?.body)) as Item;
    requests.push(body);
    const reply = replies.shift();
    if (!reply) {
      throw new Error(`Unexpected request to ${url}`);
    }
    return reply(body);
  }) as typeof globalThis.fetch;
  return requests;
}

function createClient(decision: 'allow' | 'reject') {
  const updates: acp.SessionUpdate[] = [];
  const permissions: Item[] = [];
  const client = {
    notify: async (_method: string, params: acp.SessionNotification) => {
      updates.push(params.update);
    },
    request: async (_method: string, params: Item) => {
      permissions.push(params);
      return { outcome: { outcome: 'selected', optionId: decision } };
    },
  } as unknown as acp.AgentContext;
  return { client, updates, permissions };
}

test('runs one tool-using prompt through the ACP agent', async () => {
  const requests = mockFetch([
    () =>
      sseResponse(
        [
          {
            type: 'function_call',
            call_id: 'call_write',
            name: 'Write',
            arguments: JSON.stringify({
              file_path: 'notes.md',
              content: '# Notes\n',
              reason: 'Requested file',
            }),
          },
          {
            type: 'function_call',
            call_id: 'call_bash',
            name: 'Bash',
            arguments: JSON.stringify({ command: 'echo zed-ok', reason: 'Verify' }),
          },
        ],
        'Writing the notes.',
      ),
    () => sseResponse([message('Done.')], 'Done.'),
  ]);
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const { client, updates, permissions } = createClient('allow');

  const { sessionId } = await agent.newSession({ cwd: directory, mcpServers: [] });
  await agent.setSessionConfigOption({ sessionId, configId: 'approval_mode', value: 'safe' });
  const response = await agent.prompt(
    { sessionId, prompt: [{ type: 'text', text: 'Write notes and check the shell.' }] },
    client,
  );

  expect(response.stopReason).toBe('end_turn');
  expect(response.usage?.totalTokens).toBe(15);
  expect(await readFile(path.join(directory, 'notes.md'), 'utf8')).toBe('# Notes\n');

  // SAFE_APPROVE: the write runs, the shell command asks for permission.
  expect(permissions).toHaveLength(1);
  expect((permissions[0]!.toolCall as Item).name).toBe('Bash');
  expect((permissions[0]!.toolCall as Item).kind).toBe('execute');

  const toolCalls = updates.filter((update) => update.sessionUpdate === 'tool_call');
  expect(toolCalls.map((update) => (update as Item).name)).toEqual(['Write', 'Bash']);
  expect((toolCalls[0] as Item).kind).toBe('edit');
  const finished = updates.filter(
    (update) =>
      update.sessionUpdate === 'tool_call_update' && (update as Item).status === 'completed',
  ) as Item[];
  expect(finished.map((update) => update.toolCallId)).toEqual(['call_write', 'call_bash']);
  const diff = (finished[0]!.content as Item[])[0]!;
  expect(diff).toMatchObject({ type: 'diff', oldText: null, newText: '# Notes\n' });
  const messages = updates
    .filter((update) => update.sessionUpdate === 'agent_message_chunk')
    .map((update) => ((update as Item).content as Item).text);
  expect(messages).toEqual(['Writing the notes.', 'Done.']);

  expect((requests[0]!.tools as Item[]).map((tool) => tool.name)).toEqual([
    'Bash',
    'Read',
    'Write',
    'Edit',
    'Grep',
    'Glob',
    'LS',
    'Delete',
    'WebSearch',
    'AskUserQuestion',
    'Task',
  ]);
  const followUp = (requests[1]!.input as Item[]).filter(
    (item) => item.type === 'function_call_output',
  );
  expect(JSON.parse(String(followUp[1]!.output))).toMatchObject({ exit_code: 0 });
});

test('sends the prompt a slash command stands for, and answers its own commands itself', async () => {
  await mkdir(path.join(directory, '.flixa', 'commands'), { recursive: true });
  await writeFile(
    path.join(directory, '.flixa', 'commands', 'greet.md'),
    '---\ndescription: Greet\n---\nSay hello to $1.\n',
  );
  // A file cannot take the name of one of the agent's own commands.
  await writeFile(path.join(directory, '.flixa', 'commands', 'help.md'), 'Not the help.');
  const requests = mockFetch([
    () => sseResponse([message('Hello, Zed.')], 'Hello, Zed.'),
    () => sseResponse([message('No findings.')], 'No findings.'),
  ]);
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const { client, updates } = createClient('allow');
  const { sessionId } = await agent.newSession({ cwd: directory, mcpServers: [] });
  const send = (text: string) =>
    agent.prompt({ sessionId, prompt: [{ type: 'text', text }] }, client);

  await writeFile(path.join(directory, 'AGENTS.md'), 'ZED-RULE: use tabs.');
  await send('/greet Zed');
  // The project's instruction file follows the agent's own prompt.
  expect(String(requests[0]!.instructions)).toContain('You are Flixa');
  expect(String(requests[0]!.instructions)).toContain('ZED-RULE: use tabs.');
  expect(JSON.stringify(requests[0]!.input)).toContain('Say hello to Zed.');
  // The workspace listing names the file; the message as typed is not sent.
  expect(JSON.stringify(requests[0]!.input)).not.toContain('/greet Zed');

  await send('/review only the tests');
  const review = JSON.stringify(requests[1]!.input);
  expect(review).toContain('Review the uncommitted changes in this workspace.');
  expect(review).toContain('ARGUMENTS: only the tests');

  // What the context holds is answered without a request.
  await send('/context');
  expect(requests).toHaveLength(2);
  const report = String(((updates.at(-1) as Item).content as Item).text);
  expect(report).toContain('| Part | Tokens | Share |');
  expect(report).toContain('| Tool definitions |');
  expect(report).toContain('| Your messages |');

  // A quick note is saved to the project's instruction file; /memory shows it.
  await send('# always use tabs');
  expect(await readFile(path.join(directory, 'AGENTS.md'), 'utf8')).toContain('- always use tabs');
  await send('/memory');
  expect(String(((updates.at(-1) as Item).content as Item).text)).toContain('- always use tabs');
  expect(requests).toHaveLength(2);

  await send('/help');
  expect(requests).toHaveLength(2);
  const last = updates.at(-1) as Item;
  expect(String((last.content as Item).text)).toContain('Available commands:');
});

test("applies the workspace's permission rules and offers its skills", async () => {
  await mkdir(path.join(directory, '.flixa', 'skills', 'release'), { recursive: true });
  await writeFile(
    path.join(directory, '.flixa', 'settings.json'),
    JSON.stringify({ permissions: { deny: ['Bash(rm:*)'] } }),
  );
  await writeFile(
    path.join(directory, '.flixa', 'skills', 'release', 'SKILL.md'),
    '---\ndescription: Cut a release\n---\nTag it.',
  );
  const requests = mockFetch([
    () =>
      sseResponse([
        {
          type: 'function_call',
          call_id: 'call_rm',
          name: 'Bash',
          arguments: JSON.stringify({ command: 'rm -rf dist', reason: 'cleanup' }),
        },
      ]),
    () => sseResponse([message('Left it.')], 'Left it.'),
  ]);
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const { client, permissions } = createClient('allow');
  const { sessionId } = await agent.newSession({ cwd: directory, mcpServers: [] });
  await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'Clean up.' }] }, client);

  // The rule stops the command before anyone is asked.
  expect(permissions).toHaveLength(0);
  expect(JSON.stringify(requests[1]!.input)).toContain('Denied by permission rule Bash(rm:*)');
  expect(String(requests[0]!.instructions)).toContain('- release: Cut a release');
  expect((requests[0]!.tools as Item[]).map((tool) => tool.name)).toContain('Skill');
  // Sub-agents: the Task tool, and the definitions there are.
  expect((requests[0]!.tools as Item[]).map((tool) => tool.name)).toContain('Task');
  expect(String(requests[0]!.instructions)).toContain('- general-purpose:');
});

test("tells the editor a session's slash commands, its own and the agent's", async () => {
  await mkdir(path.join(directory, '.flixa', 'commands'), { recursive: true });
  await writeFile(
    path.join(directory, '.flixa', 'commands', 'deploy.md'),
    '---\ndescription: Deploy\nargument-hint: <env>\n---\nDeploy to $1.',
  );
  const commands = availableCommands(directory, {
    home: path.join(directory, 'home'),
    stopAt: directory,
  });
  expect(commands.map((command) => command.name)).toEqual([
    'help',
    'clear',
    'new',
    'stop',
    'agent',
    'chat',
    'model',
    'approval',
    'compact',
    'context',
    'memory',
    'mcp',
    'init',
    'review',
    'deploy',
  ]);
  expect(commands.at(-1)).toEqual({
    name: 'deploy',
    description: 'Deploy',
    input: { hint: '<env>' },
  });
  expect(commands[0]).toEqual({ name: 'help', description: 'Show available slash commands' });

  // The list reaches the editor once the session is known to it.
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const { client, updates } = createClient('allow');
  await agent.newSession({ cwd: directory, mcpServers: [] }, client);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const announced = updates.find((update) => update.sessionUpdate === 'available_commands_update');
  expect(
    ((announced as Item).availableCommands as Item[]).map((command) => command.name),
  ).toContain('deploy');
});

test('a rejected permission reaches the model as a denied tool result', async () => {
  const requests = mockFetch([
    () =>
      sseResponse([
        {
          type: 'function_call',
          call_id: 'call_rm',
          name: 'Delete',
          arguments: JSON.stringify({ file_path: 'keep.txt', reason: 'cleanup' }),
        },
      ]),
    () => sseResponse([message('Understood.')], 'Understood.'),
  ]);
  await writeFile(path.join(directory, 'keep.txt'), 'keep');
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const { client, updates } = createClient('reject');
  const { sessionId } = await agent.newSession({ cwd: directory, mcpServers: [] });
  await agent.setSessionConfigOption({ sessionId, configId: 'approval_mode', value: 'manual' });

  await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'Clean up.' }] }, client);

  expect(await readFile(path.join(directory, 'keep.txt'), 'utf8')).toBe('keep');
  const output = (requests[1]!.input as Item[]).find(
    (item) => item.type === 'function_call_output',
  );
  expect(JSON.parse(String(output!.output))).toMatchObject({
    denied: true,
    reason: 'User rejected action',
  });
  expect(
    updates.some(
      (update) =>
        update.sessionUpdate === 'tool_call_update' && (update as Item).status === 'failed',
    ),
  ).toBe(true);
});

test("offers the tools of the editor's MCP servers and asks before calling one", async () => {
  const requests = mockFetch([
    () =>
      sseResponse([
        {
          type: 'function_call',
          call_id: 'call_echo',
          name: 'mcp__fixture__echo',
          arguments: JSON.stringify({ message: 'zed' }),
        },
      ]),
    () => sseResponse([message('Echoed.')], 'Echoed.'),
  ]);
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const { client, updates, permissions } = createClient('allow');
  const { sessionId } = await agent.newSession({
    cwd: directory,
    mcpServers: [
      {
        name: 'fixture',
        command: process.execPath,
        args: [
          fileURLToPath(
            new URL('../../../packages/core/src/node/fixtures/mcp-server.mjs', import.meta.url),
          ),
        ],
        env: [],
      },
    ],
  });

  // `/mcp` lists it without a request to the model.
  await agent.prompt({ sessionId, prompt: [{ type: 'text', text: '/mcp' }] }, client);
  expect(requests).toHaveLength(0);
  expect(JSON.stringify(updates)).toContain(
    'fixture — connected, 4 tools (stdio, client: the editor)',
  );

  await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'Echo zed.' }] }, client);
  expect((requests[0]!.tools as Item[]).map((tool) => tool.name)).toContain('mcp__fixture__echo');
  expect(String(requests[0]!.instructions)).toContain('# MCP servers');
  // A server's tool asks in the default mode too: the reviewer only judges shell commands.
  expect(permissions).toHaveLength(1);
  const output = (requests[1]!.input as Item[]).find(
    (item) => item.type === 'function_call_output',
  );
  expect(output!.output).toBe('echo: zed');
});

test("asks the user the agent's question as a permission request with its options", async () => {
  const requests = mockFetch([
    () =>
      sseResponse([
        {
          type: 'function_call',
          call_id: 'call_ask',
          name: 'AskUserQuestion',
          arguments: JSON.stringify({
            questions: [
              {
                question: 'Which database?',
                header: 'Database',
                options: [
                  { label: 'Postgres', description: 'What the others use.' },
                  { label: 'SQLite', description: 'No server.' },
                ],
                multiSelect: false,
              },
            ],
          }),
        },
      ]),
    () => sseResponse([message('SQLite it is.')], 'SQLite it is.'),
  ]);
  const agent = new FlixaAgent(new SessionStore(path.join(directory, 'sessions.json')));
  const asked: Item[] = [];
  const client = {
    notify: async () => undefined,
    request: async (_method: string, params: Item) => {
      asked.push(params);
      return { outcome: { outcome: 'selected', optionId: 'option-1' } };
    },
  } as unknown as acp.AgentContext;
  const { sessionId } = await agent.newSession({ cwd: directory, mcpServers: [] });
  // Even where every action needs an approval, the question is not one more thing to approve.
  await agent.setSessionConfigOption({ sessionId, configId: 'approval_mode', value: 'manual' });

  await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'Set it up.' }] }, client);

  expect((requests[0]!.tools as Item[]).map((tool) => tool.name)).toContain('AskUserQuestion');
  expect(asked).toHaveLength(1);
  expect((asked[0]!.toolCall as Item).title).toBe('Which database?');
  expect((asked[0]!.options as Item[]).map((option) => option.name)).toEqual([
    'Postgres',
    'SQLite',
  ]);
  const output = (requests[1]!.input as Item[]).find(
    (item) => item.type === 'function_call_output',
  );
  expect(JSON.parse(String(output!.output))).toEqual({
    answered: true,
    answers: [{ question: 'Which database?', answer: 'SQLite' }],
  });
});

test('replays sessions saved with the old tool names under the new names', async () => {
  const session: PersistedSession = {
    cwd: directory,
    additionalDirectories: [],
    input: [
      { role: 'user', content: 'Read the readme' },
      {
        type: 'function_call',
        call_id: 'old_1',
        name: 'read_file',
        arguments: JSON.stringify({ target_file: 'README.md' }),
      },
      { type: 'function_call_output', call_id: 'old_1', output: '1\t# Readme' },
      message('It is a readme.'),
    ],
    model: 'openai/gpt-6-luna',
    reasoningEffort: 'medium',
    approvalMode: 'AUTO_APPROVE',
    modeId: 'agent',
    promptCount: 1,
    history: [],
    updatedAt: new Date().toISOString(),
  };
  const store = new SessionStore(path.join(directory, 'sessions.json'));
  await store.save('legacy', session);
  const requests = mockFetch([() => sseResponse([message('Still a readme.')], 'Still a readme.')]);
  const agent = new FlixaAgent(store);
  const { client } = createClient('allow');

  await agent.resumeSession({ sessionId: 'legacy', cwd: directory, mcpServers: [] });
  await agent.prompt({ sessionId: 'legacy', prompt: [{ type: 'text', text: 'And now?' }] }, client);

  const replayed = (requests[0]!.input as Item[]).find((item) => item.type === 'function_call');
  expect(replayed).toMatchObject({
    name: 'Read',
    arguments: JSON.stringify({ file_path: 'README.md' }),
  });
});

test('maps core tool calls to ACP tool-call fields', () => {
  const fields = toAcpToolCall(
    {
      callId: 'c1',
      name: 'Edit',
      argumentsText: '{}',
      input: { file_path: 'src/a.ts' },
      category: 'edit',
      summary: 'src/a.ts',
      title: 'Edit src/a.ts',
    },
    { cwd: directory },
  );
  expect(fields).toMatchObject({
    toolCallId: 'c1',
    title: 'Edit src/a.ts',
    kind: 'edit',
    locations: [{ path: path.resolve(directory, 'src/a.ts') }],
  });
});
