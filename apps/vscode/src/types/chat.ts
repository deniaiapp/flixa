import * as vscode from 'vscode';

export interface ScopeInfo {
  range: vscode.Range;
  text: string;
  type: 'function' | 'class' | 'module' | 'fallback';
}

export interface ImplementRequest {
  fullFileText: string;
  scopeRange: { startLine: number; endLine: number };
  scopeText: string;
  commentPayload: string;
  filePath: string;
  languageId: string;
}

export interface ReferencedContextFile {
  reference: string;
  filePath: string;
  content: string;
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface SerializedToolResult {
  tool_call_id: string;
  toolName: string;
  content: string;
}

export interface SerializedActionResult {
  action: string;
  success: boolean;
  output?: string;
  error?: string;
  rejected?: boolean;
  rejectionReason?: string;
}

export interface SessionMessage {
  role: 'user' | 'assistant' | 'system' | 'result' | 'tool';
  content: string;
  results?: SerializedActionResult[];
  tool_calls?: ChatCompletionToolCall[];
  toolResults?: SerializedToolResult[];
  activeSelection?: string;
  activeFilePath?: string;
  activeSelectionLabel?: string;
  /**
   * What the model gets in place of `content`, when the message is a slash command that
   * stands for a prompt: the chat shows `/review`, the model reads the prompt.
   */
  prompt?: string;
  mentionedFiles?: ReferencedContextFile[];
}

export interface AutoContextData {
  fileList: string[];
  gitStatus: string;
  packageInfo: string;
  tsConfig: string;
}

export interface ChatContext {
  userMessage: string;
  activeSelection: string;
  activeFileText: string;
  activeFilePath: string;
  languageId: string;
  diagnostics: string[];
  gitDiff: string;
  history: ChatHistoryMessage[];
  sessionMessages: SessionMessage[];
  autoContext: AutoContextData;
  mentionedFiles: ReferencedContextFile[];
}

export interface LLMResponse {
  type: 'message' | 'diff' | 'full';
  message: string;
  diff?: string;
  newContent?: string;
  quotaExceeded?: import('../usage/types').QuotaExceededErrorMeta;
}
