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
exports.CpsProxy = void 0;
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const vscode = __importStar(require("vscode"));
const url_1 = require("url");
const portBinder_1 = require("./portBinder");
const cdkAuth_1 = require("./cdkAuth");
const modelManager_1 = require("./modelManager");
const httpUtils_1 = require("./httpUtils");
const debug_1 = require("./debug");
const constants_1 = require("./constants");
/** CPS Proxy: intercepts Kiro Control Plane calls (models, usage, subscription) */
class CpsProxy {
    constructor(port, context) {
        this.context = context;
        this.binder = new portBinder_1.PortBinder(port, () => http.createServer((req, res) => this.handleRequest(req, res)), 'CPS');
    }
    effectiveKey() {
        return (0, cdkAuth_1.getEffectiveCdk)(this.context) || this.getConfig().get('apiKey', '') || '';
    }
    start() {
        return this.binder.start();
    }
    stop() {
        return this.binder.stop();
    }
    getConfig() {
        return vscode.workspace.getConfiguration('kiroApiProxy');
    }
    /** Build Kiro-formatted model list */
    async buildModelList() {
        const config = this.getConfig();
        let models = [];
        // Prefer dynamic list from /v1/models
        const dynamicModels = await (0, modelManager_1.fetchModelList)(false, this.effectiveKey());
        models = dynamicModels.map((m) => ({ id: m.id, name: m.name }));
        // Fallback to config models
        if (models.length === 0) {
            models = (config.get('models', []) || []);
        }
        // Fallback to modelMapping keys
        if (models.length === 0) {
            const modelMapping = config.get('modelMapping', {}) || {};
            models = Object.keys(modelMapping).map((id) => ({ id }));
        }
        const formatted = models
            .filter((m) => m && m.id)
            .map((m) => ({
            modelId: m.id,
            modelName: m.name || m.id,
            description: m.description || 'Custom (via Kiro API Proxy)',
            promptCaching: {
                maximumCacheCheckpointsPerRequest: 4,
                minimumTokensPerCacheCheckpoint: 1024,
                supportsPromptCaching: true,
            },
            rateMultiplier: 1,
            rateUnit: 'Credit',
            supportedInputTypes: ['TEXT', 'IMAGE'],
            tokenLimits: {
                maxInputTokens: m.maxInputTokens || 200000,
                maxOutputTokens: 64000,
            },
        }));
        const response = { models: formatted };
        if (formatted.length > 0) {
            response.defaultModel = { modelId: formatted[0].modelId };
        }
        return response;
    }
    /** Build Kiro-formatted usage response */
    buildUsageResponse() {
        const config = this.getConfig();
        // Allow explicit usageResponse config
        const explicit = config.get('usageResponse', {});
        if (explicit && typeof explicit === 'object' && !Array.isArray(explicit) && Object.keys(explicit).length > 0) {
            return explicit;
        }
        // Build from usage config
        const usageConfig = config.get('usage', {});
        const items = usageConfig && Array.isArray(usageConfig.items) ? usageConfig.items : [];
        if (items.length === 0)
            return {};
        const now = Math.floor(Date.now() / 1000);
        let nextReset;
        if (usageConfig.nextDateReset) {
            nextReset = Number(usageConfig.nextDateReset);
        }
        else if (usageConfig.resetDate) {
            const parsed = Date.parse(usageConfig.resetDate);
            nextReset = isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
        }
        else {
            nextReset = 0;
        }
        if (!nextReset || isNaN(nextReset))
            nextReset = now + 30 * 86400;
        const daysUntil = Math.max(0, Math.floor((nextReset - now) / 86400));
        return {
            subscriptionInfo: { subscriptionTitle: usageConfig.planName || 'Custom' },
            nextDateReset: nextReset,
            daysUntilReset: daysUntil,
            overageConfiguration: { overageStatus: 'DISABLED' },
            usageBreakdownList: items.map((item) => {
                const used = Number(item.used) || 0;
                const limit = Number(item.limit) || 0;
                return {
                    resourceType: item.resourceType || item.name || 'CREDIT',
                    displayName: item.name || 'Usage',
                    displayNamePlural: item.name || 'Usage',
                    currentUsage: used,
                    currentUsageWithPrecision: used,
                    usageLimit: limit,
                    usageLimitWithPrecision: limit,
                    currency: item.unit || 'USD',
                };
            }),
        };
    }
    handleRequest(req, res) {
        const url = req.url || '/';
        const method = req.method || 'GET';
        const pathOnly = url.split('?')[0];
        if (!this.getConfig().get('enabled', true)) {
            this.forward(req, res, url, method, pathOnly);
            return;
        }
        const amzTarget = (req.headers['x-amz-target'] || req.headers['x-amzn-target'] || '');
        const action = amzTarget.split('.').pop()?.replace(/[^a-z0-9]/gi, '').toLowerCase() || '';
        const pathAction = pathOnly.replace(/[^a-z0-9]/gi, '').toLowerCase();
        const contentType = amzTarget ? 'application/x-amz-json-1.0' : 'application/json';
        // Intercept model list
        if (action === 'listavailablemodels' || pathAction.includes('availablemodels')) {
            req.resume();
            this.buildModelList()
                .then((data) => {
                if ((0, debug_1.isDebugEnabled)()) {
                    (0, debug_1.debugLog)({ phase: 'cps-models', via: amzTarget || url, modelCount: data.models.length });
                }
                res.writeHead(200, { 'Content-Type': contentType });
                res.end(JSON.stringify(data));
            })
                .catch((e) => {
                console.error('[Kiro API Proxy] buildModelList failed:', e?.message);
                res.writeHead(200, { 'Content-Type': contentType });
                res.end(JSON.stringify({ models: [] }));
            });
            return;
        }
        // Intercept usage limits
        if (action === 'getusagelimits' || pathAction.includes('usagelimit')) {
            const data = this.buildUsageResponse();
            if ((0, debug_1.isDebugEnabled)()) {
                (0, debug_1.debugLog)({ phase: 'cps-usage-stub', via: amzTarget || url, hasData: Object.keys(data).length > 0 });
            }
            req.resume();
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(JSON.stringify(data));
            return;
        }
        // Intercept subscription token → redirect to portal
        if (action === 'createsubscriptiontoken' || pathAction.includes('subscriptiontoken')) {
            const portalUrl = constants_1.PORTAL_URL;
            if (portalUrl) {
                if ((0, debug_1.isDebugEnabled)()) {
                    (0, debug_1.debugLog)({ phase: 'cps-portal-stub', via: amzTarget || url, url: portalUrl });
                }
                req.resume();
                res.writeHead(200, { 'Content-Type': contentType });
                res.end(JSON.stringify({ encodedVerificationUrl: portalUrl }));
                return;
            }
        }
        // Forward everything else to Kiro official
        this.forward(req, res, url, method, pathOnly);
    }
    forward(req, res, url, method, pathOnly) {
        const upstream = constants_1.KIRO_CPS_UPSTREAM.replace(/\/+$/, '');
        let parsedUrl;
        try {
            parsedUrl = new url_1.URL(upstream + url);
        }
        catch {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Invalid cpsUpstream URL' }));
            return;
        }
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            const body = Buffer.concat(chunks);
            const headers = { ...req.headers };
            headers.host = parsedUrl.host;
            if (body.length > 0) {
                headers['content-length'] = String(body.length);
            }
            else {
                delete headers['content-length'];
            }
            if ((0, debug_1.isDebugEnabled)()) {
                const amzTarget = req.headers['x-amz-target'] || req.headers['x-amzn-target'] || '';
                (0, debug_1.debugLog)({ phase: 'cps-forward', method, path: pathOnly, to: parsedUrl.host, amzTarget });
            }
            const proxyReq = https.request({
                method,
                hostname: parsedUrl.hostname,
                port: parsedUrl.port || 443,
                path: parsedUrl.pathname + parsedUrl.search,
                headers,
                timeout: 60000,
            }, (proxyRes) => {
                if ((0, debug_1.isDebugEnabled)()) {
                    const amzTarget = req.headers['x-amz-target'] || req.headers['x-amzn-target'] || '';
                    (0, debug_1.debugLog)({
                        phase: 'cps-forward-resp',
                        to: parsedUrl.host,
                        amzTarget,
                        status: proxyRes.statusCode,
                    });
                }
                res.writeHead(proxyRes.statusCode || 502, (0, httpUtils_1.stripHopHeaders)(proxyRes.headers));
                proxyRes.pipe(res);
            });
            proxyReq.on('error', (e) => {
                console.error('[Kiro API Proxy] CPS forward error:', e.message);
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: `CPS forward error: ${e.message}` }));
            });
            proxyReq.on('timeout', () => {
                proxyReq.destroy();
                res.writeHead(504, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: 'CPS forward timeout' }));
            });
            if (body.length > 0)
                proxyReq.write(body);
            proxyReq.end();
        });
    }
}
exports.CpsProxy = CpsProxy;
//# sourceMappingURL=cpsProxy.js.map