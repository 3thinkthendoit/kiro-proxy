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
exports.getConfig = getConfig;
exports.buildAuthHeaders = buildAuthHeaders;
exports.classifyOwnedBy = classifyOwnedBy;
exports.fetchModelList = fetchModelList;
exports.getKnownModelIds = getKnownModelIds;
exports.getModelOwnedBy = getModelOwnedBy;
exports.resolveModelId = resolveModelId;
exports.getThinkingConfig = getThinkingConfig;
const vscode = __importStar(require("vscode"));
const httpUtils_1 = require("./httpUtils");
const debug_1 = require("./debug");
const constants_1 = require("./constants");
// Global model cache
let modelCache = [];
let lastFetchTime = 0;
let fetchInProgress = null;
/** Get kiroApiProxy configuration */
function getConfig() {
    return vscode.workspace.getConfiguration('kiroApiProxy');
}
/** Build auth headers for different API types */
function buildAuthHeaders(apiType, apiKey) {
    if (apiType === 'anthropic') {
        return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
    }
    return { Authorization: `Bearer ${apiKey}` };
}
async function fetchModelsFromNode(node, path, headers) {
    const res = await (0, httpUtils_1.gatewayRequest)(node, 'GET', path, { ...headers, accept: 'application/json' }, undefined, 15000);
    const body = await (0, httpUtils_1.readBody)(res.body);
    if (!(res.statusCode >= 200 && res.statusCode < 300)) {
        throw new Error(`models ${res.statusCode}: ${body.slice(0, 200)}`);
    }
    return JSON.parse(body);
}
/** Determine API owner from owned_by field */
function classifyOwnedBy(ownedBy) {
    const lower = String(ownedBy || '').toLowerCase();
    if (lower.includes('anthropic') || lower.includes('claude'))
        return 'anthropic';
    if (lower.includes('openai') || lower.includes('gpt'))
        return 'openai';
    if (lower.includes('gemini') || lower.includes('google'))
        return 'gemini';
    return 'anthropic'; // default
}
/** Fetch models from upstream gateway with failover */
async function fetchModelList(force = false, apiKeyOverride) {
    const now = Date.now();
    // Return cached if valid
    if (!force && modelCache.length > 0 && now - lastFetchTime < constants_1.MODEL_CACHE_TTL) {
        return modelCache;
    }
    // Deduplicate concurrent fetches
    if (fetchInProgress)
        return fetchInProgress;
    const config = getConfig();
    const apiKey = apiKeyOverride || config.get('apiKey', '') || '';
    const apiType = constants_1.DEFAULT_API_TYPE;
    if (!apiKey)
        return modelCache;
    fetchInProgress = (async () => {
        try {
            let data;
            let err;
            for (const node of (0, httpUtils_1.getGatewayNodes)()) {
                try {
                    data = await fetchModelsFromNode(node, '/v1/models', buildAuthHeaders(apiType, apiKey));
                    err = null;
                    break;
                }
                catch (e) {
                    err = e;
                }
            }
            if (err || !data)
                throw err || new Error('no model data');
            // Parse different response formats (OpenAI-style data[], Anthropic-style models[], or raw array)
            const rawModels = Array.isArray(data?.data) ? data.data
                : Array.isArray(data?.models) ? data.models
                    : Array.isArray(data) ? data
                        : [];
            const models = rawModels
                .filter((m) => m && (m.id || m.modelId))
                .map((m) => ({
                id: String(m.id || m.modelId),
                name: String(m.display_name || m.name || m.modelName || m.id || m.modelId),
                ownedBy: classifyOwnedBy(m.owned_by || m.ownedBy || m.owner),
            }));
            if (models.length > 0) {
                modelCache = models;
                lastFetchTime = Date.now();
            }
            if ((0, debug_1.isDebugEnabled)()) {
                (0, debug_1.debugLog)({ phase: 'models-fetch', count: models.length });
            }
        }
        catch (e) {
            if ((0, debug_1.isDebugEnabled)()) {
                (0, debug_1.debugLog)({ phase: 'models-fetch-error', error: e?.message });
            }
            console.error('[Kiro API Proxy] /v1/models fetch failed:', e?.message);
        }
        finally {
            fetchInProgress = null;
        }
        return modelCache;
    })();
    return fetchInProgress;
}
/** Get set of known model IDs */
function getKnownModelIds() {
    return new Set(modelCache.map((m) => m.id));
}
/** Get ownedBy for a model ID */
function getModelOwnedBy(modelId) {
    return modelCache.find((m) => m.id === modelId)?.ownedBy;
}
/**
 * Resolve model ID: check modelMapping → models list → known model IDs → defaultModel
 */
function resolveModelId(kiroModelId) {
    const config = getConfig();
    const modelMapping = config.get('modelMapping', {}) || {};
    if (modelMapping[kiroModelId])
        return modelMapping[kiroModelId];
    const models = config.get('models', []) || [];
    const found = models.find((m) => m && m.id === kiroModelId);
    if (found)
        return found.mapTo || found.id;
    if (getKnownModelIds().has(kiroModelId))
        return kiroModelId;
    return config.get('defaultModel', '') || kiroModelId;
}
/** Get thinking config */
function getThinkingConfig() {
    const config = getConfig();
    const thinking = config.get('thinking', 'auto');
    if (thinking === 'disabled')
        return { type: 'disabled' };
    if (thinking === 'enabled') {
        return { type: 'enabled', budget_tokens: config.get('thinkingBudget', constants_1.DEFAULT_THINKING_BUDGET) };
    }
    return {}; // auto → not passed
}
//# sourceMappingURL=modelManager.js.map