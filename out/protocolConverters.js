"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildAnthropicRequest = buildAnthropicRequest;
exports.buildOpenAiRequest = buildOpenAiRequest;
exports.buildGeminiRequest = buildGeminiRequest;
exports.buildUpstreamRequest = buildUpstreamRequest;
exports.getConversationId = getConversationId;
exports.getKiroModelId = getKiroModelId;
const modelManager_1 = require("./modelManager");
const streamParsers_1 = require("./streamParsers");
const constants_1 = require("./constants");
// ============ Helpers ============
/** Extract tool specification */
function parseToolSpec(tool) {
    const spec = tool?.toolSpecification ?? tool ?? {};
    const schema = spec.inputSchema?.json ?? spec.inputSchema ?? {};
    return { name: spec.name, description: spec.description ?? '', schema };
}
/** Flatten content to string */
function flattenContent(val) {
    if (val == null)
        return '';
    if (typeof val === 'string')
        return val;
    if (Array.isArray(val)) {
        return val
            .map((item) => {
            if (typeof item === 'string')
                return item;
            if (item?.text !== undefined)
                return item.text;
            if (item?.json !== undefined)
                return JSON.stringify(item.json);
            return JSON.stringify(item);
        })
            .join('\n');
    }
    return JSON.stringify(val);
}
/** Try to parse JSON or return object as-is */
function parseJson(val) {
    if (val == null)
        return {};
    if (typeof val === 'object')
        return val;
    if (typeof val === 'string') {
        try {
            return JSON.parse(val);
        }
        catch {
            return {};
        }
    }
    return {};
}
/** Get the Kiro model ID from the conversation history */
function getKiroModelId(body) {
    const state = body.conversationState;
    const messages = [
        ...(state.history || []),
        ...(state.currentMessage ? [state.currentMessage] : []),
    ];
    for (let i = messages.length - 1; i >= 0; i--) {
        const modelId = messages[i].userInputMessage?.modelId;
        if (modelId)
            return modelId;
    }
    return 'CLAUDE_SONNET_4_20250514_V1_0';
}
/** Get conversation ID */
function getConversationId(body) {
    return body.conversationState?.conversationId || 'unknown';
}
// ============ Anthropic Request Builder ============
function buildAnthropicRequest(body) {
    const state = body.conversationState;
    const messages = [...(state.history || [])];
    if (state.currentMessage)
        messages.push(state.currentMessage);
    const anthropicMessages = [];
    let tools;
    for (const msg of messages) {
        if (msg.userInputMessage) {
            const um = msg.userInputMessage;
            const blocks = [];
            // Tool results
            if (um.userInputMessageContext?.toolResults) {
                for (const tr of um.userInputMessageContext.toolResults) {
                    blocks.push({
                        type: 'tool_result',
                        tool_use_id: tr.toolUseId,
                        content: flattenContent(tr.content),
                    });
                }
            }
            // Text content
            if (um.content) {
                blocks.push({ type: 'text', text: um.content });
            }
            // Images
            if (um.images) {
                for (const img of um.images) {
                    blocks.push({
                        type: 'image',
                        source: {
                            type: 'base64',
                            media_type: `image/${img.format.toLowerCase()}`,
                            data: img.source.bytes,
                        },
                    });
                }
            }
            if (blocks.length > 0) {
                const isSingleText = blocks.length === 1 && blocks[0].type === 'text';
                anthropicMessages.push({
                    role: 'user',
                    content: isSingleText ? blocks[0].text : blocks,
                });
            }
            // Tools
            if (um.userInputMessageContext?.tools) {
                tools = um.userInputMessageContext.tools.map((tool) => {
                    const { name, description, schema } = parseToolSpec(tool);
                    return {
                        name,
                        description,
                        input_schema: {
                            type: 'object',
                            properties: schema?.properties ?? {},
                            required: schema?.required,
                        },
                    };
                });
            }
        }
        if (msg.assistantResponseMessage) {
            const am = msg.assistantResponseMessage;
            const blocks = [];
            if (am.content) {
                blocks.push({ type: 'text', text: am.content });
            }
            if (am.toolUses) {
                for (const tu of am.toolUses) {
                    blocks.push({ type: 'tool_use', id: tu.toolUseId, name: tu.name, input: parseJson(tu.input) });
                }
            }
            // Inject captured thinking blocks before the assistant's tool uses
            if (am.toolUses && am.toolUses.length > 0) {
                const firstToolId = am.toolUses[0].toolUseId;
                const thinkingBlocks = firstToolId ? (0, streamParsers_1.getCapturedThinking)(firstToolId) : undefined;
                if (thinkingBlocks && thinkingBlocks.length > 0) {
                    blocks.unshift(...thinkingBlocks);
                }
            }
            const isSingleText = blocks.length === 1 && blocks[0].type === 'text';
            anthropicMessages.push({
                role: 'assistant',
                content: isSingleText ? blocks[0].text : blocks,
            });
        }
    }
    const kiroModelId = [...messages].reverse().find((m) => m.userInputMessage)?.userInputMessage?.modelId || '';
    const upstreamModel = (0, modelManager_1.resolveModelId)(kiroModelId);
    const maxTokens = (0, modelManager_1.getConfig)().get('maxTokens', constants_1.DEFAULT_MAX_TOKENS);
    const thinking = (0, modelManager_1.getThinkingConfig)();
    let adjustedMaxTokens = maxTokens;
    if ('type' in thinking &&
        thinking.type === 'enabled' &&
        'budget_tokens' in thinking &&
        adjustedMaxTokens <= (thinking.budget_tokens || 0)) {
        adjustedMaxTokens = (thinking.budget_tokens || 0) + 4096;
    }
    return {
        owner: 'anthropic',
        path: '/v1/messages',
        model: upstreamModel,
        body: {
            model: upstreamModel,
            messages: anthropicMessages,
            max_tokens: adjustedMaxTokens,
            stream: true,
            tools,
            ...(thinking && 'type' in thinking ? { thinking } : {}),
        },
    };
}
// ============ OpenAI Request Builder ============
function buildOpenAiRequest(body) {
    const state = body.conversationState;
    const messages = [...(state.history || [])];
    if (state.currentMessage)
        messages.push(state.currentMessage);
    const input = [];
    let tools;
    for (const msg of messages) {
        if (msg.userInputMessage) {
            const um = msg.userInputMessage;
            // Tool results
            if (um.userInputMessageContext?.toolResults) {
                for (const tr of um.userInputMessageContext.toolResults) {
                    input.push({
                        type: 'function_call_output',
                        call_id: tr.toolUseId,
                        output: flattenContent(tr.content),
                    });
                }
            }
            const parts = [];
            if (um.content)
                parts.push({ type: 'input_text', text: um.content });
            if (um.images) {
                for (const img of um.images) {
                    parts.push({
                        type: 'input_image',
                        image_url: `data:image/${img.format.toLowerCase()};base64,${img.source.bytes}`,
                    });
                }
            }
            if (parts.length === 1 && parts[0].type === 'input_text') {
                input.push({ role: 'user', content: parts[0].text });
            }
            else if (parts.length > 0) {
                input.push({ role: 'user', content: parts });
            }
            // Tools
            if (um.userInputMessageContext?.tools) {
                tools = um.userInputMessageContext.tools.map((tool) => {
                    const { name, description, schema } = parseToolSpec(tool);
                    return {
                        type: 'function',
                        name,
                        description,
                        parameters: {
                            type: 'object',
                            properties: schema?.properties ?? {},
                            required: schema?.required,
                        },
                    };
                });
            }
        }
        if (msg.assistantResponseMessage) {
            const am = msg.assistantResponseMessage;
            if (am.content) {
                input.push({ role: 'assistant', content: am.content });
            }
            if (am.toolUses) {
                for (const tu of am.toolUses) {
                    input.push({
                        type: 'function_call',
                        call_id: tu.toolUseId,
                        name: tu.name,
                        arguments: JSON.stringify(parseJson(tu.input)),
                    });
                }
            }
        }
    }
    const lastUserMsg = [...messages].reverse().find((m) => m.userInputMessage);
    const upstreamModel = (0, modelManager_1.resolveModelId)(lastUserMsg?.userInputMessage?.modelId || '');
    const maxTokens = (0, modelManager_1.getConfig)().get('maxTokens', constants_1.DEFAULT_MAX_TOKENS);
    const reqBody = {
        model: upstreamModel,
        input,
        max_output_tokens: maxTokens,
        stream: true,
    };
    if (tools && tools.length > 0) {
        reqBody.tools = tools;
        reqBody.tool_choice = 'auto';
    }
    return { owner: 'openai', path: '/v1/responses', model: upstreamModel, body: reqBody };
}
// ============ Gemini Request Builder ============
/** Recursively sanitize a schema object for Gemini (keep only standard JSON Schema fields) */
function sanitizeSchema(schema) {
    if (!schema || typeof schema !== 'object')
        return { type: 'object' };
    const allowed = ['type', 'description', 'enum', 'items', 'properties', 'required', 'nullable', 'format'];
    const result = {};
    const obj = schema;
    for (const key of allowed) {
        if (obj[key] !== undefined)
            result[key] = obj[key];
    }
    if (result.properties && typeof result.properties === 'object') {
        const sanitized = {};
        for (const [k, v] of Object.entries(result.properties)) {
            sanitized[k] = sanitizeSchema(v);
        }
        result.properties = sanitized;
    }
    if (result.items)
        result.items = sanitizeSchema(result.items);
    if (!result.type)
        result.type = 'object';
    return result;
}
function buildGeminiRequest(body) {
    const state = body.conversationState;
    const messages = [...(state.history || [])];
    if (state.currentMessage)
        messages.push(state.currentMessage);
    // Build toolUseId → toolName map
    const toolNameMap = {};
    for (const msg of messages) {
        for (const tu of msg.assistantResponseMessage?.toolUses ?? []) {
            toolNameMap[tu.toolUseId] = tu.name;
        }
    }
    const contents = [];
    let tools;
    for (const msg of messages) {
        if (msg.userInputMessage) {
            const um = msg.userInputMessage;
            const parts = [];
            // Tool results
            if (um.userInputMessageContext?.toolResults) {
                for (const tr of um.userInputMessageContext.toolResults) {
                    parts.push({
                        functionResponse: {
                            name: toolNameMap[tr.toolUseId] || tr.toolUseId,
                            response: { result: flattenContent(tr.content) },
                        },
                    });
                }
            }
            if (um.content)
                parts.push({ text: um.content });
            if (um.images) {
                for (const img of um.images) {
                    parts.push({
                        inlineData: {
                            mimeType: `image/${img.format.toLowerCase()}`,
                            data: img.source.bytes,
                        },
                    });
                }
            }
            if (parts.length > 0)
                contents.push({ role: 'user', parts });
            // Tools
            if (um.userInputMessageContext?.tools) {
                tools = [{
                        functionDeclarations: um.userInputMessageContext.tools.map((tool) => {
                            const { name, description, schema } = parseToolSpec(tool);
                            return { name, description, parameters: sanitizeSchema(schema) };
                        }),
                    }];
            }
        }
        if (msg.assistantResponseMessage) {
            const am = msg.assistantResponseMessage;
            const parts = [];
            if (am.content)
                parts.push({ text: am.content });
            if (am.toolUses) {
                for (const tu of am.toolUses) {
                    parts.push({ functionCall: { name: tu.name, args: parseJson(tu.input) } });
                }
            }
            if (parts.length > 0)
                contents.push({ role: 'model', parts });
        }
    }
    const lastUserMsg = [...messages].reverse().find((m) => m.userInputMessage);
    const upstreamModel = (0, modelManager_1.resolveModelId)(lastUserMsg?.userInputMessage?.modelId || '');
    const maxTokens = (0, modelManager_1.getConfig)().get('maxTokens', constants_1.DEFAULT_MAX_TOKENS);
    const reqBody = {
        contents,
        generationConfig: { maxOutputTokens: maxTokens },
    };
    if (tools && tools.length > 0)
        reqBody.tools = tools;
    return {
        owner: 'gemini',
        path: `/v1beta/models/${upstreamModel}:streamGenerateContent?alt=sse`,
        model: upstreamModel,
        body: reqBody,
    };
}
// ============ Request Router ============
/**
 * Build the upstream request for the appropriate API based on the model's `owned_by`.
 */
function buildUpstreamRequest(body) {
    const kiroModelId = getKiroModelId(body);
    const upstreamModel = (0, modelManager_1.resolveModelId)(kiroModelId);
    const owner = (0, modelManager_1.getModelOwnedBy)(upstreamModel) || (0, modelManager_1.getModelOwnedBy)(kiroModelId) || 'anthropic';
    if (owner === 'openai')
        return buildOpenAiRequest(body);
    if (owner === 'gemini') {
        const geminiReq = buildGeminiRequest(body);
        return { ...geminiReq, owner };
    }
    return buildAnthropicRequest(body);
}
//# sourceMappingURL=protocolConverters.js.map