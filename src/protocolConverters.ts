import { UpstreamRequest, KiroAssistantMessage, KiroUserMessage, ThinkingConfig } from './types';
import { resolveModelId, getModelOwnedBy, getConfig, getThinkingConfig } from './modelManager';
import { getCapturedThinking } from './streamParsers';
import { DEFAULT_MAX_TOKENS } from './constants';

// ============ Helpers ============

/** Extract tool specification */
function parseToolSpec(tool: any): { name: string; description: string; schema: any } {
  const spec = tool?.toolSpecification ?? tool ?? {};
  const schema = spec.inputSchema?.json ?? spec.inputSchema ?? {};
  return { name: spec.name, description: spec.description ?? '', schema };
}

/** Flatten content to string */
function flattenContent(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    return val
      .map((item: any) => {
        if (typeof item === 'string') return item;
        if (item?.text !== undefined) return item.text;
        if (item?.json !== undefined) return JSON.stringify(item.json);
        return JSON.stringify(item);
      })
      .join('\n');
  }
  return JSON.stringify(val);
}

/** Try to parse JSON or return object as-is */
function parseJson(val: unknown): any {
  if (val == null) return {};
  if (typeof val === 'object') return val;
  if (typeof val === 'string') {
    try { return JSON.parse(val); } catch { return {}; }
  }
  return {};
}

/** Get the Kiro model ID from the conversation history */
function getKiroModelId(body: any): string {
  const state = body.conversationState;
  const messages = [
    ...(state.history || []),
    ...(state.currentMessage ? [state.currentMessage] : []),
  ];
  for (let i = messages.length - 1; i >= 0; i--) {
    const modelId = messages[i].userInputMessage?.modelId;
    if (modelId) return modelId;
  }
  return 'CLAUDE_SONNET_4_20250514_V1_0';
}

/** Get conversation ID */
function getConversationId(body: any): string {
  return body.conversationState?.conversationId || 'unknown';
}

// ============ Anthropic Request Builder ============

