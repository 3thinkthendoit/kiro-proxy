import { StreamEvent, ThinkingBlock } from './types';

/**
 * Global store for captured thinking blocks (keyed by toolUseId).
 * This allows thinking blocks captured during streaming to be injected into
 * subsequent assistant messages (Anthropic "thinking" feature).
 */
const capturedThinking = new Map<string, ThinkingBlock[]>();

/** Store captured thinking blocks for later retrieval */
export function storeCapturedThinking(toolUseIds: string[], blocks: ThinkingBlock[]): void {
  if (blocks.length === 0 || toolUseIds.length === 0) return;

  for (const id of toolUseIds) {
    if (id) capturedThinking.set(id, blocks);
  }

  // Evict old entries if map grows too large (> 1000)
  while (capturedThinking.size > 1000) {
    const firstKey = capturedThinking.keys().next().value;
    if (firstKey === undefined) break;
    capturedThinking.delete(firstKey);
  }
}

/** Retrieve captured thinking blocks for a tool use */
export function getCapturedThinking(toolUseId: string): ThinkingBlock[] | undefined {
  return capturedThinking.get(toolUseId);
}

// ============ Anthropic Stream Parser ============

/**
 * Parses Anthropic SSE stream events and converts to Kiro-format events.
 */
export class AnthropicStreamParser {
  conversationId: string;
  modelId: string;
  currentToolId = '';
  currentToolName = '';
  currentToolInput = '';
  inToolUse = false;
  inThinking = false;
  curThinkingText = '';
  curSignature = '';
  thinkingBlocks: ThinkingBlock[] = [];
  toolUseIds: string[] = [];

  constructor(conversationId: string, modelId: string) {
    this.conversationId = conversationId;
    this.modelId = modelId;
  }

  getCapturedThinking(): { toolUseIds: string[]; blocks: ThinkingBlock[] } {
    return { toolUseIds: this.toolUseIds, blocks: this.thinkingBlocks };
  }

  processLine(line: string): StreamEvent[] {
    if (!line.startsWith('data: ')) return [];
    const data = line.slice(6).trim();
    if (!data || data === '[DONE]') return [];
    try {
      return this.handleEvent(JSON.parse(data));
    } catch {
      return [];
    }
  }

  private handleEvent(event: any): StreamEvent[] {
    const result: StreamEvent[] = [];

    if (event.type === 'message_start') {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      return result;
    }

    if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block?.type === 'tool_use') {
        this.inToolUse = true;
        this.currentToolId = block.id;
        this.currentToolName = block.name;
        this.currentToolInput = '';
      } else if (block?.type === 'thinking') {
        this.inThinking = true;
        this.curThinkingText = '';
        this.curSignature = '';
      } else if (block?.type === 'redacted_thinking') {
        this.thinkingBlocks.push({ type: 'redacted_thinking', data: block.data });
      }
      return result;
    }

    if (event.type === 'content_block_delta') {
      if (event.delta?.type === 'text_delta') {
        result.push({ assistantResponseEvent: { content: event.delta.text, modelId: this.modelId } });
      }
      if (event.delta?.type === 'thinking_delta') {
        this.curThinkingText += event.delta.thinking;
        result.push({ reasoningContentEvent: { text: event.delta.thinking } });
      }
      if (event.delta?.type === 'signature_delta') {
        this.curSignature += event.delta.signature;
      }
      if (event.delta?.type === 'input_json_delta') {
        this.currentToolInput += event.delta.partial_json;
      }
      return result;
    }

    if (event.type === 'content_block_stop') {
      // Finish thinking block
      if (this.inThinking) {
        if (this.curSignature) {
          result.push({ reasoningContentEvent: { signature: this.curSignature } });
        }
        this.thinkingBlocks.push({
          type: 'thinking',
          thinking: this.curThinkingText,
          signature: this.curSignature,
        });
        this.inThinking = false;
        this.curThinkingText = '';
        this.curSignature = '';
      }

      // Finish tool use
      if (this.inToolUse) {
        result.push({
          toolUseEvent: {
            toolUseId: this.currentToolId,
            name: this.currentToolName,
            input: this.currentToolInput || '{}',
          },
        });
        this.toolUseIds.push(this.currentToolId);
        this.inToolUse = false;
        this.currentToolId = '';
        this.currentToolName = '';
        this.currentToolInput = '';
      }
      return result;
    }

    if (event.type === 'message_delta' && event.usage) {
      result.push({
        metadataEvent: {
          type: 'token_usage',
          inputTokens: event.usage.input_tokens || 0,
          outputTokens: event.usage.output_tokens || 0,
        },
      });
    }

    return result;
  }

  flush(): StreamEvent[] {
    const result: StreamEvent[] = [];
    if (this.inToolUse) {
      result.push({
        toolUseEvent: {
          toolUseId: this.currentToolId,
          name: this.currentToolName,
          input: this.currentToolInput || '{}',
        },
      });
      this.inToolUse = false;
    }
    return result;
  }
}

