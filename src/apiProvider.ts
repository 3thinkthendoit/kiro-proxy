import * as http from 'http';
import * as https from 'https';
import * as vscode from 'vscode';
import { ProxyResponse, ModelInfo, ApiProviderConfig } from './types';
import {
  ANTHROPIC_BASE_URL,
  OPENAI_BASE_URL,
  GEMINI_BASE_URL,
} from './constants';

// Keep-alive agents
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

/** Read the user's API configuration from settings */
export function getApiConfig(): ApiProviderConfig {
  const config = vscode.workspace.getConfiguration('kiroApiProxy');
  return {
    apiType: config.get('apiType', 'anthropic') as ApiProviderConfig['apiType'],
    apiKey: config.get('apiKey', '') || '',
    apiBaseUrl: config.get('apiBaseUrl', '') || undefined,
  };
}

/** Check if user has configured an API key */
export function isApiConfigured(): boolean {
  return !!getApiConfig().apiKey;
}

/** Normalize owner: 'custom' → 'openai' (OpenAI-compatible protocol) */
export function normalizeOwner(owner: string): string {
  return owner === 'custom' ? 'openai' : owner;
}

/** Build auth headers per provider */
export function buildAuthHeaders(owner: string, apiKey: string): Record<string, string> {
  const base = { 'Content-Type': 'application/json' };
  const normalized = normalizeOwner(owner);
  if (normalized === 'openai') {
    return { ...base, Authorization: `Bearer ${apiKey}` };
  }
  if (normalized === 'gemini') {
    return { ...base, 'x-goog-api-key': apiKey, Authorization: `Bearer ${apiKey}` };
  }
  return {
    ...base,
    'x-api-key': apiKey,
    Authorization: `Bearer ${apiKey}`,
    'anthropic-version': '2023-06-01',
  };
}

/** Read entire stream body as string */
export function readBody(stream: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

/** Safely try to parse JSON */
export function tryParseJson(val: string): unknown {
  try { return JSON.parse(val); } catch { return val; }
}

/** Get the base URL for a given provider */
export function getProviderBaseUrl(owner: string): string {
  const config = getApiConfig();
  if (config.apiBaseUrl) return config.apiBaseUrl.replace(/\/+$/, '');
  const normalized = normalizeOwner(owner);
  if (normalized === 'openai') return OPENAI_BASE_URL;
  if (normalized === 'gemini') return GEMINI_BASE_URL;
  return ANTHROPIC_BASE_URL;
}

/**
 * Make an HTTP request to an upstream API.
 */
export function apiRequest(
  owner: string,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
  timeout: number = 120_000,
): Promise<ProxyResponse> {
  const baseUrl = getProviderBaseUrl(owner);
  // Avoid double /v1 prefix when base URL already ends with /v1
  let effectivePath = path;
  if (baseUrl.endsWith('/v1') && effectivePath.startsWith('/v1/')) {
    effectivePath = effectivePath.slice(3); // trim leading /v1
  }
  const fullUrl = baseUrl + (effectivePath.startsWith('/') ? effectivePath : '/' + effectivePath);
  const url = new URL(fullUrl);
  const mod = url.protocol === 'http:' ? http : https;

  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'http:' ? 80 : 443),
        path: url.pathname + url.search,
        method,
        headers,
        timeout,
        servername: url.hostname,
        agent: url.protocol === 'https:' ? httpsAgent : undefined,
      },
      (res) => {
        resolve({ statusCode: res.statusCode || 0, headers: res.headers, body: res });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Fetch available models from the user's API endpoint.
 * Returns empty array for Anthropic (which has no /v1/models).
 * Throws on network errors so callers can distinguish.
 */
export async function fetchModelList(owner: string): Promise<ModelInfo[]> {
  const config = getApiConfig();
  if (!config.apiKey) return [];

  // Anthropic has no /v1/models — return empty to indicate "not supported"
  if (owner === 'anthropic') return [];

  const headers = buildAuthHeaders(owner, config.apiKey);

  const res = await apiRequest(owner, 'GET', '/v1/models', {
    ...headers,
    accept: 'application/json',
  }, undefined, 15_000);

  const body = await readBody(res.body);
  if (!(res.statusCode >= 200 && res.statusCode < 300)) {
    throw new Error(`API returned ${res.statusCode}: ${body.slice(0, 200)}`);
  }

  const data = JSON.parse(body);
  const rawModels: any[] =
    Array.isArray(data?.data) ? data.data
    : Array.isArray(data?.models) ? data.models
    : Array.isArray(data) ? data
    : [];

  return rawModels
    .filter((m: any) => m && (m.id || m.modelId))
    .map((m: any) => ({
      id: String(m.id || m.modelId),
      name: String(m.display_name || m.name || m.modelName || m.id || m.modelId),
      ownedBy: classifyOwnedBy(m.owned_by || m.ownedBy || m.owner),
    }));
}

/** Determine API owner from model metadata */
export function classifyOwnedBy(ownedBy: string): string {
  const lower = String(ownedBy || '').toLowerCase();
  if (lower.includes('anthropic') || lower.includes('claude')) return 'anthropic';
  if (lower.includes('openai') || lower.includes('gpt')) return 'openai';
  if (lower.includes('gemini') || lower.includes('google')) return 'gemini';
  return 'anthropic';
}

/** Strip hop-by-hop headers */
export function stripHopHeaders(headers: http.IncomingHttpHeaders): http.IncomingHttpHeaders {
  const result = { ...headers };
  const hopByHop = [
    'connection', 'keep-alive', 'transfer-encoding',
    'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade',
  ];
  for (const key of hopByHop) delete (result as any)[key];
  return result;
}
