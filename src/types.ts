import * as http from 'http';

// ---- API Provider ----
export interface ApiProviderConfig {
  apiType: 'anthropic' | 'openai' | 'gemini' | 'custom';
  apiKey: string;
  apiBaseUrl?: string;               // custom endpoint override
}

// ---- API Profile (multi-config support) ----
export interface ApiProfile {
  id: string;                        // unique ID (e.g., 'profile_1234567890')
  name: string;                      // display name (e.g., 'My Anthropic')
  apiType: 'anthropic' | 'openai' | 'gemini' | 'custom';
  apiKey: string;
  apiBaseUrl?: string;
  models?: string[];                 // optional custom model list
}

// ---- Model Mapping ----
export interface ModelMappingEntry {
  kiroModelId: string;               // Kiro internal model ID
  upstreamModelId: string;           // mapped upstream model ID
  owner: 'anthropic' | 'openai' | 'gemini';  // which API protocol to use
  custom?: boolean;                  // true = user-typed custom model
}

// ---- Model info from upstream ----
export interface ModelInfo {
  id: string;
  name: string;
  ownedBy: string;
}

// ---- HTTP response from upstream ----
export interface ProxyResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: http.IncomingMessage;
}

// ---- Stream event (Kiro format) ----
export interface StreamEvent {
  messageMetadataEvent?: { conversationId: string };
  assistantResponseEvent?: { content: string; modelId?: string };
  toolUseEvent?: { toolUseId: string; name: string; input: string; stop?: boolean };
  reasoningContentEvent?: { text?: string; signature?: string };
  metadataEvent?: { type: string; inputTokens: number; outputTokens: number };
}

// ---- Kiro conversation types ----
export interface KiroConversationState {
  conversationId: string;
  history: KiroMessage[];
  currentMessage?: KiroMessage;
}
export interface KiroMessage {
  userInputMessage?: KiroUserMessage;
  assistantResponseMessage?: KiroAssistantMessage;
}
export interface KiroUserMessage {
  modelId?: string;
  content: string;
  images?: KiroImageBlock[];
  userInputMessageContext?: {
    tools?: KiroTool[];
    toolResults?: KiroToolResult[];
  };
}
export interface KiroAssistantMessage {
  content?: string;
  toolUses?: KiroToolUse[];
}
export interface KiroImageBlock {
  format: string;
  source: { bytes: string };
}
export interface KiroTool {
  name?: string;
  description?: string;
  toolSpecification?: {
    name: string;
    description: string;
    inputSchema: { json?: Record<string, unknown> } & Record<string, unknown>;
  };
  inputSchema?: { json?: Record<string, unknown> } & Record<string, unknown>;
}
export interface KiroToolUse {
  toolUseId: string;
  name: string;
  input: unknown;
}
export interface KiroToolResult {
  toolUseId: string;
  content: unknown;
}

// ---- Upstream request ----
export interface UpstreamRequest {
  owner: string;
  path: string;
  body: unknown;
  model: string;
}

// ---- Thinking ----
export interface ThinkingConfig {
  type: 'enabled' | 'disabled' | 'auto';
  budget_tokens?: number;
}
export interface ThinkingBlock {
  type: 'thinking' | 'redacted_thinking';
  thinking?: string;
  signature?: string;
  data?: unknown;
}

// ---- Status bar ----
export type StatusBarState = 'active' | 'disabled' | 'error';
