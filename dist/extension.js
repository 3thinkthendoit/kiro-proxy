"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/extension.ts
var extension_exports = {};
__export(extension_exports, {
  activate: () => activate,
  deactivate: () => deactivate
});
module.exports = __toCommonJS(extension_exports);
var vscode5 = __toESM(require("vscode"));

// src/krsProxy.ts
var http2 = __toESM(require("http"));
var https2 = __toESM(require("https"));
var import_url = require("url");
var import_string_decoder = require("string_decoder");

// src/constants.ts
var KIRO_CPS_UPSTREAM = "https://management.us-east-1.kiro.dev";
var KIRO_KRS_UPSTREAM = "https://runtime.us-east-1.kiro.dev";
var ANTHROPIC_BASE_URL = "https://api.anthropic.com";
var OPENAI_BASE_URL = "https://api.openai.com";
var GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
var DEFAULT_KRS_PORT = 19800;
var DEFAULT_CPS_PORT = 19801;
var MODEL_CACHE_TTL = 6e4;
var PORT_TAKEOVER_INTERVAL = 3e3;
var EVENT_STREAM_CONTENT_TYPE = "application/vnd.amazon.eventstream";
var DEFAULT_MAX_TOKENS = 16384;
var DEFAULT_THINKING_BUDGET = 8192;

// src/portBinder.ts
var PortBinder = class {
  constructor(port, createServer3, label) {
    this.server = null;
    this.retryTimer = null;
    this.stopped = false;
    this.port = port;
    this.createServer = createServer3;
    this.label = label;
  }
  static {
    __name(this, "PortBinder");
  }
  /** Whether this instance is currently hosting the server */
  isHost() {
    return this.server !== null;
  }
  /** Start the server (bind or poll for takeover) */
  async start() {
    await this.tryBind();
    if (this.server) {
      console.log(`[Kiro API Proxy] ${this.label} listening on 127.0.0.1:${this.port}`);
    } else {
      console.log(
        `[Kiro API Proxy] ${this.label} port ${this.port} in use \u2014 reusing shared proxy; will auto-take-over if it closes`
      );
      this.startTakeoverPolling();
    }
  }
  tryBind() {
    return new Promise((resolve) => {
      const srv = this.createServer();
      const errorHandler = /* @__PURE__ */ __name((_err) => {
        this.server = null;
        resolve();
      }, "errorHandler");
      srv.once("error", errorHandler);
      srv.listen(this.port, "127.0.0.1", () => {
        srv.removeListener("error", errorHandler);
        srv.on("error", (err) => {
          console.error(`[Kiro API Proxy] ${this.label} server error:`, err.message);
        });
        this.server = srv;
        resolve();
      });
    });
  }
  startTakeoverPolling() {
    if (this.retryTimer) return;
    this.retryTimer = setInterval(async () => {
      if (this.stopped || this.server) {
        this.clearTimer();
        return;
      }
      await this.tryBind();
      if (this.server) {
        this.clearTimer();
        console.log(`[Kiro API Proxy] ${this.label} took over port ${this.port} (previous host closed)`);
      }
    }, PORT_TAKEOVER_INTERVAL);
  }
  clearTimer() {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }
  /** Stop the server */
  async stop() {
    this.stopped = true;
    this.clearTimer();
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
  }
};

// src/apiProvider.ts
var http = __toESM(require("http"));
var https = __toESM(require("https"));
var vscode = __toESM(require("vscode"));
var httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });
function getApiConfig() {
  const config = vscode.workspace.getConfiguration("kiroApiProxy");
  return {
    apiType: config.get("apiType", "anthropic"),
    apiKey: config.get("apiKey", "") || "",
    apiBaseUrl: config.get("apiBaseUrl", "") || void 0
  };
}
__name(getApiConfig, "getApiConfig");
function isApiConfigured() {
  return !!getApiConfig().apiKey;
}
__name(isApiConfigured, "isApiConfigured");
function normalizeOwner(owner) {
  return owner === "custom" ? "openai" : owner;
}
__name(normalizeOwner, "normalizeOwner");
function buildAuthHeaders(owner, apiKey) {
  const base = { "Content-Type": "application/json" };
  const normalized = normalizeOwner(owner);
  if (normalized === "openai") {
    return { ...base, Authorization: `Bearer ${apiKey}` };
  }
  if (normalized === "gemini") {
    return { ...base, "x-goog-api-key": apiKey, Authorization: `Bearer ${apiKey}` };
  }
  return {
    ...base,
    "x-api-key": apiKey,
    Authorization: `Bearer ${apiKey}`,
    "anthropic-version": "2023-06-01"
  };
}
__name(buildAuthHeaders, "buildAuthHeaders");
function readBody(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}
__name(readBody, "readBody");
function tryParseJson(val) {
  try {
    return JSON.parse(val);
  } catch {
    return val;
  }
}
__name(tryParseJson, "tryParseJson");
function getProviderBaseUrl(owner) {
  const config = getApiConfig();
  if (config.apiBaseUrl) return config.apiBaseUrl.replace(/\/+$/, "");
  const normalized = normalizeOwner(owner);
  if (normalized === "openai") return OPENAI_BASE_URL;
  if (normalized === "gemini") return GEMINI_BASE_URL;
  return ANTHROPIC_BASE_URL;
}
__name(getProviderBaseUrl, "getProviderBaseUrl");
function apiRequest(owner, method, path2, headers, body, timeout = 12e4) {
  const baseUrl = getProviderBaseUrl(owner);
  let effectivePath = path2;
  if (baseUrl.endsWith("/v1") && effectivePath.startsWith("/v1/")) {
    effectivePath = effectivePath.slice(3);
  }
  const fullUrl = baseUrl + (effectivePath.startsWith("/") ? effectivePath : "/" + effectivePath);
  const url = new URL(fullUrl);
  const mod = url.protocol === "http:" ? http : https;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === "http:" ? 80 : 443),
        path: url.pathname + url.search,
        method,
        headers,
        timeout,
        servername: url.hostname,
        agent: url.protocol === "https:" ? httpsAgent : void 0
      },
      (res) => {
        resolve({ statusCode: res.statusCode || 0, headers: res.headers, body: res });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Request timeout"));
    });
    if (body) req.write(body);
    req.end();
  });
}
__name(apiRequest, "apiRequest");
async function fetchModelList(owner) {
  const config = getApiConfig();
  if (!config.apiKey) return [];
  if (owner === "anthropic") return [];
  const headers = buildAuthHeaders(owner, config.apiKey);
  const res = await apiRequest(owner, "GET", "/v1/models", {
    ...headers,
    accept: "application/json"
  }, void 0, 15e3);
  const body = await readBody(res.body);
  if (!(res.statusCode >= 200 && res.statusCode < 300)) {
    throw new Error(`API returned ${res.statusCode}: ${body.slice(0, 200)}`);
  }
  const data = JSON.parse(body);
  const rawModels = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : Array.isArray(data) ? data : [];
  return rawModels.filter((m) => m && (m.id || m.modelId)).map((m) => ({
    id: String(m.id || m.modelId),
    name: String(m.display_name || m.name || m.modelName || m.id || m.modelId),
    ownedBy: classifyOwnedBy(m.owned_by || m.ownedBy || m.owner)
  }));
}
__name(fetchModelList, "fetchModelList");
function classifyOwnedBy(ownedBy) {
  const lower = String(ownedBy || "").toLowerCase();
  if (lower.includes("anthropic") || lower.includes("claude")) return "anthropic";
  if (lower.includes("openai") || lower.includes("gpt")) return "openai";
  if (lower.includes("gemini") || lower.includes("google")) return "gemini";
  return "anthropic";
}
__name(classifyOwnedBy, "classifyOwnedBy");
function stripHopHeaders(headers) {
  const result = { ...headers };
  const hopByHop = [
    "connection",
    "keep-alive",
    "transfer-encoding",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "upgrade"
  ];
  for (const key of hopByHop) delete result[key];
  return result;
}
__name(stripHopHeaders, "stripHopHeaders");

// src/modelManager.ts
var vscode2 = __toESM(require("vscode"));
var modelCache = [];
var lastFetchTime = 0;
var fetchInProgress = null;
function getConfig() {
  return vscode2.workspace.getConfiguration("kiroApiProxy");
}
__name(getConfig, "getConfig");
async function loadModelList(force = false) {
  const now = Date.now();
  if (!force && modelCache.length > 0 && now - lastFetchTime < MODEL_CACHE_TTL) {
    return modelCache;
  }
  if (fetchInProgress) return fetchInProgress;
  const config = getApiConfig();
  if (!config.apiKey) return modelCache;
  fetchInProgress = (async () => {
    try {
      const models = await fetchModelList(config.apiType);
      if (models.length > 0) {
        modelCache = models;
        lastFetchTime = Date.now();
      }
    } catch (e) {
      console.error("[Kiro API Proxy] loadModelList failed:", e?.message);
    } finally {
      fetchInProgress = null;
    }
    return modelCache;
  })();
  return fetchInProgress;
}
__name(loadModelList, "loadModelList");
function getModelOwnedBy(modelId) {
  return modelCache.find((m) => m.id === modelId)?.ownedBy;
}
__name(getModelOwnedBy, "getModelOwnedBy");
function resolveModelId(kiroModelId) {
  const config = getConfig();
  const mapping = config.get("modelMapping", {}) || {};
  return mapping[kiroModelId] || kiroModelId;
}
__name(resolveModelId, "resolveModelId");
function getThinkingConfig() {
  const config = getConfig();
  const thinking = config.get("thinking", "auto");
  if (thinking === "disabled") return { type: "disabled" };
  if (thinking === "enabled") {
    return { type: "enabled", budget_tokens: config.get("thinkingBudget", DEFAULT_THINKING_BUDGET) };
  }
  return {};
}
__name(getThinkingConfig, "getThinkingConfig");

