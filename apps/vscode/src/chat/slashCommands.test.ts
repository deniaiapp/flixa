import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatApprovalModeLabel,
  formatSlashHelp,
  isSlashCommandMessage,
  listSlashCommands,
  resolvePromptCommand,
  SLASH_COMMANDS,
  parseApprovalModeArg,
  parseSlashCommand,
} from './slashCommands';

describe('parseSlashCommand', () => {
  it('parses command without args', () => {
    expect(parseSlashCommand('/help')).toEqual({
      name: 'help',
      args: [],
      raw: '/help',
    });
  });

  it('parses command with args', () => {
    expect(parseSlashCommand('/model openai/gpt-5.5')).toEqual({
      name: 'model',
      args: ['openai/gpt-5.5'],
      raw: '/model openai/gpt-5.5',
    });
  });

  it('returns null for normal messages', () => {
    expect(parseSlashCommand('hello')).toBeNull();
    expect(parseSlashCommand('')).toBeNull();
  });
});

describe('isSlashCommandMessage', () => {
  it('detects slash commands', () => {
    expect(isSlashCommandMessage('/compact')).toBe(true);
    expect(isSlashCommandMessage('/model openai/gpt-5.5')).toBe(true);
    expect(isSlashCommandMessage('not a command')).toBe(false);
    expect(isSlashCommandMessage('/')).toBe(false);
  });
});

describe('parseApprovalModeArg', () => {
  it('parses aliases', () => {
    expect(parseApprovalModeArg('auto')).toBe('AUTO_APPROVE');
    expect(parseApprovalModeArg('safe')).toBe('SAFE_APPROVE');
    expect(parseApprovalModeArg('manual')).toBe('MANUAL_APPROVE');
    expect(parseApprovalModeArg('all')).toBe('ALL_APPROVE');
    expect(parseApprovalModeArg('yolo')).toBe('ALL_APPROVE');
  });

  it('rejects unknown values', () => {
    expect(parseApprovalModeArg('nope')).toBeNull();
  });
});

describe('formatApprovalModeLabel', () => {
  it('formats modes', () => {
    expect(formatApprovalModeLabel('AUTO_APPROVE')).toBe('auto');
    expect(formatApprovalModeLabel('SAFE_APPROVE')).toBe('safe');
  });
});

describe("the agent's prompt commands", () => {
  function workspace() {
    const root = mkdtempSync(join(tmpdir(), 'flixa-vscode-commands-'));
    const home = join(root, 'home');
    const project = join(root, 'project');
    mkdirSync(join(project, '.flixa', 'commands'), { recursive: true });
    writeFileSync(
      join(project, '.flixa', 'commands', 'deploy.md'),
      '---\ndescription: Deploy\nargument-hint: <env>\n---\nDeploy to $1.\n',
    );
    // The extension's own commands keep their names.
    writeFileSync(join(project, '.flixa', 'commands', 'model.md'), 'Not the model command.');
    return { project, options: { home, stopAt: project } };
  }

  it("lists them after the extension's own", () => {
    const { project, options } = workspace();
    const commands = listSlashCommands(project, options);
    expect(commands.slice(0, SLASH_COMMANDS.length)).toEqual(SLASH_COMMANDS);
    expect(commands.slice(SLASH_COMMANDS.length)).toEqual([
      { name: 'init', description: 'Create or improve AGENTS.md for this project' },
      {
        name: 'review',
        description: 'Review the uncommitted changes',
        usage: '/review [what to look at]',
      },
      { name: 'deploy', description: 'Deploy', usage: '/deploy <env>' },
    ]);
    expect(formatSlashHelp(commands)).toContain('/deploy <env> — Deploy');
  });

  it("gives the prompt such a command stands for, and nothing for the extension's own", () => {
    const { project, options } = workspace();
    expect(resolvePromptCommand('/deploy staging', project, options)).toBe('Deploy to staging.');
    expect(resolvePromptCommand('/review', project, options)).toContain(
      'Review the uncommitted changes in this workspace.',
    );
    expect(resolvePromptCommand('/init', project, options)).toContain('# AGENTS.md');
    expect(resolvePromptCommand('/model gpt', project, options)).toBeNull();
    expect(resolvePromptCommand('/compact', project, options)).toBeNull();
    expect(resolvePromptCommand('/unknown', project, options)).toBeNull();
    expect(resolvePromptCommand('fix the bug', project, options)).toBeNull();
  });
});

describe('formatSlashHelp', () => {
  it('includes core commands', () => {
    const help = formatSlashHelp();
    expect(help).toContain('/help');
    expect(help).toContain('/compact');
    expect(help).toContain('/new');
    expect(help).toContain('/clear');
  });
});