// ============ OpenAI Stream Parser ============

/**
 * Parses OpenAI Responses API SSE stream and converts to Kiro-format events.
 */
export class OpenAiStreamParser {
  conversationId: string;
  modelId: string;
  sentMetadata = false;
  toolId = '';
  toolName = '';
  toolInput = '';
  inTool = false;

  constructor(conversationId: string, modelId: string) {
    this.conversationId = conversationId;
    this.modelId = modelId;
  }

  processLine(line: string): StreamEvent[] {
    if (!line.startsWith('data:')) return [];
    const data = line.slice(line.indexOf(':') + 1).trim();
    if (!data || data === '[DONE]') return [];

    let event: any;
    try {
      event = JSON.parse(data);
    } catch {
      return [];
    }

    const result: StreamEvent[] = [];

    // Send metadata on first response event
    if (!this.sentMetadata && (event.type === 'response.created' || event.type === 'response.in_progress')) {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      this.sentMetadata = true;
      return result;
    }

    if (event.type === 'response.output_text.delta') {
      result.push({ assistantResponseEvent: { content: event.delta || '', modelId: this.modelId } });
      return result;
    }

    if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
      this.inTool = true;
      this.toolId = event.item.call_id || event.item.id || '';
      this.toolName = event.item.name || '';
      this.toolInput = '';
      return result;
    }

    if (event.type === 'response.function_call_arguments.delta') {
      this.toolInput += event.delta || '';
      return result;
    }

    if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
      result.push({
        toolUseEvent: {
          toolUseId: this.toolId || event.item.call_id || '',
          name: this.toolName || event.item.name || '',
          input: this.toolInput || event.item.arguments || '{}',
        },
      });
      this.inTool = false;
      this.toolId = '';
      this.toolName = '';
      this.toolInput = '';
      return result;
    }

    if (event.type === 'response.completed' && event.response?.usage) {
      const usage = event.response.usage;
      result.push({
        metadataEvent: {
          type: 'token_usage',
          inputTokens: usage.input_tokens || 0,
          outputTokens: usage.output_tokens || 0,
        },
      });
      return result;
    }

    return result;
  }

  flush(): StreamEvent[] {
    if (this.inTool) {
      this.inTool = false;
      return [{
        toolUseEvent: {
          toolUseId: this.toolId,
          name: this.toolName,
          input: this.toolInput || '{}',
        },
      }];
    }
    return [];
  }
}

// ============ Gemini Stream Parser ============

/**
 * Parses Gemini SSE stream and converts to Kiro-format events.
 */
export class GeminiStreamParser {
  conversationId: string;
  modelId: string;
  sentMetadata = false;
  toolCounter = 0;

  constructor(conversationId: string, modelId: string) {
    this.conversationId = conversationId;
    this.modelId = modelId;
  }

  processLine(line: string): StreamEvent[] {
    if (!line.startsWith('data:')) return [];
    const data = line.slice(line.indexOf(':') + 1).trim();
    if (!data || data === '[DONE]') return [];

    let event: any;
    try {
      event = JSON.parse(data);
    } catch {
      return [];
    }

    const result: StreamEvent[] = [];

    if (!this.sentMetadata) {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      this.sentMetadata = true;
    }

    const parts = event.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (typeof part.text === 'string' && part.text) {
        result.push({ assistantResponseEvent: { content: part.text, modelId: this.modelId } });
      }
      if (part.functionCall) {
        result.push({
          toolUseEvent: {
            toolUseId: `gemini-${part.functionCall.name}-${this.toolCounter++}`,
            name: part.functionCall.name,
            input: JSON.stringify(part.functionCall.args || {}),
          },
        });
      }
    }