// src/debug.ts
var fs = __toESM(require("fs"));
var os = __toESM(require("os"));
var path = __toESM(require("path"));
var vscode3 = __toESM(require("vscode"));
var DEBUG_FILE_PATH = path.join(os.tmpdir(), "kiro-api-proxy-debug.jsonl");
function getDebugLogPath() {
  return DEBUG_FILE_PATH;
}
__name(getDebugLogPath, "getDebugLogPath");
function isDebugEnabled() {
  return vscode3.workspace.getConfiguration("kiroApiProxy").get("debug", false);
}
__name(isDebugEnabled, "isDebugEnabled");
function redactHeaders(headers) {
  const result = {};
  for (const [key, val] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if ((lower === "x-api-key" || lower === "authorization") && val) {
      const str = String(val);
      const suffix = str.length > 12 ? str.slice(-4) : "";
      result[key] = `***redacted(${str.length} chars, \u2026${suffix})`;
    } else {
      result[key] = val;
    }
  }
  return result;
}
__name(redactHeaders, "redactHeaders");
function debugLog(entry) {
  if (isDebugEnabled()) {
    try {
      const line = JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), ...entry }) + "\n";
      fs.appendFileSync(DEBUG_FILE_PATH, line, "utf8");
    } catch {
    }
  }
}
__name(debugLog, "debugLog");
function clearDebugLog() {
  try {
    fs.writeFileSync(DEBUG_FILE_PATH, "", "utf8");
  } catch {
  }
}
__name(clearDebugLog, "clearDebugLog");

// src/streamParsers.ts
var capturedThinking = /* @__PURE__ */ new Map();
function storeCapturedThinking(toolUseIds, blocks) {
  if (blocks.length === 0 || toolUseIds.length === 0) return;
  for (const id of toolUseIds) {
    if (id) capturedThinking.set(id, blocks);
  }
  while (capturedThinking.size > 1e3) {
    const firstKey = capturedThinking.keys().next().value;
    if (firstKey === void 0) break;
    capturedThinking.delete(firstKey);
  }
}
__name(storeCapturedThinking, "storeCapturedThinking");
function getCapturedThinking(toolUseId) {
  return capturedThinking.get(toolUseId);
}
__name(getCapturedThinking, "getCapturedThinking");
var AnthropicStreamParser = class {
  constructor(conversationId, modelId) {
    this.currentToolId = "";
    this.currentToolName = "";
    this.currentToolInput = "";
    this.inToolUse = false;
    this.inThinking = false;
    this.curThinkingText = "";
    this.curSignature = "";
    this.thinkingBlocks = [];
    this.toolUseIds = [];
    this.conversationId = conversationId;
    this.modelId = modelId;
  }
  static {
    __name(this, "AnthropicStreamParser");
  }
  getCapturedThinking() {
    return { toolUseIds: this.toolUseIds, blocks: this.thinkingBlocks };
  }
  processLine(line) {
    if (!line.startsWith("data: ")) return [];
    const data = line.slice(6).trim();
    if (!data || data === "[DONE]") return [];
    try {
      return this.handleEvent(JSON.parse(data));
    } catch {
      return [];
    }
  }
  handleEvent(event) {
    const result = [];
    if (event.type === "message_start") {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      return result;
    }
    if (event.type === "content_block_start") {
      const block = event.content_block;
      if (block?.type === "tool_use") {
        this.inToolUse = true;
        this.currentToolId = block.id;
        this.currentToolName = block.name;
        this.currentToolInput = "";
      } else if (block?.type === "thinking") {
        this.inThinking = true;
        this.curThinkingText = "";
        this.curSignature = "";
      } else if (block?.type === "redacted_thinking") {
        this.thinkingBlocks.push({ type: "redacted_thinking", data: block.data });
      }
      return result;
    }
    if (event.type === "content_block_delta") {
      if (event.delta?.type === "text_delta") {
        result.push({ assistantResponseEvent: { content: event.delta.text, modelId: this.modelId } });
      }
      if (event.delta?.type === "thinking_delta") {
        this.curThinkingText += event.delta.thinking;
        result.push({ reasoningContentEvent: { text: event.delta.thinking } });
      }
      if (event.delta?.type === "signature_delta") {
        this.curSignature += event.delta.signature;
      }
      if (event.delta?.type === "input_json_delta") {
        this.currentToolInput += event.delta.partial_json;
      }
      return result;
    }
    if (event.type === "content_block_stop") {
      if (this.inThinking) {
        if (this.curSignature) {
          result.push({ reasoningContentEvent: { signature: this.curSignature } });
        }
        this.thinkingBlocks.push({
          type: "thinking",
          thinking: this.curThinkingText,
          signature: this.curSignature
        });
        this.inThinking = false;
        this.curThinkingText = "";
        this.curSignature = "";
      }
      if (this.inToolUse) {
        result.push({
          toolUseEvent: {
            toolUseId: this.currentToolId,
            name: this.currentToolName,
            input: this.currentToolInput || "{}"
          }
        });
        this.toolUseIds.push(this.currentToolId);
        this.inToolUse = false;
        this.currentToolId = "";
        this.currentToolName = "";
        this.currentToolInput = "";
      }
      return result;
    }
    if (event.type === "message_delta" && event.usage) {
      result.push({
        metadataEvent: {
          type: "token_usage",
          inputTokens: event.usage.input_tokens || 0,
          outputTokens: event.usage.output_tokens || 0
        }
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
          input: this.currentToolInput || "{}"
        }
      });
      this.inToolUse = false;
    }
    return result;
  }
};
var GeminiStreamParser = class {
  constructor(conversationId, modelId) {
    this.sentMetadata = false;
    this.toolCounter = 0;
    this.conversationId = conversationId;
    this.modelId = modelId;
  }
  static {
    __name(this, "GeminiStreamParser");
  }
  processLine(line) {
    if (!line.startsWith("data:")) return [];
    const data = line.slice(line.indexOf(":") + 1).trim();
    if (!data || data === "[DONE]") return [];
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return [];
    }
    const result = [];
    if (!this.sentMetadata) {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      this.sentMetadata = true;
    }
    const parts = event.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (typeof part.text === "string" && part.text) {
        result.push({ assistantResponseEvent: { content: part.text, modelId: this.modelId } });
      }
      if (part.functionCall) {
        result.push({
          toolUseEvent: {
            toolUseId: `gemini-${part.functionCall.name}-${this.toolCounter++}`,
            name: part.functionCall.name,
            input: JSON.stringify(part.functionCall.args || {})
          }
        });
      }
    }
    if (event.usageMetadata) {
      result.push({
        metadataEvent: {
          type: "token_usage",
          inputTokens: event.usageMetadata.promptTokenCount || 0,
          outputTokens: event.usageMetadata.candidatesTokenCount || 0
        }
      });
    }
    return result;
  }
  flush() {
    return [];
  }
};
var ChatCompletionsStreamParser = class {
  constructor(conversationId, modelId) {
    this.sentMetadata = false;
    this.toolCallIndex = -1;
    this.toolCallId = "";
    this.toolCallName = "";
    this.toolCallArgs = "";
    this.inTool = false;
    this.toolUseCounter = 0;
    this.conversationId = conversationId;
    this.modelId = modelId;
  }
  static {
    __name(this, "ChatCompletionsStreamParser");
  }
  processLine(line) {
    if (!line.startsWith("data:")) return [];
    const data = line.slice(line.indexOf(":") + 1).trim();
    if (!data || data === "[DONE]") return [];
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return [];
    }
    const result = [];
    if (!this.sentMetadata) {
      result.push({ messageMetadataEvent: { conversationId: this.conversationId } });
      this.sentMetadata = true;
    }
    const choices = event.choices || [];
    for (const choice of choices) {
      const delta = choice.delta || {};
      if (delta.content) {
        result.push({ assistantResponseEvent: { content: delta.content, modelId: this.modelId } });
      }
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          if (tc.id) {
            if (this.inTool) {
              result.push({
                toolUseEvent: {
                  toolUseId: this.toolCallId || `tool-${this.toolUseCounter++}`,
                  name: this.toolCallName,
                  input: this.toolCallArgs || "{}"
                }
              });
            }
            this.toolCallId = tc.id;
            this.toolCallName = "";
            this.toolCallArgs = "";
            this.inTool = true;
          }
          if (tc.function?.name) this.toolCallName = tc.function.name;
          if (tc.function?.arguments) this.toolCallArgs += tc.function.arguments;
        }
      }
      if (choice.finish_reason) {
        if (this.inTool) {
          result.push({
            toolUseEvent: {
              toolUseId: this.toolCallId || `tool-${this.toolUseCounter++}`,
              name: this.toolCallName,
              input: this.toolCallArgs || "{}"
            }
          });
        }
        this.inTool = false;
        this.toolCallId = "";
        this.toolCallName = "";
        this.toolCallArgs = "";
      }
    }
    if (event.usage) {
      result.push({
        metadataEvent: {
          type: "token_usage",
          inputTokens: event.usage.prompt_tokens || 0,
          outputTokens: event.usage.completion_tokens || 0
        }
      });
    }
    return result;
  }
  flush() {
    if (this.inTool) {
      this.inTool = false;
      return [{
        toolUseEvent: {
          toolUseId: this.toolCallId || `tool-${this.toolUseCounter++}`,
          name: this.toolCallName,
          input: this.toolCallArgs || "{}"
        }
      }];
    }
    return [];
  }
};
function getStreamParser(owner, conversationId, modelId) {
  if (owner === "openai") return new ChatCompletionsStreamParser(conversationId, modelId);
  if (owner === "gemini") return new GeminiStreamParser(conversationId, modelId);
  return new AnthropicStreamParser(conversationId, modelId);
}
__name(getStreamParser, "getStreamParser");

