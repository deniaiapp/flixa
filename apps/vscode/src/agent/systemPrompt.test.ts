import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_SYSTEM_PROMPT } from '../llm/prompts';
import { buildAgentSystemPrompt, latestUserText, withLatestUserText } from './systemPrompt';

describe('latestUserText', () => {
  it('is the last message the user sent, not a tool result', () => {
    expect(
      latestUserText([
        { role: 'user', content: 'first' },
        { type: 'message', role: 'assistant', content: [] },
        { role: 'user', content: 'commit it' },
        { type: 'function_call_output', role: 'user', output: '{}' },
      ]),
    ).toBe('commit it');
    expect(latestUserText([])).toBeUndefined();
    expect(latestUserText([{ role: 'user', content: [{ type: 'input_text', text: 'x' }] }])).toBe(
      undefined,
    );
  });
});

describe('buildAgentSystemPrompt', () => {
  function workspace() {
    const root = mkdtempSync(join(tmpdir(), 'flixa-vscode-prompt-'));
    const project = join(root, 'project');
    mkdirSync(project, { recursive: true });
    return { project, options: { home: join(root, 'home'), stopAt: project } };
  }

  it('is the agent prompt alone in a folder with nothing to add', async () => {
    const { project, options } = workspace();
    expect(await buildAgentSystemPrompt(project, [], options)).toBe(AGENT_SYSTEM_PROMPT);
  });

  it('adds the project instruction files, and commit guidance when the message asks for one', async () => {
    const { project, options } = workspace();
    writeFileSync(join(project, 'AGENTS.md'), 'Use pnpm, never npm.');
    const plain = await buildAgentSystemPrompt(project, [{ role: 'user', content: 'hi' }], options);
    expect(plain.startsWith(AGENT_SYSTEM_PROMPT)).toBe(true);
    expect(plain).toContain('Use pnpm, never npm.');
    expect(plain).not.toContain('Commit workflow guidance');

    const commit = await buildAgentSystemPrompt(
      project,
      [{ role: 'user', content: 'commit this' }],
      options,
    );
    expect(commit).toContain('Commit workflow guidance for this turn:');
  });
});

describe('withLatestUserText', () => {
  it('replaces the text of the last message the user sent, and nothing else', () => {
    const input = [
      { role: 'user', content: 'first' },
      { type: 'message', role: 'assistant', content: [] },
      { role: 'user', content: 'second' },
      { type: 'function_call_output', role: 'user', output: '{}' },
    ];
    const next = withLatestUserText(input, 'second, with context');
    expect(next[2]).toEqual({ role: 'user', content: 'second, with context' });
    expect([next[0], next[1], next[3]]).toEqual([input[0], input[1], input[3]]);
    expect(input[2]).toEqual({ role: 'user', content: 'second' });
    expect(withLatestUserText([], 'x')).toEqual([]);
  });
});
