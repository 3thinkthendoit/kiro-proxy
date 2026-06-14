"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.KrsProxy = void 0;
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const vscode = __importStar(require("vscode"));
const url_1 = require("url");
const string_decoder_1 = require("string_decoder");
const portBinder_1 = require("./portBinder");
const cdkAuth_1 = require("./cdkAuth");
const modelManager_1 = require("./modelManager");
const httpUtils_1 = require("./httpUtils");
const debug_1 = require("./debug");
const streamParsers_1 = require("./streamParsers");
const protocolConverters_1 = require("./protocolConverters");
const eventStreamEncoder_1 = require("./eventStreamEncoder");
const constants_1 = require("./constants");
const updateChecker_1 = require("./updateChecker");
// Throttle timers
let lastExpiryWarning = 0;
let lastUpdateCheck = 0;
function triggerExpiryWarning(message) {
    const now = Date.now();
    if (now - lastExpiryWarning < 30000)
        return;
    lastExpiryWarning = now;
    vscode.commands.executeCommand('kiroApiProxy.focusAuthSidebar');
    vscode.window
        .showWarningMessage(message
        ? `授权已过期：${message}`
        : 'CDK / API Key 已过期，请重新激活授权后继续使用。', '去授权')
        .then((choice) => {
        if (choice === '去授权') {
            vscode.commands.executeCommand('kiroApiProxy.focusAuthSidebar');
        }
    });
}
function triggerUpdateCheck(context) {
    const now = Date.now();
    if (now - lastUpdateCheck < 30000)
        return;
    lastUpdateCheck = now;
    (0, updateChecker_1.checkForUpdate)(context, true);
}
/** KRS Proxy: intercepts Kiro Runtime Service calls and routes to upstream API */
class KrsProxy {
    constructor(port, context) {
        this.context = context;
        this.binder = new portBinder_1.PortBinder(port, () => http.createServer((req, res) => this.handleRequest(req, res)), 'KRS');
    }
    /** Get the effective API key (CDK or config apiKey) */
    effectiveKey() {
        return ((0, cdkAuth_1.getEffectiveCdk)(this.context) ||
            (0, modelManager_1.getConfig)().get('apiKey', '') ||
            '');
    }
    start() {
        return this.binder.start();
    }
    stop() {
        return this.binder.stop();
    }
    handleRequest(req, res) {
        const apiType = constants_1.DEFAULT_API_TYPE;
        const apiKey = this.effectiveKey();
        const gatewayUrl = constants_1.DEFAULT_GATEWAY_URL;
        const path = req.url || '/';
        const method = req.method || 'GET';
        // CORS headers for local proxy
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', '*');
        if (method === 'OPTIONS') {
            res.writeHead(200);
            res.end();
            return;
        }
        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                if (!(0, modelManager_1.getConfig)().get('enabled', true)) {
                    this.forwardToOfficial(req, res, body);
                    return;
                }
                switch (path) {
                    case '/generateAssistantResponse':
                        await this.handleGenerateAssistantResponse(res, body, apiType, apiKey, gatewayUrl);
                        break;
                    case '/SendMessageStreaming':
                        await this.handleSendMessageStreaming(res, body, apiType, apiKey, gatewayUrl);
                        break;
                    default:
                        console.log(`[Kiro API Proxy] Unhandled endpoint: ${method} ${path}`);
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end('{}');
                }
            }
            catch (e) {
                console.error('[Kiro API Proxy] Error:', e.message);
                res.writeHead(500, {
                    'Content-Type': 'application/json',
                    'x-amzn-errortype': 'InternalServerException',
                });
                res.end(JSON.stringify({ __type: 'InternalServerException', message: e.message }));
            }
        });
    }
    /** Forward to Kiro official when extension is disabled */
    forwardToOfficial(req, res, body) {
        const upstream = constants_1.KIRO_KRS_UPSTREAM.replace(/\/+$/, '');
        const reqUrl = req.url || '/';
        let parsedUrl;
        try {
            parsedUrl = new url_1.URL(upstream + reqUrl);
        }
        catch {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Invalid krsUpstream URL' }));
            return;
        }
        const bodyBuf = Buffer.from(body);
        const headers = { ...req.headers };
        headers.host = parsedUrl.host;
        if (bodyBuf.length > 0) {
            headers['content-length'] = String(bodyBuf.length);
        }
        else {
            delete headers['content-length'];
        }
        if ((0, debug_1.isDebugEnabled)()) {
            (0, debug_1.debugLog)({ phase: 'krs-passthrough', method: req.method, path: parsedUrl.pathname, to: parsedUrl.host });
        }
        const proxyReq = https.request({
            method: req.method || 'POST',
            hostname: parsedUrl.hostname,
            port: parsedUrl.port || 443,
            path: parsedUrl.pathname + parsedUrl.search,
            headers,
            timeout: 120000,
        }, (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, (0, httpUtils_1.stripHopHeaders)(proxyRes.headers));
            proxyRes.pipe(res);
        });
        proxyReq.on('error', (e) => {
            console.error('[Kiro API Proxy] KRS passthrough error:', e.message);
            if (!res.headersSent) {
                res.writeHead(502, {
                    'Content-Type': 'application/json',
                    'x-amzn-errortype': 'InternalServerException',
                });
            }
            res.end(JSON.stringify({ message: `KRS passthrough error: ${e.message}` }));
        });
        proxyReq.on('timeout', () => {
            proxyReq.destroy();
            if (!res.headersSent) {
                res.writeHead(504, { 'Content-Type': 'application/json' });
            }
            res.end(JSON.stringify({ message: 'KRS passthrough timeout' }));
        });
        if (bodyBuf.length > 0)
            proxyReq.write(bodyBuf);
        proxyReq.end();
    }
    /** Main handler for generateAssistantResponse */
    async handleGenerateAssistantResponse(res, body, apiType, apiKey, gatewayUrl) {
        let requestBody;
        try {
            requestBody = JSON.parse(body);
        }
        catch {
            res.writeHead(400);
            res.end('Invalid JSON');
            return;
        }
        // No API key → show setup message
        if (!apiKey) {
            const convId = (0, protocolConverters_1.getConversationId)(requestBody);
            this.writeSetupMessage(res, convId);
            return;
        }
        const convId = (0, protocolConverters_1.getConversationId)(requestBody);
        const kiroModelId = (0, protocolConverters_1.getKiroModelId)(requestBody);
        console.log(`[Kiro API Proxy] GenerateAssistantResponse: convId=${convId} model=${kiroModelId}`);
        const upstream = (0, protocolConverters_1.buildUpstreamRequest)(requestBody);
        const upstreamModel = upstream.model;
        const headers = this.buildHeaders(upstream.owner, apiKey);
        headers['X-Client-Version'] = this.context?.extension.packageJSON.version || '0.0.0';
        headers['X-Brand'] = constants_1.BRAND.id;
        const requestBodyStr = JSON.stringify(upstream.body);
        console.log(`[Kiro API Proxy] → [${upstream.owner}] ${upstream.path} model=${upstreamModel}`);
        const debugMode = (0, debug_1.isDebugEnabled)();
        if (debugMode) {
            (0, debug_1.debugLog)({
                phase: 'request',
                conversationId: convId,
                kiroModelId,
                owner: upstream.owner,
                path: upstream.path,
                upstreamModel,
                upstreamHeaders: (0, debug_1.redactHeaders)(headers),
                incomingKiroRequest: requestBody,
                upstreamRequestBody: (0, httpUtils_1.tryParseJson)(requestBodyStr),
            });
        }
        try {
            const response = await this.fetchStreamFailover(upstream.path, headers, requestBodyStr);
            if (!response) {
                res.writeHead(502, {
                    'Content-Type': 'application/json',
                    'x-amzn-errortype': 'InternalServerException',
                });
                res.end(JSON.stringify({
                    __type: 'InternalServerException',
                    message: '所有网关节点均不可用，请稍后重试',
                }));
                return;
            }
            // Handle upstream error
            if (!(response.statusCode && response.statusCode >= 200 && response.statusCode < 300)) {
                const errBody = await (0, httpUtils_1.readBody)(response.body);
                console.error(`[Kiro API Proxy] Upstream error ${response.statusCode}: ${errBody}`);
                if (debugMode) {
                    (0, debug_1.debugLog)({
                        phase: 'upstream-error',
                        conversationId: convId,
                        status: response.statusCode,
                        responseBody: (0, httpUtils_1.tryParseJson)(errBody),
                    });
                }
                // 426 → check for extension update
                if (response.statusCode === 426 && this.context) {
                    triggerUpdateCheck(this.context);
                }
                // 403 → check if API key expired
                if (response.statusCode === 403) {
                    const parsed = (0, httpUtils_1.tryParseJson)(errBody);
                    if ((parsed && typeof parsed === 'object' && parsed.code === 'API_KEY_EXPIRED') ||
                        /API_KEY_EXPIRED/i.test(errBody)) {
                        triggerExpiryWarning(parsed && typeof parsed === 'object' ? parsed.message : undefined);
                    }
                }
                res.writeHead(response.statusCode || 502, {
                    'Content-Type': 'application/json',
                    'x-amzn-errortype': 'InternalServerException',
                });
                res.end(JSON.stringify({
                    __type: 'InternalServerException',
                    message: `Upstream API error: ${response.statusCode} ${errBody}`,
                }));
                return;
            }
            // Stream response back as Kiro event stream
            res.writeHead(200, {
                'Content-Type': constants_1.EVENT_STREAM_CONTENT_TYPE,
                'Transfer-Encoding': 'chunked',
            });
            let responseModelId = upstreamModel;
            const bodyStream = response.body;
            const parser = (0, streamParsers_1.getStreamParser)(upstream.owner, convId, responseModelId);
            let lineBuffer = '';
            let rawResponse = '';
            const decoder = new string_decoder_1.StringDecoder('utf8');
            const onData = (chunk) => {
                const text = decoder.write(chunk);
                if (debugMode)
                    rawResponse += text;
                lineBuffer += text;
                const lines = lineBuffer.split('\n');
                lineBuffer = lines.pop() || '';
                for (const line of lines) {
                    for (const event of parser.processLine(line)) {
                        (0, eventStreamEncoder_1.writeEvent)(res, event);
                    }
                }
            };
            const onEnd = () => {
                // Process remaining data
                lineBuffer += decoder.end();
                if (lineBuffer.trim()) {
                    for (const event of parser.processLine(lineBuffer)) {
                        (0, eventStreamEncoder_1.writeEvent)(res, event);
                    }
                }
                // Flush any incomplete tool uses
                for (const event of parser.flush()) {
                    (0, eventStreamEncoder_1.writeEvent)(res, event);
                }
                // Capture thinking blocks for Anthropic
                if (parser instanceof streamParsers_1.AnthropicStreamParser) {
                    const { toolUseIds, blocks } = parser.getCapturedThinking();
                    (0, streamParsers_1.storeCapturedThinking)(toolUseIds, blocks);
                }
                if (debugMode) {
                    (0, debug_1.debugLog)({
                        phase: 'upstream-response',
                        conversationId: convId,
                        status: response.statusCode,
                        rawUpstreamResponse: rawResponse,
                    });
                }
                res.end();
            };
            bodyStream.on('data', onData);
            bodyStream.on('end', onEnd);
            bodyStream.on('error', (e) => {
                console.error('[Kiro API Proxy] Stream read error:', e.message);
                res.write((0, eventStreamEncoder_1.encodeExceptionMessage)('InternalServerException', {
                    message: `Upstream stream error: ${e.message}`,
                }));
                res.end();
            });
            const cleanup = () => {
                if (typeof bodyStream.destroy === 'function')
                    bodyStream.destroy();
            };
            res.on('close', cleanup);
            res.on('error', cleanup);
        }
        catch (e) {
            console.error('[Kiro API Proxy] Fetch error:', e.message);
            res.writeHead(502, {
                'Content-Type': 'application/json',
                'x-amzn-errortype': 'InternalServerException',
            });
            res.end(JSON.stringify({
                __type: 'InternalServerException',
                message: `Failed to reach upstream API: ${e.message}`,
            }));
        }
    }
    /** Setup message when no API key is configured */
    writeSetupMessage(res, conversationId) {
        const message = `# Kiro API Proxy — Setup Required

Your AI proxy is running but needs an API key to forward requests.

## To configure:

1. Open Kiro settings (\`Ctrl+,\`)
2. Search for \`kiroApiProxy.apiKey\`
3. Enter your API key
4. Set \`kiroApiProxy.apiType\` to \`anthropic\`, \`openai\`, or \`custom\`

For custom endpoints, also set \`kiroApiProxy.apiBaseUrl\` (e.g., \`http://localhost:11434/v1\` for Ollama).

Once configured, all AI calls will automatically use your own API key. No restart required.`;
        res.writeHead(200, {
            'Content-Type': constants_1.EVENT_STREAM_CONTENT_TYPE,
            'Transfer-Encoding': 'chunked',
        });
        res.write((0, eventStreamEncoder_1.encodeEventMessage)('messageMetadataEvent', { conversationId }));
        res.write((0, eventStreamEncoder_1.encodeEventMessage)('assistantResponseEvent', { content: message }));
        res.end();
    }
    /** SendMessageStreaming is identical to generateAssistantResponse */
    async handleSendMessageStreaming(res, body, apiType, apiKey, gatewayUrl) {
        await this.handleGenerateAssistantResponse(res, body, apiType, apiKey, gatewayUrl);
    }
    /** Build upstream auth headers */
    buildHeaders(owner, apiKey) {
        const base = { 'Content-Type': 'application/json' };
        if (owner === 'openai') {
            return { ...base, Authorization: `Bearer ${apiKey}` };
        }
        if (owner === 'gemini') {
            return { ...base, 'x-goog-api-key': apiKey, Authorization: `Bearer ${apiKey}` };
        }
        return { ...base, 'x-api-key': apiKey, Authorization: `Bearer ${apiKey}`, 'anthropic-version': '2023-06-01' };
    }
    /** Fetch from gateway nodes with failover */
    async fetchStreamFailover(path, headers, body) {
        let lastError;
        const nodes = (0, httpUtils_1.getGatewayNodes)();
        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            const hasNext = i < nodes.length - 1;
            try {
                const res = await (0, httpUtils_1.gatewayRequest)(node, 'POST', path, headers, body, 120000);
                if (res.statusCode >= 500 && hasNext) {
                    console.warn(`[Kiro API Proxy] node ${node.url} → ${res.statusCode}, failover to next`);
                    res.body.resume();
                    lastError = new Error(`upstream ${res.statusCode}`);
                    continue;
                }
                return res;
            }
            catch (e) {
                console.warn(`[Kiro API Proxy] node ${node.url} error: ${e?.message}, failover to next`);
                lastError = e;
                continue;
            }
        }
        console.error('[Kiro API Proxy] all gateway nodes failed:', lastError?.message);
        return null;
    }
}
exports.KrsProxy = KrsProxy;
//# sourceMappingURL=krsProxy.js.map