// src/protocolConverters.ts
function parseToolSpec(tool) {
  const spec = tool?.toolSpecification ?? tool ?? {};
  const schema = spec.inputSchema?.json ?? spec.inputSchema ?? {};
  return { name: spec.name, description: spec.description ?? "", schema };
}
__name(parseToolSpec, "parseToolSpec");
function flattenContent(val) {
  if (val == null) return "";
  if (typeof val === "string") return val;
  if (Array.isArray(val)) {
    return val.map((item) => {
      if (typeof item === "string") return item;
      if (item?.text !== void 0) return item.text;
      if (item?.json !== void 0) return JSON.stringify(item.json);
      return JSON.stringify(item);
    }).join("\n");
  }
  return JSON.stringify(val);
}
__name(flattenContent, "flattenContent");
function parseJson(val) {
  if (val == null) return {};
  if (typeof val === "object") return val;
  if (typeof val === "string") {
    try {
      return JSON.parse(val);
    } catch {
      return {};
    }
  }
  return {};
}
__name(parseJson, "parseJson");
function getKiroModelId(body) {
  const state = body.conversationState;
  const messages = [
    ...state.history || [],
    ...state.currentMessage ? [state.currentMessage] : []
  ];
  for (let i = messages.length - 1; i >= 0; i--) {
    const modelId = messages[i].userInputMessage?.modelId;
    if (modelId) return modelId;
  }
  return "CLAUDE_SONNET_4_20250514_V1_0";
}
__name(getKiroModelId, "getKiroModelId");
function getConversationId(body) {
  return body.conversationState?.conversationId || "unknown";
}
__name(getConversationId, "getConversationId");
function buildAnthropicRequest(body) {
  const state = body.conversationState;
  const messages = [...state.history || []];
  if (state.currentMessage) messages.push(state.currentMessage);
  const anthropicMessages = [];
  let tools;
  for (const msg of messages) {
    if (msg.userInputMessage) {
      const um = msg.userInputMessage;
      const blocks = [];
      if (um.userInputMessageContext?.toolResults) {
        for (const tr of um.userInputMessageContext.toolResults) {
          blocks.push({
            type: "tool_result",
            tool_use_id: tr.toolUseId,
            content: flattenContent(tr.content)
          });
        }
      }
      if (um.content) {
        blocks.push({ type: "text", text: um.content });
      }
      if (um.images) {
        for (const img of um.images) {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: `image/${img.format.toLowerCase()}`,
              data: img.source.bytes
            }
          });
        }
      }
      if (blocks.length > 0) {
        const isSingleText = blocks.length === 1 && blocks[0].type === "text";
        anthropicMessages.push({
          role: "user",
          content: isSingleText ? blocks[0].text : blocks
        });
      }
      if (um.userInputMessageContext?.tools) {
        tools = um.userInputMessageContext.tools.map((tool) => {
          const { name, description, schema } = parseToolSpec(tool);
          return {
            name,
            description,
            input_schema: {
              type: "object",
              properties: schema?.properties ?? {},
              required: schema?.required
            }
          };
        });
      }
    }
    if (msg.assistantResponseMessage) {
      const am = msg.assistantResponseMessage;
      const blocks = [];
      if (am.content) {
        blocks.push({ type: "text", text: am.content });
      }
      if (am.toolUses) {
        for (const tu of am.toolUses) {
          blocks.push({ type: "tool_use", id: tu.toolUseId, name: tu.name, input: parseJson(tu.input) });
        }
      }
      if (am.toolUses && am.toolUses.length > 0) {
        const firstToolId = am.toolUses[0].toolUseId;
        const thinkingBlocks = firstToolId ? getCapturedThinking(firstToolId) : void 0;
        if (thinkingBlocks && thinkingBlocks.length > 0) {
          blocks.unshift(...thinkingBlocks);
        }
      }
      const isSingleText = blocks.length === 1 && blocks[0].type === "text";
      anthropicMessages.push({
        role: "assistant",
        content: isSingleText ? blocks[0].text : blocks
      });
    }
  }
  const kiroModelId = [...messages].reverse().find((m) => m.userInputMessage)?.userInputMessage?.modelId || "";
  const upstreamModel = resolveModelId(kiroModelId);
  const maxTokens = getConfig().get("maxTokens", DEFAULT_MAX_TOKENS);
  const thinking = getThinkingConfig();
  let adjustedMaxTokens = maxTokens;
  if ("type" in thinking && thinking.type === "enabled" && "budget_tokens" in thinking && adjustedMaxTokens <= (thinking.budget_tokens || 0)) {
    adjustedMaxTokens = (thinking.budget_tokens || 0) + 4096;
  }
  return {
    owner: "anthropic",
    path: "/v1/messages",
    model: upstreamModel,
    body: {
      model: upstreamModel,
      messages: anthropicMessages,
      max_tokens: adjustedMaxTokens,
      stream: true,
      tools,
      ...thinking && "type" in thinking ? { thinking } : {}
    }
  };
}
__name(buildAnthropicRequest, "buildAnthropicRequest");
function buildOpenAiChatRequest(body) {
  const state = body.conversationState;
  const messages = [...state.history || []];
  if (state.currentMessage) messages.push(state.currentMessage);
  const chatMessages = [];
  let tools;
  for (const msg of messages) {
    if (msg.userInputMessage) {
      const um = msg.userInputMessage;
      const parts = [];
      if (um.userInputMessageContext?.toolResults) {
        for (const tr of um.userInputMessageContext.toolResults) {
          chatMessages.push({
            role: "tool",
            tool_call_id: tr.toolUseId,
            content: flattenContent(tr.content)
          });
        }
      }
      if (um.content) parts.push({ type: "text", text: um.content });
      if (um.images) {
        for (const img of um.images) {
          parts.push({ type: "image_url", image_url: { url: `data:image/${img.format.toLowerCase()};base64,${img.source.bytes}` } });
        }
      }
      if (parts.length > 0) {
        chatMessages.push({ role: "user", content: parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts });
      } else if (chatMessages.length === 0) {
        chatMessages.push({ role: "user", content: "" });
      }
      if (um.userInputMessageContext?.tools) {
        tools = um.userInputMessageContext.tools.map((tool) => {
          const { name, description, schema } = parseToolSpec(tool);
          return {
            type: "function",
            function: {
              name,
              description,
              parameters: { type: "object", properties: schema?.properties ?? {}, required: schema?.required }
            }
          };
        });
      }
    }
    if (msg.assistantResponseMessage) {
      const am = msg.assistantResponseMessage;
      const assistant = { role: "assistant", content: am.content || null };
      if (am.toolUses) {
        assistant.tool_calls = am.toolUses.map((tu, idx) => ({
          id: tu.toolUseId,
          type: "function",
          function: { name: tu.name, arguments: JSON.stringify(parseJson(tu.input)) }
        }));
      }
      if (am.content || am.toolUses) {
        chatMessages.push(assistant);
      }
    }
  }
  const lastUserMsg = [...messages].reverse().find((m) => m.userInputMessage);
  const upstreamModel = resolveModelId(lastUserMsg?.userInputMessage?.modelId || "");
  const maxTokens = getConfig().get("maxTokens", DEFAULT_MAX_TOKENS);
  const reqBody = {
    model: upstreamModel,
    messages: chatMessages,
    max_tokens: maxTokens,
    stream: true
  };
  if (tools && tools.length > 0) {
    reqBody.tools = tools;
    reqBody.tool_choice = "auto";
  }
  return { owner: "openai", path: "/v1/chat/completions", model: upstreamModel, body: reqBody };
}
__name(buildOpenAiChatRequest, "buildOpenAiChatRequest");
function sanitizeSchema(schema) {
  if (!schema || typeof schema !== "object") return { type: "object" };
  const allowed = ["type", "description", "enum", "items", "properties", "required", "nullable", "format"];
  const result = {};
  const obj = schema;
  for (const key of allowed) {
    if (obj[key] !== void 0) result[key] = obj[key];
  }
  if (result.properties && typeof result.properties === "object") {
    const sanitized = {};
    for (const [k, v] of Object.entries(result.properties)) {
      sanitized[k] = sanitizeSchema(v);
    }
    result.properties = sanitized;
  }
  if (result.items) result.items = sanitizeSchema(result.items);
  if (!result.type) result.type = "object";
  return result;
}
__name(sanitizeSchema, "sanitizeSchema");
function buildGeminiRequest(body) {
  const state = body.conversationState;
  const messages = [...state.history || []];
  if (state.currentMessage) messages.push(state.currentMessage);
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
      if (um.userInputMessageContext?.toolResults) {
        for (const tr of um.userInputMessageContext.toolResults) {
          parts.push({
            functionResponse: {
              name: toolNameMap[tr.toolUseId] || tr.toolUseId,
              response: { result: flattenContent(tr.content) }
            }
          });
        }
      }
      if (um.content) parts.push({ text: um.content });
      if (um.images) {
        for (const img of um.images) {
          parts.push({
            inlineData: {
              mimeType: `image/${img.format.toLowerCase()}`,
              data: img.source.bytes
            }
          });
        }
      }
      if (parts.length > 0) contents.push({ role: "user", parts });
      if (um.userInputMessageContext?.tools) {
        tools = [{
          functionDeclarations: um.userInputMessageContext.tools.map((tool) => {
            const { name, description, schema } = parseToolSpec(tool);
            return { name, description, parameters: sanitizeSchema(schema) };
          })
        }];
      }
    }
    if (msg.assistantResponseMessage) {
      const am = msg.assistantResponseMessage;
      const parts = [];
      if (am.content) parts.push({ text: am.content });
      if (am.toolUses) {
        for (const tu of am.toolUses) {
          parts.push({ functionCall: { name: tu.name, args: parseJson(tu.input) } });
        }
      }
      if (parts.length > 0) contents.push({ role: "model", parts });
    }
  }
  const lastUserMsg = [...messages].reverse().find((m) => m.userInputMessage);
  const upstreamModel = resolveModelId(lastUserMsg?.userInputMessage?.modelId || "");
  const maxTokens = getConfig().get("maxTokens", DEFAULT_MAX_TOKENS);
  const reqBody = {
    contents,
    generationConfig: { maxOutputTokens: maxTokens }
  };
  if (tools && tools.length > 0) reqBody.tools = tools;
  return {
    owner: "gemini",
    path: `/v1beta/models/${upstreamModel}:streamGenerateContent?alt=sse`,
    model: upstreamModel,
    body: reqBody
  };
}
__name(buildGeminiRequest, "buildGeminiRequest");
function buildUpstreamRequest(body) {
  const kiroModelId = getKiroModelId(body);
  const upstreamModel = resolveModelId(kiroModelId);
  let owner = getModelOwnedBy(upstreamModel) || getModelOwnedBy(kiroModelId);
  if (!owner) {
    const modelMappings = getConfig().get("modelMappings", []) || [];
    const entry = modelMappings.find((e) => e.kiroModelId === kiroModelId);
    if (entry?.owner) owner = entry.owner;
  }
  if (!owner) {
    owner = getConfig().get("apiType", "anthropic");
  }
  const apiType = getConfig().get("apiType", "anthropic");
  if (apiType === "custom") {
    owner = "openai";
  }
  if (owner === "openai") return buildOpenAiChatRequest(body);
  if (owner === "gemini") {
    const geminiReq = buildGeminiRequest(body);
    return { ...geminiReq, owner };
  }
  return buildAnthropicRequest(body);
}
__name(buildUpstreamRequest, "buildUpstreamRequest");

