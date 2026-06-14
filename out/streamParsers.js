"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GeminiStreamParser = exports.OpenAiStreamParser = exports.AnthropicStreamParser = void 0;
exports.storeCapturedThinking = storeCapturedThinking;
exports.getCapturedThinking = getCapturedThinking;
exports.getStreamParser = getStreamParser;
/**
 * Global store for captured thinking blocks (keyed by toolUseId).
 * This allows thinking blocks captured during streaming to be injected into
 * subsequent assistant messages (Anthropic "thinking" feature).
 */
const capturedThinking = new Map();
/** Store captured thinking blocks for later retrieval */
function storeCapturedThinking(toolUseIds, blocks) {
    if (blocks.length === 0 || toolUseIds.length === 0)
        return;
    for (const id of toolUseIds) {
        if (id)
            capturedThinking.set(id, blocks);
    }
    // Evict old entries if map grows too large (> 1000)
    while (capturedThinking.size > 1000) {
        const firstKey = capturedThinking.keys().next().value;
        if (firstKey === undefined)
            break;
        capturedThinking.delete(firstKey);
    }
}
/** Retrieve captured thinking blocks for a tool use */
function getCapturedThinking(toolUseId) {
    return capturedThinking.get(toolUseId);
}
// ============ Anthropic Stream Parser ============
/**
 * Parses Anthropic SSE stream events and converts to Kiro-format events.
 */
class AnthropicStreamParser {
    constructor(conversationId, modelId) {
        this.currentToolId = '';
        this.currentToolName = '';
        this.currentToolInput = '';
        this.inToolUse = false;
        this.inThinking = false;
        this.curThinkingText = '';
        this.curSignature = '';
        this.thinkingBlocks = [];
        this.toolUseIds = [];
        this.conversationId = conversationId;
        this.modelId = modelId;
    }
    getCapturedThinking() {
        return { toolUseIds: this.toolUseIds, blocks: this.thinkingBlocks };
    }
    processLine(line) {
        if (!line.startsWith('data: '))
            return [];
        const data = line.slice(6).trim();
        if (!data || data === '[DONE]')
            return [];
        try {
            return this.handleEvent(JSON.parse(data));
        }
        catch {
            return [];
        }
    }
    handleEvent(event) {
        const result = [];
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
            }
            else if (block?.type === 'thinking') {
                this.inThinking = true;
                this.curThinkingText = '';
                this.curSignature = '';
            }
            else if (block?.type === 'redacted_thinking') {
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
    flush() {
        const result = [];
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
exports.AnthropicStreamParser = AnthropicStreamParser;
// ============ OpenAI Stream Parser ============
/**
 * Parses OpenAI Responses API SSE stream and converts to Kiro-format events.
 */
class OpenAiStreamParser {
    constructor(conversationId, modelId) {
        this.sentMetadata = false;
        this.toolId = '';
        this.toolName = '';
        this.toolInput = '';
        this.inTool = false;
        this.conversationId = conversationId;
        this.modelId = modelId;
    }
    processLine(line) {
        if (!line.startsWith('data:'))
            return [];
        const data = line.slice(line.indexOf(':') + 1).trim();
        if (!data || data === '[DONE]')
            return [];
        let event;
        try {
            event = JSON.parse(data);
        }
        catch {
            return [];
        }
        const result = [];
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
    flush() {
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
exports.OpenAiStreamParser = OpenAiStreamParser;
// ============ Gemini Stream Parser ============
/**
 * Parses Gemini SSE stream and converts to Kiro-format events.
 */
class GeminiStreamParser {
    constructor(conversationId, modelId) {
        this.sentMetadata = false;
        this.toolCounter = 0;
        this.conversationId = conversationId;
        this.modelId = modelId;
    }
    processLine(line) {
        if (!line.startsWith('data:'))
            return [];
        const data = line.slice(line.indexOf(':') + 1).trim();
        if (!data || data === '[DONE]')
            return [];
        let event;
        try {
            event = JSON.parse(data);
        }
        catch {
            return [];
        }
        const result = [];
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
    flush() {
        return [];
    }
}
exports.GeminiStreamParser = GeminiStreamParser;
// ============ Factory ============
/** Get the correct stream parser for a given owner */
function getStreamParser(owner, conversationId, modelId) {
    if (owner === 'openai')
        return new OpenAiStreamParser(conversationId, modelId);
    if (owner === 'gemini')
        return new GeminiStreamParser(conversationId, modelId);
    return new AnthropicStreamParser(conversationId, modelId);
}
//# sourceMappingURL=streamParsers.js.map