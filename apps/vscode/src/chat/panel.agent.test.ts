import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as vscode from 'vscode';

// Agent mode end to end: the panel drives the shared core loop against a mocked
// /v1/agent/responses stream, with the core Node host standing in for the VS Code host.
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'flixa-vscode-agent-'));
// A home folder of the test's own: the rules, hooks and skills of the person running the
// tests are not the agent's here.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flixa-vscode-home-'));
vi.stubEnv('HOME', home);
vi.stubEnv('USERPROFILE', home);
const disposable = { dispose() {} };
const quickPicks: string[] = [];

vi.doMock('vscode', () => ({
  window: {
    activeTextEditor: undefined,
    onDidChangeActiveTextEditor: () => disposable,
    onDidChangeTextEditorSelection: () => disposable,
    showErrorMessage: vi.fn(),
    showQuickPick: async (_items: unknown, options: { placeHolder: string }) => {
      quickPicks.push(options.placeHolder);
      return { value: 'approve' };
    },
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspace } }],
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) =>
        key === 'agentApprovalMode' ? 'MANUAL_APPROVE' : fallback,
    }),
    onDidSaveTextDocument: () => disposable,
    onDidCreateFiles: () => disposable,
    onDidDeleteFiles: () => disposable,
    onDidChangeConfiguration: () => disposable,
    findFiles: async () => [],
  },
  extensions: { getExtension: () => ({ packageJSON: { version: '9.9.9' } }) },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
}));
vi.doMock('../llm/stub', () => ({
  callLLMForChat: vi.fn(),
  generateSessionTitle: async () => 'Agent test',
  getFlixaProvider: vi.fn(),
  resolveLlmApiError: (error: unknown) => ({
    message: `[API Error] ${error instanceof Error ? error.message : String(error)}`,
  }),
}));
vi.doMock('./context', () => ({
  resolveMentionedFiles: async () => [],
  gatherChatContext: async (message: string) => ({
    userMessage: message,
    activeSelection: '',
    activeFileText: '',
    activeFilePath: '',
    languageId: '',
    diagnostics: [],
    gitDiff: '',
    history: [],
    sessionMessages: [],
    autoContext: { fileList: [], gitStatus: '', packageInfo: '', tsConfig: '' },
    mentionedFiles: [],
  }),
}));
vi.doMock('../agent/host', async () => {
  const { createNodeToolHost } = await import('@deniai/flixa-core/node');
  return {
    createVscodeToolHost: (options: { workspaceRoot: string }) =>
      createNodeToolHost({ workspaceRoot: options.workspaceRoot, background: false }),
  };
});

type Item = Record<string, unknown>;
const requests: Item[] = [];
const replies: Item[][] = [];
const originalFetch = globalThis.fetch;

function streamed(output: Item[], text?: string): Item[] {
  return [
    ...(text ? [{ type: 'response.output_text.delta', delta: text }] : []),
    { type: 'response.completed', response: { output } },
  ];
}