// src/eventStreamEncoder.ts
var HEADER_TYPE_STRING = 7;
var CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();
function crc32(data, start = 0, end = data.length) {
  let crc = 4294967295;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 255] ^ crc >>> 8;
  }
  return (crc ^ 4294967295) >>> 0;
}
__name(crc32, "crc32");
function encodeHeader(name, value) {
  const nameBuf = Buffer.from(name, "utf8");
  const valueBuf = Buffer.from(value, "utf8");
  const buf = Buffer.alloc(1 + nameBuf.length + 1 + 2 + valueBuf.length);
  let offset = 0;
  buf.writeUInt8(nameBuf.length, offset);
  offset += 1;
  nameBuf.copy(buf, offset);
  offset += nameBuf.length;
  buf.writeUInt8(HEADER_TYPE_STRING, offset);
  offset += 1;
  buf.writeUInt16BE(valueBuf.length, offset);
  offset += 2;
  valueBuf.copy(buf, offset);
  return buf;
}
__name(encodeHeader, "encodeHeader");
function encodeEventMessage(eventType, payload) {
  const headers = Buffer.concat([
    encodeHeader(":message-type", "event"),
    encodeHeader(":event-type", eventType),
    encodeHeader(":content-type", "application/json")
  ]);
  const payloadBuf = Buffer.from(JSON.stringify(payload), "utf8");
  const headersLength = headers.length;
  const totalLength = 12 + headersLength + payloadBuf.length + 4;
  const buf = Buffer.alloc(totalLength);
  let offset = 0;
  buf.writeUInt32BE(totalLength, offset);
  offset += 4;
  buf.writeUInt32BE(headersLength, offset);
  offset += 4;
  buf.writeUInt32BE(crc32(buf, 0, 8), offset);
  offset += 4;
  headers.copy(buf, offset);
  offset += headersLength;
  payloadBuf.copy(buf, offset);
  offset += payloadBuf.length;
  buf.writeUInt32BE(crc32(buf, 0, offset), offset);
  return buf;
}
__name(encodeEventMessage, "encodeEventMessage");
function encodeExceptionMessage(exceptionType, payload) {
  const headers = Buffer.concat([
    encodeHeader(":message-type", "exception"),
    encodeHeader(":exception-type", exceptionType),
    encodeHeader(":content-type", "application/json")
  ]);
  const payloadBuf = Buffer.from(JSON.stringify(payload), "utf8");
  const headersLength = headers.length;
  const totalLength = 12 + headersLength + payloadBuf.length + 4;
  const buf = Buffer.alloc(totalLength);
  let offset = 0;
  buf.writeUInt32BE(totalLength, offset);
  offset += 4;
  buf.writeUInt32BE(headersLength, offset);
  offset += 4;
  buf.writeUInt32BE(crc32(buf, 0, 8), offset);
  offset += 4;
  headers.copy(buf, offset);
  offset += headersLength;
  payloadBuf.copy(buf, offset);
  offset += payloadBuf.length;
  buf.writeUInt32BE(crc32(buf, 0, offset), offset);
  return buf;
}
__name(encodeExceptionMessage, "encodeExceptionMessage");
function writeEvent(output, event) {
  if (event.assistantResponseEvent) {
    output.write(encodeEventMessage("assistantResponseEvent", event.assistantResponseEvent));
  } else if (event.messageMetadataEvent) {
    output.write(encodeEventMessage("messageMetadataEvent", event.messageMetadataEvent));
  } else if (event.toolUseEvent) {
    output.write(encodeEventMessage("toolUseEvent", { ...event.toolUseEvent, stop: true }));
  } else if (event.reasoningContentEvent) {
    output.write(encodeEventMessage("reasoningContentEvent", event.reasoningContentEvent));
  }
}
__name(writeEvent, "writeEvent");

// src/krsProxy.ts
var KrsProxy = class {
  static {
    __name(this, "KrsProxy");
  }
  constructor(port, context) {
    this.context = context;
    this.binder = new PortBinder(
      port,
      () => http2.createServer((req, res) => this.handleRequest(req, res)),
      "KRS"
    );
  }
  start() {
    return this.binder.start();
  }
  stop() {
    return this.binder.stop();
  }
  handleRequest(req, res) {
    const path2 = req.url || "/";
    const method = req.method || "GET";
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");
    if (method === "OPTIONS") {
      res.writeHead(200);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", async () => {
      try {
        if (!getConfig().get("enabled", true)) {
          this.forwardToOfficial(req, res, body);
          return;
        }
        switch (path2) {
          case "/generateAssistantResponse":
          case "/SendMessageStreaming":
            await this.handleGenerateAssistantResponse(res, body);
            break;
          default:
            console.log(`[Kiro API Proxy] Unhandled endpoint: ${method} ${path2}`);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end("{}");
        }
      } catch (e) {
        console.error("[Kiro API Proxy] Error:", e.message);
        res.writeHead(500, {
          "Content-Type": "application/json",
          "x-amzn-errortype": "InternalServerException"
        });
        res.end(JSON.stringify({ __type: "InternalServerException", message: e.message }));
      }
    });
  }
  /** Forward to Kiro official when extension is disabled */
  forwardToOfficial(req, res, body) {
    const upstream = KIRO_KRS_UPSTREAM.replace(/\/+$/, "");
    const reqUrl = req.url || "/";
    let parsedUrl;
    try {
      parsedUrl = new import_url.URL(upstream + reqUrl);
    } catch {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Invalid upstream URL" }));
      return;
    }
    const bodyBuf = Buffer.from(body);
    const headers = { ...req.headers };
    headers.host = parsedUrl.host;
    if (bodyBuf.length > 0) headers["content-length"] = String(bodyBuf.length);
    else delete headers["content-length"];
    if (isDebugEnabled()) {
      debugLog({ phase: "krs-passthrough", method: req.method, path: parsedUrl.pathname, to: parsedUrl.host });
    }
    const proxyReq = https2.request(
      {
        method: req.method || "POST",
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: parsedUrl.pathname + parsedUrl.search,
        headers,
        timeout: 12e4
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, stripHopHeaders(proxyRes.headers));
        proxyRes.pipe(res);
      }
    );
    proxyReq.on("error", (e) => {
      console.error("[Kiro API Proxy] passthrough error:", e.message);
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json", "x-amzn-errortype": "InternalServerException" });
      }
      res.end(JSON.stringify({ message: `passthrough error: ${e.message}` }));
    });
    proxyReq.on("timeout", () => {
      proxyReq.destroy();
      if (!res.headersSent) res.writeHead(504, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "passthrough timeout" }));
    });
    if (bodyBuf.length > 0) proxyReq.write(bodyBuf);
    proxyReq.end();
  }
  /** Main handler: Kiro request → upstream API → stream back */
  async handleGenerateAssistantResponse(res, body) {
    let requestBody;
    try {
      requestBody = JSON.parse(body);
    } catch {
      res.writeHead(400);
      res.end("Invalid JSON");
      return;
    }
    if (!isApiConfigured()) {
      const convId2 = getConversationId(requestBody);
      this.writeSetupMessage(res, convId2);
      return;
    }
    const convId = getConversationId(requestBody);
    const kiroModelId = getKiroModelId(requestBody);
    console.log(`[Kiro API Proxy] GenerateAssistantResponse: convId=${convId} model=${kiroModelId}`);
    const upstream = buildUpstreamRequest(requestBody);
    const apiConfig = getApiConfig();
    const headers = buildAuthHeaders(upstream.owner, apiConfig.apiKey);
    const requestBodyStr = JSON.stringify(upstream.body);
    console.log(`[Kiro API Proxy] \u2192 [${upstream.owner}] ${upstream.path} model=${upstream.model}`);
    const debugMode = isDebugEnabled();
    if (debugMode) {
      debugLog({
        phase: "request",
        conversationId: convId,
        kiroModelId,
        owner: upstream.owner,
        path: upstream.path,
        upstreamModel: upstream.model,
        upstreamHeaders: redactHeaders(headers),
        incomingKiroRequest: requestBody,
        upstreamRequestBody: tryParseJson(requestBodyStr)
      });
    }
    try {
      const response = await apiRequest(
        upstream.owner,
        "POST",
        upstream.path,
        headers,
        requestBodyStr,
        12e4
      );
      if (!(response.statusCode >= 200 && response.statusCode < 300)) {
        const errBody = await readBody(response.body);
        console.error(`[Kiro API Proxy] Upstream error ${response.statusCode}: ${errBody}`);
        if (debugMode) {
          debugLog({
            phase: "upstream-error",
            conversationId: convId,
            status: response.statusCode,
            responseBody: tryParseJson(errBody)
          });
        }
        res.writeHead(response.statusCode || 502, {
          "Content-Type": "application/json",
          "x-amzn-errortype": "InternalServerException"
        });
        res.end(
          JSON.stringify({
            __type: "InternalServerException",
            message: `Upstream API error: ${response.statusCode} ${errBody}`
          })
        );
        return;
      }
      res.writeHead(200, {
        "Content-Type": EVENT_STREAM_CONTENT_TYPE,
        "Transfer-Encoding": "chunked"
      });
      const bodyStream = response.body;
      const parser = getStreamParser(upstream.owner, convId, upstream.model);
      let lineBuffer = "";
      let rawResponse = "";
      const decoder = new import_string_decoder.StringDecoder("utf8");
      const onData = /* @__PURE__ */ __name((chunk) => {
        const text = decoder.write(chunk);
        if (debugMode) rawResponse += text;
        lineBuffer += text;
        const lines = lineBuffer.split("\n");
        lineBuffer = lines.pop() || "";
        for (const line of lines) {
          for (const event of parser.processLine(line)) {
            writeEvent(res, event);
          }
        }
      }, "onData");
      const onEnd = /* @__PURE__ */ __name(() => {
        lineBuffer += decoder.end();
        if (lineBuffer.trim()) {
          for (const event of parser.processLine(lineBuffer)) writeEvent(res, event);
        }
        for (const event of parser.flush()) writeEvent(res, event);
        if (parser instanceof AnthropicStreamParser) {
          const { toolUseIds, blocks } = parser.getCapturedThinking();
          storeCapturedThinking(toolUseIds, blocks);
        }
        if (debugMode) {
          debugLog({
            phase: "upstream-response",
            conversationId: convId,
            status: response.statusCode,
            rawUpstreamResponse: rawResponse
          });
        }
        res.end();
      }, "onEnd");
      bodyStream.on("data", onData);
      bodyStream.on("end", onEnd);
      bodyStream.on("error", (e) => {
        console.error("[Kiro API Proxy] Stream read error:", e.message);
        res.write(encodeExceptionMessage("InternalServerException", { message: `Stream error: ${e.message}` }));
        res.end();
      });
      const cleanup = /* @__PURE__ */ __name(() => {
        if (typeof bodyStream.destroy === "function") bodyStream.destroy();
      }, "cleanup");
      res.on("close", cleanup);
      res.on("error", cleanup);
    } catch (e) {
      console.error("[Kiro API Proxy] Fetch error:", e.message);
      res.writeHead(502, {
        "Content-Type": "application/json",
        "x-amzn-errortype": "InternalServerException"
      });
      res.end(JSON.stringify({ __type: "InternalServerException", message: `Failed to reach upstream: ${e.message}` }));
    }
  }
  writeSetupMessage(res, conversationId) {
    const message = `# Kiro API Proxy \u2014 Setup Required

Configure your API in the Kiro Model Config sidebar.

1. Enter your API key
2. Select API type (Anthropic / OpenAI / Gemini)
3. Optionally set a custom base URL
4. Map Kiro models to upstream models
5. Enable the proxy toggle

Once configured, all AI calls will route through your own API.`;
    res.writeHead(200, {
      "Content-Type": EVENT_STREAM_CONTENT_TYPE,
      "Transfer-Encoding": "chunked"
    });
    res.write(encodeEventMessage("messageMetadataEvent", { conversationId }));
    res.write(encodeEventMessage("assistantResponseEvent", { content: message }));
    res.end();
  }
};