export function buildAnthropicRequest(body: any): UpstreamRequest {
  const state = body.conversationState;
  const messages = [...(state.history || [])];
  if (state.currentMessage) messages.push(state.currentMessage);

  const anthropicMessages: any[] = [];
  let tools: any[] | undefined;

  for (const msg of messages) {
    if (msg.userInputMessage) {
      const um = msg.userInputMessage as KiroUserMessage;
      const blocks: any[] = [];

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
      const am = msg.assistantResponseMessage as KiroAssistantMessage;
      const blocks: any[] = [];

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
        const thinkingBlocks = firstToolId ? getCapturedThinking(firstToolId) : undefined;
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
  const upstreamModel = resolveModelId(kiroModelId);
  const maxTokens = (getConfig().get('maxTokens', DEFAULT_MAX_TOKENS) as number);
  const thinking = getThinkingConfig();

  let adjustedMaxTokens = maxTokens;
  if (
    'type' in thinking &&
    thinking.type === 'enabled' &&
    'budget_tokens' in thinking &&
    adjustedMaxTokens <= (thinking.budget_tokens || 0)
  ) {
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

// ============ OpenAI Request Builder (Chat Completions) ============

/**
 * Builds OpenAI Chat Completions format (widely supported by proxies).
 */
export function buildOpenAiChatRequest(body: any): UpstreamRequest {
  const state = body.conversationState;
  const messages = [...(state.history || [])];
  if (state.currentMessage) messages.push(state.currentMessage);

  const chatMessages: any[] = [];
  let tools: any[] | undefined;

  for (const msg of messages) {
    if (msg.userInputMessage) {
      const um = msg.userInputMessage as KiroUserMessage;
      const parts: any[] = [];

      // Tool results
      if (um.userInputMessageContext?.toolResults) {
        for (const tr of um.userInputMessageContext.toolResults) {
          chatMessages.push({
            role: 'tool',
            tool_call_id: tr.toolUseId,
            content: flattenContent(tr.content),
          });
        }
      }

      if (um.content) parts.push({ type: 'text', text: um.content });
      if (um.images) {
        for (const img of um.images) {
          parts.push({ type: 'image_url', image_url: { url: `data:image/${img.format.toLowerCase()};base64,${img.source.bytes}` } });
        }
      }

      if (parts.length > 0) {
        chatMessages.push({ role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
      } else if (chatMessages.length === 0) {
        // Guard: Chat Completions requires first message role to be user/system
        chatMessages.push({ role: 'user', content: '' });
      }

      if (um.userInputMessageContext?.tools) {
        tools = um.userInputMessageContext.tools.map((tool) => {
          const { name, description, schema } = parseToolSpec(tool);
          return {
            type: 'function',
            function: {
              name,
              description,
              parameters: { type: 'object', properties: schema?.properties ?? {}, required: schema?.required },
            },
          };
        });
      }
    }

    if (msg.assistantResponseMessage) {
      const am = msg.assistantResponseMessage as KiroAssistantMessage;
      const assistant: any = { role: 'assistant', content: am.content || null };

      if (am.toolUses) {
        assistant.tool_calls = am.toolUses.map((tu, idx) => ({
          id: tu.toolUseId,
          type: 'function',
          function: { name: tu.name, arguments: JSON.stringify(parseJson(tu.input)) },
        }));
      }

      if (am.content || am.toolUses) {
        chatMessages.push(assistant);
      }
    }
  }

  const lastUserMsg = [...messages].reverse().find((m) => m.userInputMessage);
  const upstreamModel = resolveModelId(lastUserMsg?.userInputMessage?.modelId || '');
  const maxTokens = getConfig().get('maxTokens', DEFAULT_MAX_TOKENS) as number;

  const reqBody: any = {
    model: upstreamModel,
    messages: chatMessages,
    max_tokens: maxTokens,
    stream: true,
  };

  if (tools && tools.length > 0) {
    reqBody.tools = tools;
    reqBody.tool_choice = 'auto';
  }

  return { owner: 'openai', path: '/v1/chat/completions', model: upstreamModel, body: reqBody };
}

// ============ OpenAI Request Builder (Legacy — not used by default) ============

export function buildOpenAiRequest(body: any): UpstreamRequest {
  const state = body.conversationState;
  const messages = [...(state.history || [])];
  if (state.currentMessage) messages.push(state.currentMessage);

  const input: any[] = [];
  let tools: any[] | undefined;

  for (const msg of messages) {
    if (msg.userInputMessage) {
      const um = msg.userInputMessage as KiroUserMessage;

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

      const parts: any[] = [];
      if (um.content) parts.push({ type: 'input_text', text: um.content });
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
      } else if (parts.length > 0) {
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
      const am = msg.assistantResponseMessage as KiroAssistantMessage;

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
  const upstreamModel = resolveModelId(lastUserMsg?.userInputMessage?.modelId || '');
  const maxTokens = (getConfig().get('maxTokens', DEFAULT_MAX_TOKENS) as number);

  const reqBody: any = {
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
function sanitizeSchema(schema: unknown): any {
  if (!schema || typeof schema !== 'object') return { type: 'object' };
  const allowed = ['type', 'description', 'enum', 'items', 'properties', 'required', 'nullable', 'format'];
  const result: any = {};
  const obj = schema as Record<string, unknown>;

  for (const key of allowed) {
    if (obj[key] !== undefined) result[key] = obj[key];
  }

  if (result.properties && typeof result.properties === 'object') {
    const sanitized: any = {};
    for (const [k, v] of Object.entries(result.properties)) {
      sanitized[k] = sanitizeSchema(v);
    }
    result.properties = sanitized;
  }

  if (result.items) result.items = sanitizeSchema(result.items);
  if (!result.type) result.type = 'object';

  return result;
}

export function buildGeminiRequest(body: any): UpstreamRequest {
  const state = body.conversationState;
  const messages = [...(state.history || [])];
  if (state.currentMessage) messages.push(state.currentMessage);

  // Build toolUseId → toolName map
  const toolNameMap: Record<string, string> = {};
  for (const msg of messages) {
    for (const tu of msg.assistantResponseMessage?.toolUses ?? []) {
      toolNameMap[tu.toolUseId] = tu.name;
    }
  }

  const contents: any[] = [];
  let tools: any[] | undefined;

  for (const msg of messages) {
    if (msg.userInputMessage) {
      const um = msg.userInputMessage as KiroUserMessage;
      const parts: any[] = [];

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

      if (um.content) parts.push({ text: um.content });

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

      if (parts.length > 0) contents.push({ role: 'user', parts });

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
      const am = msg.assistantResponseMessage as KiroAssistantMessage;
      const parts: any[] = [];

      if (am.content) parts.push({ text: am.content });

      if (am.toolUses) {
        for (const tu of am.toolUses) {
          parts.push({ functionCall: { name: tu.name, args: parseJson(tu.input) } });
        }
      }

      if (parts.length > 0) contents.push({ role: 'model', parts });
    }
  }

  const lastUserMsg = [...messages].reverse().find((m) => m.userInputMessage);
  const upstreamModel = resolveModelId(lastUserMsg?.userInputMessage?.modelId || '');
  const maxTokens = (getConfig().get('maxTokens', DEFAULT_MAX_TOKENS) as number);

  const reqBody: any = {
    contents,
    generationConfig: { maxOutputTokens: maxTokens },
  };

  if (tools && tools.length > 0) reqBody.tools = tools;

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
 * Falls back to the user's configured apiType when model info is unavailable.
 */
export function buildUpstreamRequest(body: any): UpstreamRequest {
  const kiroModelId = getKiroModelId(body);
  const upstreamModel = resolveModelId(kiroModelId);

  // 1. Check model cache for owner info
  let owner = getModelOwnedBy(upstreamModel) || getModelOwnedBy(kiroModelId);

  // 2. Check modelMappings config for explicit owner
  if (!owner) {
    const modelMappings = (getConfig().get('modelMappings', []) || []) as any[];
    const entry = modelMappings.find((e: any) => e.kiroModelId === kiroModelId);
    if (entry?.owner) owner = entry.owner;
  }

  // 3. Fallback to user's configured apiType
  if (!owner) {
    owner = (getConfig().get('apiType', 'anthropic') as string);
  }

  // 4. Override: when using custom endpoint, always use openai protocol
  const apiType = getConfig().get('apiType', 'anthropic') as string;
  if (apiType === 'custom') {
    owner = 'openai';
  }

  if (owner === 'openai') return buildOpenAiChatRequest(body);
  if (owner === 'gemini') {
    const geminiReq = buildGeminiRequest(body);
    return { ...geminiReq, owner };
  }
  return buildAnthropicRequest(body);
}

export { getConversationId, getKiroModelId };