let ChatViewProvider: typeof import('./panel').ChatViewProvider;
beforeAll(async () => {
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)) as Item);
    const events = replies.shift() ?? [];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof globalThis.fetch;
  ({ ChatViewProvider } = await import('./panel'));
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('agent mode on the shared loop', () => {
  it('runs tool calls with approvals and records them in the chat', async () => {
    const state = new Map<string, unknown>([
      [
        'chatSessions',
        [
          {
            id: 's1',
            name: 'Saved',
            createdAt: 1,
            messages: [
              { role: 'user', content: 'Read the readme' },
              {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'old_1',
                    type: 'function',
                    function: { name: 'read_file', arguments: '{"target_file":"README.md"}' },
                  },
                ],
              },
              {
                role: 'tool',
                content: '',
                toolResults: [
                  { tool_call_id: 'old_1', toolName: 'read_file', content: '# Readme' },
                ],
              },
              { role: 'assistant', content: 'It is a readme.' },
            ],
          },
        ],
      ],
      ['currentSessionId', 's1'],
    ]);
    const provider = new ChatViewProvider(
      { fsPath: workspace } as vscode.Uri,
      {
        subscriptions: [],
        globalState: {
          get: (key: string) => state.get(key),
          update: async (key: string, value: unknown) => void state.set(key, value),
        },
      } as unknown as vscode.ExtensionContext,
      () => {},
    );
    replies.push(
      streamed(
        [
          {
            type: 'function_call',
            call_id: 'call_write',
            name: 'Write',
            arguments: JSON.stringify({ file_path: 'notes.md', content: 'hi\n', reason: 'asked' }),
          },
          {
            type: 'function_call',
            call_id: 'call_ls',
            name: 'LS',
            arguments: JSON.stringify({ reason: 'check' }),
          },
        ],
        'Writing notes.',
      ),
      streamed(
        [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }],
        'Done.',
      ),
    );

    await (
      provider as unknown as { _handleUserMessage: (message: string) => Promise<void> }
    )._handleUserMessage('Write notes');

    expect(fs.readFileSync(path.join(workspace, 'notes.md'), 'utf8')).toBe('hi\n');
    // MANUAL_APPROVE asks for every action; without a webview the quick pick is used.
    expect(quickPicks).toEqual(['Write: notes.md', 'List Dir: .']);

    const replayed = (requests[0]!.input as Item[]).find((item) => item.type === 'function_call');
    expect(replayed).toMatchObject({ name: 'Read', arguments: '{"file_path":"README.md"}' });
    expect((requests[0]!.tools as Item[]).map((tool) => tool.name)).toContain('Edit');

    const sessions = state.get('chatSessions') as Array<{ messages: Item[] }>;
    const messages = sessions[0]!.messages.slice(4);
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect((messages[1]!.tool_calls as Item[]).map((call) => (call.function as Item).name)).toEqual(
      ['Write', 'LS'],
    );
    expect((messages[2]!.results as Item[]).map((result) => result.action)).toEqual([
      'Write: notes.md',
      'List Dir: .',
    ]);
    expect((messages[2]!.results as Item[]).every((result) => result.success === true)).toBe(true);
    expect(messages[3]!.content).toBe('Done.');
  });
  it("gives the agent the workspace's instructions, skills and permission rules", async () => {
    fs.mkdirSync(path.join(workspace, '.flixa', 'skills', 'release'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), 'VSCODE-RULE: use tabs.');
    fs.writeFileSync(
      path.join(workspace, '.flixa', 'settings.json'),
      JSON.stringify({ permissions: { deny: ['Bash(rm:*)'] } }),
    );
    fs.writeFileSync(
      path.join(workspace, '.flixa', 'skills', 'release', 'SKILL.md'),
      '---\ndescription: Cut a release\n---\nTag it.',
    );
    const state = new Map<string, unknown>();
    const provider = new ChatViewProvider(
      { fsPath: workspace } as vscode.Uri,
      {
        subscriptions: [],
        globalState: {
          get: (key: string) => state.get(key),
          update: async (key: string, value: unknown) => void state.set(key, value),
        },
      } as unknown as vscode.ExtensionContext,
      () => {},
    );
    const first = requests.length;
    const asked = quickPicks.length;
    replies.push(
      streamed([
        {
          type: 'function_call',
          call_id: 'call_rm',
          name: 'Bash',
          arguments: JSON.stringify({ command: 'rm -rf dist', reason: 'cleanup' }),
        },
      ]),
      streamed(
        [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Left it.' }],
          },
        ],
        'Left it.',
      ),
    );

    await (
      provider as unknown as { _handleUserMessage: (message: string) => Promise<void> }
    )._handleUserMessage('Clean up');

    const instructions = String(requests[first]!.instructions);
    expect(instructions).toContain('VSCODE-RULE: use tabs.');
    expect(instructions).toContain('- release: Cut a release');
    expect((requests[first]!.tools as Item[]).map((tool) => tool.name)).toContain('Skill');
    // The rule stops the command before the user is asked, in a mode that asks for everything.
    expect(quickPicks).toHaveLength(asked);
    expect(JSON.stringify(requests[first + 1]!.input)).toContain(
      'Denied by permission rule Bash(rm:*)',
    );
  });
  it('takes a message sent during a turn into that turn', async () => {
    const state = new Map<string, unknown>();
    const provider = new ChatViewProvider(
      { fsPath: workspace } as vscode.Uri,
      {
        subscriptions: [],
        globalState: {
          get: (key: string) => state.get(key),
          update: async (key: string, value: unknown) => void state.set(key, value),
        },
      } as unknown as vscode.ExtensionContext,
      () => {},
    );
    const internals = provider as unknown as {
      _handleUserMessage: (message: string) => Promise<void>;
      _steers: string[];
    };
    const first = requests.length;
    // The message is waiting when the model stops calling tools: the turn goes on with it.
    internals._steers.push('Also say goodbye.');
    replies.push(
      streamed(
        [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Hello.' }],
          },
        ],
        'Hello.',
      ),
      streamed(
        [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Goodbye.' }],
          },
        ],
        'Goodbye.',
      ),
    );

    await internals._handleUserMessage('Say hello');

    expect(requests).toHaveLength(first + 2);
    expect(JSON.stringify(requests[first + 1]!.input)).toContain('Also say goodbye.');
    expect(internals._steers).toEqual([]);
    const sessions = state.get('chatSessions') as Array<{ messages: Item[] }>;
    const texts = sessions[0]!.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => `${String(message.role)}: ${String(message.content)}`);
    expect(texts).toEqual([
      'user: Say hello',
      'assistant: Hello.',
      'user: Also say goodbye.',
      'assistant: Goodbye.',
    ]);
  });
  it('shows a prompt command as typed, sends its prompt, and adds what a hook says to it', async () => {
    fs.mkdirSync(path.join(home, '.flixa'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.flixa', 'settings.json'),
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [
            { hooks: [{ type: 'command', command: 'node -e "console.log(\'today is friday\')"' }] },
          ],
        },
      }),
    );
    fs.mkdirSync(path.join(workspace, '.flixa', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.flixa', 'commands', 'greet.md'), 'Say hello to $1.');
    const state = new Map<string, unknown>();
    const provider = new ChatViewProvider(
      { fsPath: workspace } as vscode.Uri,
      {
        subscriptions: [],
        globalState: {
          get: (key: string) => state.get(key),
          update: async (key: string, value: unknown) => void state.set(key, value),
        },
      } as unknown as vscode.ExtensionContext,
      () => {},
    );
    const first = requests.length;
    const reply = (text: string) =>
      streamed(
        [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        text,
      );
    replies.push(reply('Hello, Ada.'), reply('Again.'));
    const send = (message: string) =>
      (
        provider as unknown as { _handleUserMessage: (message: string) => Promise<void> }
      )._handleUserMessage(message);

    await send('/greet Ada');
    const sent = JSON.stringify(requests[first]!.input);
    expect(sent).toContain('Say hello to Ada.');
    expect(sent).not.toContain('/greet Ada');
    // What the user's UserPromptSubmit hook printed goes with the message.
    expect(sent).toContain('[UserPromptSubmit hook context]');
    expect(sent).toContain('today is friday');

    // The chat keeps the command as typed, and the next turn still sends its prompt.
    const sessions = state.get('chatSessions') as Array<{ messages: Item[] }>;
    expect(sessions[0]!.messages[0]).toMatchObject({
      role: 'user',
      content: '/greet Ada',
      prompt: 'Say hello to Ada.',
    });
    await send('And again');
    expect(JSON.stringify(requests[first + 1]!.input)).toContain('Say hello to Ada.');

    fs.rmSync(path.join(home, '.flixa'), { recursive: true, force: true });
  });
});