// src/cpsProxy.ts
var http3 = __toESM(require("http"));
var https3 = __toESM(require("https"));
var import_url2 = require("url");
var CpsProxy = class {
  static {
    __name(this, "CpsProxy");
  }
  constructor(port, context) {
    this.context = context;
    this.binder = new PortBinder(
      port,
      () => http3.createServer((req, res) => this.handleRequest(req, res)),
      "CPS"
    );
  }
  start() {
    return this.binder.start();
  }
  stop() {
    return this.binder.stop();
  }
  /** Build Kiro-formatted model list — API-fetched + custom models, deduped (API wins) */
  async buildModelList() {
    const config = getConfig();
    const seen = /* @__PURE__ */ new Set();
    const models = [];
    try {
      const dynamicModels = await loadModelList(false);
      for (const m of dynamicModels) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          models.push({ id: m.id, name: m.name, description: `API (${m.ownedBy})` });
        }
      }
    } catch {
    }
    const customModels = config.get("models", []) || [];
    for (const m of customModels) {
      if (m && m.id && !seen.has(m.id)) {
        seen.add(m.id);
        models.push({ id: m.id, name: m.name || m.id, description: "Custom" });
      }
    }
    if (models.length === 0) {
      const mapping = config.get("modelMapping", {}) || {};
      for (const id of Object.keys(mapping)) {
        if (!seen.has(id)) {
          seen.add(id);
          models.push({ id, name: id });
        }
      }
    }
    console.log(`[Kiro API Proxy] buildModelList: ${models.length} models (API: ${seen.size})`);
    const formatted = models.filter((m) => m && m.id).map((m) => ({
      modelId: m.id,
      modelName: m.name || m.id,
      description: m.description || "Custom (via Kiro API Proxy)",
      promptCaching: {
        maximumCacheCheckpointsPerRequest: 4,
        minimumTokensPerCacheCheckpoint: 1024,
        supportsPromptCaching: true
      },
      rateMultiplier: 1,
      rateUnit: "Credit",
      supportedInputTypes: ["TEXT", "IMAGE"],
      tokenLimits: { maxInputTokens: m.maxInputTokens || 2e5, maxOutputTokens: 64e3 }
    }));
    const response = { models: formatted };
    if (formatted.length > 0) response.defaultModel = { modelId: formatted[0].modelId };
    return response;
  }
  /** Build Kiro-formatted usage response */
  buildUsageResponse() {
    const config = getConfig();
    const explicit = config.get("usageResponse", {});
    if (explicit && typeof explicit === "object" && !Array.isArray(explicit) && Object.keys(explicit).length > 0) {
      return explicit;
    }
    const usageConfig = config.get("usage", {});
    const items = usageConfig && Array.isArray(usageConfig.items) ? usageConfig.items : [];
    if (items.length === 0) return {};
    const now = Math.floor(Date.now() / 1e3);
    let nextReset;
    if (usageConfig.nextDateReset) nextReset = Number(usageConfig.nextDateReset);
    else if (usageConfig.resetDate) {
      const parsed = Date.parse(usageConfig.resetDate);
      nextReset = isNaN(parsed) ? 0 : Math.floor(parsed / 1e3);
    } else nextReset = 0;
    if (!nextReset || isNaN(nextReset)) nextReset = now + 30 * 86400;
    return {
      subscriptionInfo: { subscriptionTitle: usageConfig.planName || "Custom" },
      nextDateReset: nextReset,
      daysUntilReset: Math.max(0, Math.floor((nextReset - now) / 86400)),
      overageConfiguration: { overageStatus: "DISABLED" },
      usageBreakdownList: items.map((item) => ({
        resourceType: item.resourceType || item.name || "CREDIT",
        displayName: item.name || "Usage",
        displayNamePlural: item.name || "Usage",
        currentUsage: Number(item.used) || 0,
        currentUsageWithPrecision: Number(item.used) || 0,
        usageLimit: Number(item.limit) || 0,
        usageLimitWithPrecision: Number(item.limit) || 0,
        currency: item.unit || "USD"
      }))
    };
  }
  handleRequest(req, res) {
    const url = req.url || "/";
    const method = req.method || "GET";
    const pathOnly = url.split("?")[0];
    if (!getConfig().get("enabled", true)) {
      this.forward(req, res, url, method);
      return;
    }
    const amzTarget = req.headers["x-amz-target"] || req.headers["x-amzn-target"] || "";
    const action = amzTarget.split(".").pop()?.replace(/[^a-z0-9]/gi, "").toLowerCase() || "";
    const pathAction = pathOnly.replace(/[^a-z0-9]/gi, "").toLowerCase();
    const contentType = amzTarget ? "application/x-amz-json-1.0" : "application/json";
    if (action === "listavailablemodels" || pathAction.includes("availablemodels")) {
      req.resume();
      this.buildModelList().then((data) => {
        if (isDebugEnabled()) debugLog({ phase: "cps-models", modelCount: data.models.length });
        res.writeHead(200, { "Content-Type": contentType });
        res.end(JSON.stringify(data));
      }).catch((e) => {
        console.error("[Kiro API Proxy] buildModelList failed:", e?.message);
        res.writeHead(200, { "Content-Type": contentType });
        res.end(JSON.stringify({ models: [] }));
      });
      return;
    }
    if (action === "getusagelimits" || pathAction.includes("usagelimit")) {
      const data = this.buildUsageResponse();
      if (isDebugEnabled()) debugLog({ phase: "cps-usage" });
      req.resume();
      res.writeHead(200, { "Content-Type": contentType });
      res.end(JSON.stringify(data));
      return;
    }
    this.forward(req, res, url, method);
  }
  forward(req, res, url, method) {
    const upstream = KIRO_CPS_UPSTREAM.replace(/\/+$/, "");
    let parsedUrl;
    try {
      parsedUrl = new import_url2.URL(upstream + url);
    } catch {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Invalid upstream URL" }));
      return;
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const headers = { ...req.headers };
      headers.host = parsedUrl.host;
      if (body.length > 0) headers["content-length"] = String(body.length);
      else delete headers["content-length"];
      if (isDebugEnabled()) debugLog({ phase: "cps-forward", method, path: url, to: parsedUrl.host });
      const proxyReq = https3.request(
        {
          method,
          hostname: parsedUrl.hostname,
          port: parsedUrl.port || 443,
          path: parsedUrl.pathname + parsedUrl.search,
          headers,
          timeout: 6e4
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, stripHopHeaders(proxyRes.headers));
          proxyRes.pipe(res);
        }
      );
      proxyReq.on("error", (e) => {
        console.error("[Kiro API Proxy] CPS forward error:", e.message);
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: `CPS forward error: ${e.message}` }));
      });
      proxyReq.on("timeout", () => {
        proxyReq.destroy();
        res.writeHead(504, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "CPS forward timeout" }));
      });
      if (body.length > 0) proxyReq.write(body);
      proxyReq.end();
    });
  }
};