    if (event.usageMetadata) {
      result.push({
        metadataEvent: {
          type: 'token_usage',
          inputTokens: event.usageMetadata.promptTokenCount || 0,
          outputTokens: event.usageMetadata.candidatesTokenCount || 0,
        },
      });
    }

    return result;
  }

  flush(): StreamEvent[] {
    return [];
  }
}

// ============ OpenAI Chat Completions Stream Parser ============

/**
 * Parses OpenAI Chat Completions SSE stream (widely supported by proxies).
 */
export class ChatCompletionsStreamParser {
  conversationId: string;
  modelId: string;
  sentMetadata = false;
  toolCallIndex = -1;
  toolCallId = '';
  toolCallName = '';
  toolCallArgs = '';
  inTool = false;
  toolUseCounter = 0;

  constructor(conversationId: string, modelId: string) {
    this.conversationId = conversationId;
    this.modelId = modelId;
  }

  processLine(line: string): StreamEvent[] {
    if (!line.startsWith('data:')) return [];
    const data = line.slice(line.indexOf(':') + 1).trim();
    if (!data || data === '[DONE]') return [];

    let event: any;
    try { event = JSON.parse(data); } catch { return []; }

    const result: StreamEvent[] = [];

    if (!this.sentMetadata) {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      this.sentMetadata = true;
    }

    const choices = event.choices || [];
    for (const choice of choices) {
      const delta = choice.delta || {};

      // Text content
      if (delta.content) {
        result.push({ assistantResponseEvent: { content: delta.content, modelId: this.modelId } });
      }

      // Tool calls
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          if (tc.id) {
            // New tool call starting
            if (this.inTool) {
              // Flush previous
              result.push({
                toolUseEvent: {
                  toolUseId: this.toolCallId || `tool-${this.toolUseCounter++}`,
                  name: this.toolCallName,
                  input: this.toolCallArgs || '{}',
                },
              });
            }
            this.toolCallId = tc.id;
            this.toolCallName = '';
            this.toolCallArgs = '';
            this.inTool = true;
          }
          if (tc.function?.name) this.toolCallName = tc.function.name;
          if (tc.function?.arguments) this.toolCallArgs += tc.function.arguments;
        }
      }

      // Finish reason → flush current tool call and reset state
      if (choice.finish_reason) {
        if (this.inTool) {
          result.push({
            toolUseEvent: {
              toolUseId: this.toolCallId || `tool-${this.toolUseCounter++}`,
              name: this.toolCallName,
              input: this.toolCallArgs || '{}',
            },
          });
        }
        this.inTool = false;
        this.toolCallId = '';
        this.toolCallName = '';
        this.toolCallArgs = '';
      }
    }

    // Usage
    if (event.usage) {
      result.push({
        metadataEvent: {
          type: 'token_usage',
          inputTokens: event.usage.prompt_tokens || 0,
          outputTokens: event.usage.completion_tokens || 0,
        },
      });
    }

    return result;
  }

  flush(): StreamEvent[] {
    if (this.inTool) {
      this.inTool = false;
      return [{
        toolUseEvent: {
          toolUseId: this.toolCallId || `tool-${this.toolUseCounter++}`,
          name: this.toolCallName,
          input: this.toolCallArgs || '{}',
        },
      }];
    }
    return [];
  }
}

// ============ Factory ============

/** Get the correct stream parser for a given owner */
export function getStreamParser(
  owner: string,
  conversationId: string,
  modelId: string,
): AnthropicStreamParser | OpenAiStreamParser | ChatCompletionsStreamParser | GeminiStreamParser {
  if (owner === 'openai') return new ChatCompletionsStreamParser(conversationId, modelId);
  if (owner === 'gemini') return new GeminiStreamParser(conversationId, modelId);
  return new AnthropicStreamParser(conversationId, modelId);
}
