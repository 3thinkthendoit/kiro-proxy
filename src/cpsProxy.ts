import * as http from 'http';
import * as https from 'https';
import * as vscode from 'vscode';
import { URL } from 'url';
import { PortBinder } from './portBinder';
import { stripHopHeaders } from './apiProvider';
import { getConfig, loadModelList } from './modelManager';
import { debugLog, isDebugEnabled } from './debug';
import { KIRO_CPS_UPSTREAM } from './constants';

/** CPS Proxy: intercepts Kiro Control Plane calls (models, usage, subscription) */
export class CpsProxy {
  private binder: PortBinder;
  private context: vscode.ExtensionContext;

  constructor(port: number, context: vscode.ExtensionContext) {
    this.context = context;
    this.binder = new PortBinder(
      port,
      () => http.createServer((req, res) => this.handleRequest(req, res)),
      'CPS',
    );
  }

  start(): Promise<void> {
    return this.binder.start();
  }

  stop(): Promise<void> {
    return this.binder.stop();
  }

  /** Build Kiro-formatted model list — API-fetched + custom models, deduped (API wins) */
  private async buildModelList(): Promise<any> {
    const config = getConfig();
    const seen = new Set<string>();
    const models: { id: string; name: string; description?: string; maxInputTokens?: number }[] = [];

    // 1. Auto-fetch API models (priority)
    try {
      const dynamicModels = await loadModelList(false);
      for (const m of dynamicModels) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          models.push({ id: m.id, name: m.name, description: `API (${m.ownedBy})` });
        }
      }
    } catch { /* optional */ }

    // 2. Custom models from config (add only if not already from API)
    const customModels = (config.get('models', []) || []) as any[];
    for (const m of customModels) {
      if (m && m.id && !seen.has(m.id)) {
        seen.add(m.id);
        models.push({ id: m.id, name: m.name || m.id, description: 'Custom' });
      }
    }

    // 3. ModelMapping keys as last fallback
    if (models.length === 0) {
      const mapping = (config.get('modelMapping', {}) || {}) as Record<string, string>;
      for (const id of Object.keys(mapping)) {
        if (!seen.has(id)) {
          seen.add(id);
          models.push({ id, name: id });
        }
      }
    }

    console.log(`[Kiro API Proxy] buildModelList: ${models.length} models (API: ${seen.size})`);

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
        tokenLimits: { maxInputTokens: (m as any).maxInputTokens || 200_000, maxOutputTokens: 64_000 },
      }));

    const response: any = { models: formatted };
    if (formatted.length > 0) response.defaultModel = { modelId: formatted[0].modelId };
    return response;
  }

  /** Build Kiro-formatted usage response */
  private buildUsageResponse(): any {
    const config = getConfig();
    const explicit = config.get('usageResponse', {});
    if (explicit && typeof explicit === 'object' && !Array.isArray(explicit) && Object.keys(explicit).length > 0) {
      return explicit;
    }

    const usageConfig = config.get('usage', {}) as any;
    const items = usageConfig && Array.isArray(usageConfig.items) ? usageConfig.items : [];
    if (items.length === 0) return {};

    const now = Math.floor(Date.now() / 1000);
    let nextReset: number;
    if (usageConfig.nextDateReset) nextReset = Number(usageConfig.nextDateReset);
    else if (usageConfig.resetDate) {
      const parsed = Date.parse(usageConfig.resetDate);
      nextReset = isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
    } else nextReset = 0;
    if (!nextReset || isNaN(nextReset)) nextReset = now + 30 * 86400;

    return {
      subscriptionInfo: { subscriptionTitle: usageConfig.planName || 'Custom' },
      nextDateReset: nextReset,
      daysUntilReset: Math.max(0, Math.floor((nextReset - now) / 86400)),
      overageConfiguration: { overageStatus: 'DISABLED' },
      usageBreakdownList: items.map((item: any) => ({
        resourceType: item.resourceType || item.name || 'CREDIT',
        displayName: item.name || 'Usage',
        displayNamePlural: item.name || 'Usage',
        currentUsage: Number(item.used) || 0,
        currentUsageWithPrecision: Number(item.used) || 0,
        usageLimit: Number(item.limit) || 0,
        usageLimitWithPrecision: Number(item.limit) || 0,
        currency: item.unit || 'USD',
      })),
    };
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = req.url || '/';
    const method = req.method || 'GET';
    const pathOnly = url.split('?')[0];

    if (!getConfig().get('enabled', true)) {
      this.forward(req, res, url, method);
      return;
    }

    const amzTarget = (req.headers['x-amz-target'] || req.headers['x-amzn-target'] || '') as string;
    const action = amzTarget.split('.').pop()?.replace(/[^a-z0-9]/gi, '').toLowerCase() || '';
    const pathAction = pathOnly.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const contentType = amzTarget ? 'application/x-amz-json-1.0' : 'application/json';

    // Intercept model list
    if (action === 'listavailablemodels' || pathAction.includes('availablemodels')) {
      req.resume();
      this.buildModelList()
        .then((data) => {
          if (isDebugEnabled()) debugLog({ phase: 'cps-models', modelCount: data.models.length });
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
      if (isDebugEnabled()) debugLog({ phase: 'cps-usage' });
      req.resume();
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(JSON.stringify(data));
      return;
    }

    // Forward everything else to Kiro official
    this.forward(req, res, url, method);
  }

  private forward(req: http.IncomingMessage, res: http.ServerResponse, url: string, method: string): void {
    const upstream = KIRO_CPS_UPSTREAM.replace(/\/+$/, '');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(upstream + url);
    } catch {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid upstream URL' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const headers = { ...req.headers } as http.OutgoingHttpHeaders;
      headers.host = parsedUrl.host;
      if (body.length > 0) headers['content-length'] = String(body.length);
      else delete headers['content-length'];

      if (isDebugEnabled()) debugLog({ phase: 'cps-forward', method, path: url, to: parsedUrl.host });

      const proxyReq = https.request(
        {
          method,
          hostname: parsedUrl.hostname,
          port: parsedUrl.port || 443,
          path: parsedUrl.pathname + parsedUrl.search,
          headers,
          timeout: 60_000,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, stripHopHeaders(proxyRes.headers));
          proxyRes.pipe(res);
        },
      );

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

      if (body.length > 0) proxyReq.write(body);
      proxyReq.end();
    });
  }
}