// src/modelConfigWebview.ts
var vscode4 = __toESM(require("vscode"));
var ModelConfigWebviewProvider = class {
  static {
    __name(this, "ModelConfigWebviewProvider");
  }
  static {
    this.viewType = "kiroApiProxy.authSidebar";
  }
  constructor(context) {
    this.context = context;
  }
  resolveWebviewView(webviewView, _context, _token) {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri, vscode4.Uri.joinPath(this.context.extensionUri, "src")]
    };
    webviewView.webview.html = this.getHtml();
    webviewView.webview.onDidReceiveMessage((msg) => this.handleMessage(msg));
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.postConfig();
        this.postEnabled();
      }
    });
    this.postConfig();
    this.postEnabled();
  }
  postConfig() {
    const cfg = getApiConfig();
    const config = vscode4.workspace.getConfiguration("kiroApiProxy");
    const customModels = config.get("models", []) || [];
    const profiles = config.get("profiles", []) || [];
    const activeId = config.get("activeProfileId", "") || "";
    this._view?.webview.postMessage({
      type: "configState",
      apiType: cfg.apiType,
      apiKey: cfg.apiKey ? "****" + cfg.apiKey.slice(-4) : "",
      hasKey: !!cfg.apiKey,
      apiBaseUrl: cfg.apiBaseUrl || "",
      models: customModels.map((m) => m.id || m).filter(Boolean),
      profiles,
      activeProfileId: activeId
    });
  }
  postEnabled() {
    const enabled = vscode4.workspace.getConfiguration("kiroApiProxy").get("enabled", true);
    this._view?.webview.postMessage({ type: "enabledState", enabled });
  }
  postStatus(status, message) {
    this._view?.webview.postMessage({ type: "status", status, message });
  }
  async handleMessage(msg) {
    try {
      switch (msg.type) {
        case "saveApiConfig": {
          const config = vscode4.workspace.getConfiguration("kiroApiProxy");
          await config.update("apiType", msg.apiType || "anthropic", vscode4.ConfigurationTarget.Global);
          await config.update("apiBaseUrl", msg.apiBaseUrl || "", vscode4.ConfigurationTarget.Global);
          if (msg.apiKey && !msg.apiKey.startsWith("****")) {
            await config.update("apiKey", msg.apiKey, vscode4.ConfigurationTarget.Global);
          }
          this.postConfig();
          this.postStatus("ok", "\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u91CD\u8F7D\u7A97\u53E3\u540E\u751F\u6548");
          break;
        }
        case "saveProfile": {
          const config = vscode4.workspace.getConfiguration("kiroApiProxy");
          const profiles = (config.get("profiles", []) || []).slice();
          const profileId = (msg.profileId || "").trim();
          const name = (msg.name || "").trim();
          const apiType = msg.apiType || "anthropic";
          const apiKey = msg.apiKey || "";
          const apiBaseUrl = msg.apiBaseUrl || "";
          const models = Array.isArray(msg.models) ? msg.models : [];
          if (!name) {
            this.postStatus("error", "\u8BF7\u8F93\u5165\u914D\u7F6E\u540D\u79F0");
            break;
          }
          if (profileId) {
            const idx = profiles.findIndex((p) => p.id === profileId);
            if (idx >= 0) {
              profiles[idx] = { ...profiles[idx], name, apiType, apiBaseUrl, models };
              if (apiKey && !apiKey.startsWith("****")) {
                profiles[idx].apiKey = apiKey;
              }
              const activeId = config.get("activeProfileId", "") || "";
              if (activeId === profileId) {
                await config.update("apiType", apiType, vscode4.ConfigurationTarget.Global);
                await config.update("apiBaseUrl", apiBaseUrl, vscode4.ConfigurationTarget.Global);
                await config.update("models", models, vscode4.ConfigurationTarget.Global);
                if (apiKey && !apiKey.startsWith("****")) {
                  await config.update("apiKey", apiKey, vscode4.ConfigurationTarget.Global);
                }
              }
            } else {
              this.postStatus("error", "\u672A\u627E\u5230\u8981\u66F4\u65B0\u7684\u914D\u7F6E");
              break;
            }
          } else {
            const newId = "profile_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
            const newProfile = {
              id: newId,
              name,
              apiType,
              apiKey: apiKey && !apiKey.startsWith("****") ? apiKey : "",
              apiBaseUrl: apiBaseUrl || void 0,
              models: models.length > 0 ? models : void 0
            };
            profiles.push(newProfile);
          }
          await config.update("profiles", profiles, vscode4.ConfigurationTarget.Global);
          this.postConfig();
          this.postStatus("ok", profileId ? "\u914D\u7F6E\u5DF2\u66F4\u65B0" : "\u914D\u7F6E\u5DF2\u4FDD\u5B58");
          break;
        }
        case "deleteProfile": {
          const config = vscode4.workspace.getConfiguration("kiroApiProxy");
          const profiles = (config.get("profiles", []) || []).slice();
          const profileId = (msg.profileId || "").trim();
          const idx = profiles.findIndex((p) => p.id === profileId);
          if (idx >= 0) {
            const deletedName = profiles[idx].name;
            profiles.splice(idx, 1);
            await config.update("profiles", profiles, vscode4.ConfigurationTarget.Global);
            const activeId = config.get("activeProfileId", "") || "";
            if (activeId === profileId) {
              await config.update("activeProfileId", "", vscode4.ConfigurationTarget.Global);
            }
            this.postConfig();
            this.postStatus("ok", `\u5DF2\u5220\u9664\u914D\u7F6E: ${deletedName}`);
          } else {
            this.postStatus("error", "\u672A\u627E\u5230\u8981\u5220\u9664\u7684\u914D\u7F6E");
          }
          break;
        }
        case "enableProfile": {
          const config = vscode4.workspace.getConfiguration("kiroApiProxy");
          const profiles = config.get("profiles", []) || [];
          const profileId = (msg.profileId || "").trim();
          const profile = profiles.find((p) => p.id === profileId);
          if (!profile) {
            this.postStatus("error", "\u672A\u627E\u5230\u914D\u7F6E");
            break;
          }
          await config.update("activeProfileId", profileId, vscode4.ConfigurationTarget.Global);
          await config.update("apiType", profile.apiType, vscode4.ConfigurationTarget.Global);
          if (profile.apiKey) {
            await config.update("apiKey", profile.apiKey, vscode4.ConfigurationTarget.Global);
          }
          await config.update("apiBaseUrl", profile.apiBaseUrl || "", vscode4.ConfigurationTarget.Global);
          await config.update("models", profile.models || [], vscode4.ConfigurationTarget.Global);
          this.postConfig();
          this.postStatus("ok", `\u5DF2\u542F\u7528\u914D\u7F6E: ${profile.name}`);
          break;
        }
        case "toggleEnabled": {
          await vscode4.workspace.getConfiguration("kiroApiProxy").update("enabled", !!msg.enabled, vscode4.ConfigurationTarget.Global);
          this.postEnabled();
          this.postStatus("ok", msg.enabled ? "\u5DF2\u542F\u7528\u4EE3\u7406" : "\u5DF2\u6062\u590D Kiro \u5B98\u65B9");
          break;
        }
        case "addModel": {
          const modelId = (msg.modelId || "").trim();
          if (!modelId) break;
          const cfg = vscode4.workspace.getConfiguration("kiroApiProxy");
          const models = (cfg.get("models", []) || []).map((m) => m.id || m).filter(Boolean);
          if (!models.includes(modelId)) {
            models.push(modelId);
            await cfg.update("models", models, vscode4.ConfigurationTarget.Global);
          }
          this.postConfig();
          this.postStatus("ok", `\u5DF2\u6DFB\u52A0\u6A21\u578B: ${modelId}`);
          break;
        }
        case "removeModel": {
          const modelId = (msg.modelId || "").trim();
          const cfg = vscode4.workspace.getConfiguration("kiroApiProxy");
          const models = (cfg.get("models", []) || []).map((m) => m.id || m).filter(Boolean);
          const idx = models.indexOf(modelId);
          if (idx >= 0) {
            models.splice(idx, 1);
            await cfg.update("models", models, vscode4.ConfigurationTarget.Global);
          }
          this.postConfig();
          this.postStatus("ok", `\u5DF2\u79FB\u9664\u6A21\u578B: ${modelId}`);
          break;
        }
        case "getState": {
          this.postConfig();
          this.postEnabled();
          break;
        }
        case "testConnection": {
          try {
            const cfg = getApiConfig();
            if (!cfg.apiKey) {
              this.postStatus("error", "\u8BF7\u5148\u8F93\u5165 API Key");
              break;
            }
            const apiType = cfg.apiType;
            if (apiType === "anthropic") {
              const headers = buildAuthHeaders(apiType, cfg.apiKey);
              const res = await apiRequest(
                apiType,
                "POST",
                "/v1/messages",
                headers,
                JSON.stringify({ model: "claude-sonnet-4-20250514", max_tokens: 1, messages: [{ role: "user", content: "hi" }] }),
                15e3
              );
              if (res.statusCode === 200 || res.statusCode === 401 || res.statusCode === 403) {
                res.body.resume();
                this.postStatus("ok", "Anthropic API \u8FDE\u63A5\u6210\u529F\uFF01");
              } else {
                res.body.resume();
                this.postStatus("error", `API \u8FD4\u56DE ${res.statusCode}`);
              }
            } else if (apiType === "openai") {
              const models = await fetchModelList(apiType);
              this.postStatus("ok", `OpenAI \u8FDE\u63A5\u6210\u529F\uFF01${models.length} \u4E2A\u6A21\u578B\u53EF\u7528`);
            } else if (apiType === "gemini") {
              try {
                const headers = buildAuthHeaders(apiType, cfg.apiKey);
                const res = await apiRequest(apiType, "GET", "/v1beta/models", headers, void 0, 1e4);
                res.body.resume();
                this.postStatus("ok", `Gemini API \u53EF\u8FBE (${res.statusCode})`);
              } catch {
                try {
                  const baseUrl = getProviderBaseUrl(apiType);
                  const res = await apiRequest(apiType, "GET", `/v1beta/models?key=${encodeURIComponent(cfg.apiKey)}`, {}, void 0, 1e4);
                  res.body.resume();
                  this.postStatus("ok", `Gemini API \u53EF\u8FBE (${res.statusCode})`);
                } catch (e2) {
                  this.postStatus("error", "Gemini \u8FDE\u63A5\u5931\u8D25: " + (e2?.message?.slice(0, 60) || "\u672A\u77E5\u9519\u8BEF"));
                }
              }
            } else {
              const headers = buildAuthHeaders("openai", cfg.apiKey);
              try {
                const res = await apiRequest("openai", "GET", "/v1/models", { ...headers, accept: "application/json" }, void 0, 15e3);
                res.body.resume();
                if (res.statusCode === 200) {
                  this.postStatus("ok", "API \u8FDE\u63A5\u6210\u529F\uFF0C\u6A21\u578B\u5217\u8868\u53EF\u7528");
                } else if (res.statusCode === 401 || res.statusCode === 403) {
                  this.postStatus("error", "API Key \u65E0\u6548");
                } else {
                  this.postStatus("ok", `API \u53EF\u8FBE (status ${res.statusCode})\uFF0C\u5C06\u5C1D\u8BD5\u83B7\u53D6\u6A21\u578B`);
                }
              } catch {
                try {
                  const testBody = JSON.stringify({ model: "gpt-3.5-turbo", max_tokens: 1, messages: [{ role: "user", content: "hi" }] });
                  const res = await apiRequest("openai", "POST", "/v1/chat/completions", { ...headers }, testBody, 15e3);
                  res.body.resume();
                  this.postStatus("ok", `API \u8FDE\u63A5\u6210\u529F (chat, status ${res.statusCode})`);
                } catch (e2) {
                  this.postStatus("error", "\u8FDE\u63A5\u5931\u8D25: " + (e2?.message?.slice(0, 60) || "\u672A\u77E5\u9519\u8BEF"));
                }
              }
            }
          } catch (e) {
            const msg2 = e?.message || "";
            if (msg2.includes("401") || msg2.includes("403")) {
              this.postStatus("error", "API Key \u65E0\u6548\u6216\u6743\u9650\u4E0D\u8DB3");
            } else if (msg2.includes("timeout")) {
              this.postStatus("error", "\u8FDE\u63A5\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5 API Base URL");
            } else {
              this.postStatus("error", "\u8FDE\u63A5\u5931\u8D25: " + (msg2.slice(0, 80) || "\u672A\u77E5\u9519\u8BEF"));
            }
          }
          break;
        }
      }
    } catch (e) {
      console.error("[Kiro API Proxy] handleMessage error:", e?.message || e);
      this.postStatus("error", "\u64CD\u4F5C\u5931\u8D25: " + (e?.message?.slice(0, 60) || "\u672A\u77E5\u9519\u8BEF"));
    }
  }
  getHtml() {
    const cspSource = this._view?.webview.cspSource ?? "*";
    const scriptUri = this._view?.webview.asWebviewUri(
      vscode4.Uri.joinPath(this.context.extensionUri, "src", "webview.js")
    );
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${cspSource}; script-src ${cspSource}; font-src ${cspSource};">
<style>
  :root {
    --bg: var(--vscode-sideBar-background, #1e1e2e);
    --fg: var(--vscode-sideBar-foreground, #cdd6f4);
    --muted: var(--vscode-descriptionForeground, #6c7086);
    --card: var(--vscode-editor-background, #181825);
    --border: var(--vscode-panel-border, #313244);
    --accent: var(--vscode-button-background, #cba6f7);
    --accent-fg: var(--vscode-button-foreground, #1e1e2e);
    --danger: #f38ba8; --green: #a6e3a1; --yellow: #f9e2af;
    --input-bg: var(--vscode-input-background, #313244);
    --input-fg: var(--vscode-input-foreground, #cdd6f4);
    --input-border: var(--vscode-input-border, #585b70);
    --radius: 8px;
  }
  * { margin:0; padding:0; box-sizing:border-box; }
  body { padding:12px; font-family:var(--vscode-font-family); font-size:13px; color:var(--fg); line-height:1.5; }
  h2 { font-size:15px; margin-bottom:8px; }
  .desc { font-size:11px; color:var(--muted); margin-bottom:12px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:var(--radius); padding:12px; margin-bottom:10px; }
  .card-title { font-size:12px; font-weight:600; margin-bottom:8px; color:var(--fg); }
  .field { margin-bottom:8px; }
  .field label { display:block; font-size:11px; margin-bottom:3px; color:var(--muted); }
  .field input, .field select {
    width:100%; padding:6px 8px; border:1px solid var(--input-border);
    border-radius:5px; background:var(--input-bg); color:var(--input-fg);
    font-size:12px; font-family:inherit; outline:none;
  }
  .field input:focus, .field select:focus { border-color:var(--accent); }
  .field-row { display:flex; gap:6px; }
  .field-row .field { flex:1; }
  .btn {
    display:inline-flex; align-items:center; gap:4px; padding:5px 12px;
    border:none; border-radius:5px; font-size:11px; font-weight:600;
    cursor:pointer; font-family:inherit;
  }
  .btn-primary { background:var(--accent); color:var(--accent-fg); }
  .btn-primary:hover { opacity:.85; }
  .btn-outline { background:transparent; color:var(--accent); border:1px solid var(--accent); }
  .btn-sm { padding:3px 8px; font-size:10px; }
  .btn-danger { background:transparent; color:var(--danger); border:1px solid var(--danger); font-size:10px; padding:3px 6px; }
  .actions { display:flex; gap:6px; margin-top:8px; }
  .toggle-row { display:flex; align-items:center; justify-content:space-between; }
  .toggle { position:relative; display:inline-block; width:36px; height:20px; flex:none; }
  .toggle input { opacity:0; width:0; height:0; }
  .toggle .slider { position:absolute; inset:0; cursor:pointer; background:var(--input-bg); border:1px solid var(--input-border); border-radius:10px; transition:.2s; }
  .toggle .slider:before { position:absolute; content:""; height:14px; width:14px; left:2px; top:2px; background:var(--fg); border-radius:50%; transition:.2s; }
  .toggle input:checked+.slider { background:var(--accent); border-color:var(--accent); }
  .toggle input:checked+.slider:before { transform:translate(16px,0); background:var(--accent-fg); }
  .toggle-desc { font-size:11px; color:var(--muted); margin-top:4px; }
  .mapping-table { width:100%; font-size:11px; border-collapse:collapse; }
  .mapping-table th { text-align:left; font-weight:600; color:var(--muted); padding:4px 4px 4px 0; border-bottom:1px solid var(--border); font-size:10px; }
  .mapping-table td { padding:6px 4px 6px 0; border-bottom:1px solid var(--border); }
  .mapping-table select { width:100%; padding:3px 4px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .mapping-table input { width:100%; padding:3px 4px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .mapping-add-row { display:flex; gap:6px; margin-top:6px; }
  .mapping-add-row input { flex:1; padding:4px 6px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .toast { position:fixed; bottom:12px; left:12px; right:12px; padding:8px 12px; border-radius:5px; font-size:11px; color:#fff; opacity:0; transform:translateY(8px); transition:all .25s; pointer-events:none; z-index:10; }
  .toast-show { opacity:1; transform:translateY(0); }
  .toast-ok { background:#40a02b; }
  .toast-error { background:#d20f39; }
  .model-add-row { display:flex; gap:6px; margin-bottom:8px; }
  .model-add-row input { flex:1; padding:4px 6px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .model-list { display:flex; flex-direction:column; gap:4px; max-height:180px; overflow-y:auto; }
  .model-item { display:flex; align-items:center; justify-content:space-between; padding:3px 6px; background:var(--card); border:1px solid var(--border); border-radius:4px; font-size:11px; }
  .model-item-name { color:var(--fg); }
  .model-item-tag { font-size:9px; padding:1px 5px; border-radius:3px; margin-left:4px; }
  .model-item-tag.api { background:rgba(166,227,161,.15); color:var(--green); }
  .model-item-tag.custom { background:rgba(203,166,247,.15); color:var(--accent); }
  .model-item-del { color:var(--danger); cursor:pointer; font-size:14px; line-height:1; padding:0 3px; }
  .model-item-del:hover { opacity:.7; }
  .section-title { font-size:12px; font-weight:600; margin-bottom:6px; display:flex; align-items:center; justify-content:space-between; }
  .model-count { font-size:10px; color:var(--muted); }
  .profile-item { display:flex; align-items:center; justify-content:space-between; padding:8px; background:var(--card); border:1px solid var(--border); border-radius:var(--radius); margin-bottom:6px; }
  .profile-item.active { border-color:var(--green); }
  .profile-info { flex:1; min-width:0; }
  .profile-name { font-size:12px; font-weight:600; color:var(--fg); }
  .profile-meta { font-size:10px; color:var(--muted); }
  .profile-actions { display:flex; gap:4px; flex-shrink:0; }
  .active-badge { font-size:9px; padding:1px 5px; border-radius:3px; background:rgba(166,227,161,.15); color:var(--green); margin-left:6px; }
</style>
</head>
<body>

<!-- Header with toggle -->
<div class="toggle-row">
  <h2>Kiro \u6A21\u578B\u914D\u7F6E</h2>
  <div>
    <label class="toggle" title="\u542F\u7528/\u5173\u95ED\u4EE3\u7406">
      <input type="checkbox" id="enableToggle">
      <span class="slider"></span>
    </label>
  </div>
</div>
<div class="toggle-desc" id="toggleDesc">--</div>

<!-- API Configuration -->
<div class="card">
  <div class="card-title">API \u914D\u7F6E</div>
  <div class="field">
    <label>\u914D\u7F6E\u540D\u79F0</label>
    <input id="profileName" type="text" placeholder="\u5982: My Anthropic\uFF08\u7559\u7A7A\u81EA\u52A8\u751F\u6210\uFF09" autocomplete="off">
  </div>
  <input id="editingProfileId" type="hidden" value="">
  <div class="field-row">
    <div class="field">
      <label>API \u7C7B\u578B</label>
      <select id="apiType">
        <option value="anthropic">Anthropic</option>
        <option value="openai">OpenAI</option>
        <option value="gemini">Gemini</option>
        <option value="custom">\u81EA\u5B9A\u4E49</option>
      </select>
    </div>
  </div>
  <div class="field">
    <label>API Key</label>
    <input id="apiKey" type="password" placeholder="sk-ant-... \u6216 sk-..." autocomplete="off">
  </div>
  <div class="field">
    <label>API Base URL <span style="opacity:.6">\uFF08\u53EF\u9009\uFF0C\u4EC5\u81EA\u5B9A\u4E49\u7AEF\u70B9\uFF09</span></label>
    <input id="apiBaseUrl" type="text" placeholder="https://api.anthropic.com" autocomplete="off">
  </div>
  <div class="actions">
    <button class="btn btn-primary btn-sm" id="saveConfigBtn">\u4FDD\u5B58\u4E3A\u914D\u7F6E</button>
    <button class="btn btn-outline btn-sm" id="testConnBtn">\u6D4B\u8BD5\u8FDE\u63A5</button>
  </div>
</div>

<!-- Custom Models -->
<div class="card">
  <div class="section-title">\u81EA\u5B9A\u4E49\u6A21\u578B</div>
  <div class="desc">API \u6A21\u578B\u81EA\u52A8\u83B7\u53D6\uFF0C\u81EA\u5B9A\u4E49\u6A21\u578B\u624B\u52A8\u6DFB\u52A0\u3002\u91CD\u540D\u65F6 API \u4F18\u5148\u3002</div>
  <div class="model-add-row">
    <input id="newModelInput" type="text" placeholder="\u8F93\u5165\u6A21\u578B ID\uFF0C\u5982 qwen36-35b" autocomplete="off">
    <button class="btn btn-primary btn-sm" id="addModelBtn">+</button>
  </div>
  <div id="modelList" class="model-list"></div>
</div>

<!-- Profile List -->
<div class="card">
  <div class="section-title">\u914D\u7F6E\u5217\u8868</div>
  <div id="profileList"></div>
</div>

<div class="toast" id="toast"></div>

<div id="jsDebug" style="position:fixed;top:0;left:0;right:0;padding:4px 8px;background:#d20f39;color:#fff;font-size:10px;z-index:99;display:block;">JS: not started</div>

<script src="${scriptUri}"></script>
</body></html>`;
  }
};

// src/extension.ts
var krsProxy;
var cpsProxy;
var statusBarItem;
var configChangeListener;
async function overrideEndpoints(configKey, port, globalKey) {
  const config = vscode5.workspace.getConfiguration("codewhisperer.config");
  if (!globalThis[globalKey]) {
    const original = config.get(configKey) ?? [];
    const hasLocal = original?.some(
      (item) => /127\.0\.0\.1|localhost/.test(item?.endpoint ?? "")
    );
    globalThis[globalKey] = hasLocal ? [] : original;
  }
  const current = config.get(configKey) ?? [];
  if (current.some(
    (item) => item.endpoint?.includes(`127.0.0.1:${port}`) || item.endpoint?.includes(`localhost:${port}`)
  )) {
    return;
  }
  const override = [
    { region: "us-east-1", endpoint: `http://127.0.0.1:${port}` },
    { region: "eu-central-1", endpoint: `http://127.0.0.1:${port}` }
  ];
  try {
    await config.update(configKey, override, vscode5.ConfigurationTarget.Global);
    console.log(`[Kiro API Proxy] ${configKey} overridden \u2192 127.0.0.1:${port}`);
  } catch (e) {
    console.error(`[Kiro API Proxy] Failed to override ${configKey}:`, e?.message);
    vscode5.window.showErrorMessage(
      `Kiro API Proxy could not write codewhisperer.config.${configKey}. Add this manually:
"${configKey}": ${JSON.stringify(override)}`
    );
  }
}
__name(overrideEndpoints, "overrideEndpoints");
async function restoreEndpoints(configKey, globalKey) {
  const config = vscode5.workspace.getConfiguration("codewhisperer.config");
  let original = globalThis[globalKey] ?? [];
  if (Array.isArray(original) && original.some((item) => /127\.0\.0\.1|localhost/.test(item?.endpoint ?? ""))) {
    original = [];
  }
  const current = config.get(configKey);
  if (JSON.stringify(current) !== JSON.stringify(original)) {
    try {
      await config.update(configKey, original, vscode5.ConfigurationTarget.Global);
      console.log(`[Kiro API Proxy] ${configKey} restored \u2192 Kiro official`);
    } catch (e) {
      console.error(`[Kiro API Proxy] Failed to restore ${configKey}:`, e?.message);
    }
  }
}
__name(restoreEndpoints, "restoreEndpoints");
function updateStatusBar(state, context, apiType, port) {
  if (!statusBarItem) {
    statusBarItem = vscode5.window.createStatusBarItem(vscode5.StatusBarAlignment.Right, 100);
    context.subscriptions.push(statusBarItem);
  }
  switch (state) {
    case "active":
      statusBarItem.text = "$(shield) Kiro Proxy";
      statusBarItem.tooltip = `AI \u2192 ${apiType} API (port ${port})`;
      statusBarItem.command = "kiroApiProxy.focusConfigSidebar";
      statusBarItem.backgroundColor = void 0;
      break;
    case "disabled":
      statusBarItem.text = "$(circle-slash) Kiro Proxy Off";
      statusBarItem.tooltip = "Disabled \u2014 routing to Kiro official";
      statusBarItem.command = "kiroApiProxy.toggle";
      statusBarItem.backgroundColor = void 0;
      break;
    case "error":
      statusBarItem.text = "$(error) Kiro Proxy Error";
      statusBarItem.tooltip = "Proxy failed \u2014 check config";
      statusBarItem.command = "kiroApiProxy.focusConfigSidebar";
      statusBarItem.backgroundColor = new vscode5.ThemeColor("statusBarItem.errorBackground");
      break;
  }
  statusBarItem.show();
}
__name(updateStatusBar, "updateStatusBar");
async function stopProxyServers() {
  if (krsProxy) {
    await krsProxy.stop();
    krsProxy = void 0;
  }
  if (cpsProxy) {
    await cpsProxy.stop();
    cpsProxy = void 0;
  }
}
__name(stopProxyServers, "stopProxyServers");
async function promptReload() {
  const choice = await vscode5.window.showInformationMessage(
    "Kiro \u4EE3\u7406\u5DF2\u5207\u6362\u3002\u91CD\u65B0\u52A0\u8F7D\u7A97\u53E3\u4EE5\u5237\u65B0\u6A21\u578B\u5217\u8868\u3002",
    "\u91CD\u65B0\u52A0\u8F7D"
  );
  if (choice === "\u91CD\u65B0\u52A0\u8F7D") {
    await vscode5.commands.executeCommand("workbench.action.reloadWindow");
  }
}
__name(promptReload, "promptReload");
async function primeKiroExtension() {
  const ext = vscode5.extensions.getExtension("kiro.kiro-agent");
  try {
    await ext?.activate();
  } catch {
  }
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2e3));
    try {
      await vscode5.commands.executeCommand("kiro.usageLimits.getUsageLimits");
      return;
    } catch {
    }
  }
}
__name(primeKiroExtension, "primeKiroExtension");
async function activate(context) {
  const config = getConfig();
  const enabled = config.get("enabled", true);
  const apiType = config.get("apiType", "anthropic");
  const krsPort = config.get("port", DEFAULT_KRS_PORT);
  const cpsPort = config.get("cpsPort", DEFAULT_CPS_PORT);
  try {
    cpsProxy = new CpsProxy(cpsPort, context);
    krsProxy = new KrsProxy(krsPort, context);
    await Promise.all([cpsProxy.start(), krsProxy.start()]);
  } catch (e) {
    console.error("[Kiro API Proxy] Failed to start:", e.message);
    updateStatusBar("error", context);
    return;
  }
  await overrideEndpoints("krsEndpoints", krsPort, "__kiroProxyOriginalEndpoints");
  await overrideEndpoints("cpsEndpoints", cpsPort, "__kiroProxyOriginalCpsEndpoints");
  if (enabled) {
    updateStatusBar("active", context, apiType, krsPort);
    console.log(`[Kiro API Proxy] Started on port ${krsPort}, provider: ${apiType}`);
  } else {
    updateStatusBar("disabled", context);
    console.log("[Kiro API Proxy] Proxy in passthrough mode (disabled)");
  }
  const webviewProvider = new ModelConfigWebviewProvider(context);
  context.subscriptions.push(
    vscode5.window.registerWebviewViewProvider(ModelConfigWebviewProvider.viewType, webviewProvider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );
  primeKiroExtension();
  configChangeListener = vscode5.workspace.onDidChangeConfiguration(async (e) => {
    if (e.affectsConfiguration("kiroApiProxy.enabled")) {
      promptReload();
    }
    if (e.affectsConfiguration("kiroApiProxy")) {
      const cfg = getConfig();
      if (!cfg.get("enabled", true)) {
        updateStatusBar("disabled", context);
        return;
      }
      if (!krsProxy) {
        const port = cfg.get("port", krsPort);
        const cPort = cfg.get("cpsPort", cpsPort);
        await overrideEndpoints("krsEndpoints", port, "__kiroProxyOriginalEndpoints");
        await overrideEndpoints("cpsEndpoints", cPort, "__kiroProxyOriginalCpsEndpoints");
        krsProxy = new KrsProxy(port, context);
        await krsProxy.start();
        cpsProxy = new CpsProxy(cPort, context);
        await cpsProxy.start();
      }
      const at = cfg.get("apiType", "anthropic");
      const p = cfg.get("port", krsPort);
      updateStatusBar("active", context, at, p);
    }
  });
  context.subscriptions.push(configChangeListener);
  context.subscriptions.push(
    vscode5.commands.registerCommand("kiroApiProxy.toggle", async () => {
      const cfg = getConfig();
      await cfg.update("enabled", !cfg.get("enabled", true), vscode5.ConfigurationTarget.Global);
    }),
    vscode5.commands.registerCommand("kiroApiProxy.openDebugLog", async () => {
      if (!isDebugEnabled()) {
        const choice = await vscode5.window.showWarningMessage(
          "Debug logging is off. Enable it, reproduce, then open the log.",
          "Enable Debug Logging"
        );
        if (choice === "Enable Debug Logging") {
          await getConfig().update("debug", true, vscode5.ConfigurationTarget.Global);
        }
        return;
      }
      try {
        const doc = await vscode5.workspace.openTextDocument(vscode5.Uri.file(getDebugLogPath()));
        await vscode5.window.showTextDocument(doc);
      } catch {
        vscode5.window.showInformationMessage(`No debug log yet. Path: ${getDebugLogPath()}`);
      }
    }),
    vscode5.commands.registerCommand("kiroApiProxy.clearDebugLog", () => {
      clearDebugLog();
      vscode5.window.showInformationMessage("Debug log cleared.");
    }),
    vscode5.commands.registerCommand("kiroApiProxy.focusConfigSidebar", () => {
      vscode5.commands.executeCommand("kiroApiProxy.authSidebar.focus");
    }),
    vscode5.commands.registerCommand("kiroApiProxy.refreshStatusBar", () => {
      const cfg = getConfig();
      if (!cfg.get("enabled", true)) {
        updateStatusBar("disabled", context);
        return;
      }
      updateStatusBar(
        "active",
        context,
        cfg.get("apiType", "anthropic"),
        cfg.get("port", DEFAULT_KRS_PORT)
      );
    })
  );
}
__name(activate, "activate");
async function deactivate() {
  if (configChangeListener) {
    configChangeListener.dispose();
    configChangeListener = void 0;
  }
  await stopProxyServers();
  await restoreEndpoints("krsEndpoints", "__kiroProxyOriginalEndpoints");
  await restoreEndpoints("cpsEndpoints", "__kiroProxyOriginalCpsEndpoints");
  if (statusBarItem) {
    statusBarItem.dispose();
    statusBarItem = void 0;
  }
  console.log("[Kiro API Proxy] Extension deactivated");
}
__name(deactivate, "deactivate");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  deactivate
});
