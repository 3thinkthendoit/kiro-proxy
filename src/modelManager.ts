import * as vscode from 'vscode';
import { ModelInfo, ModelMappingEntry } from './types';
import { fetchModelList, getApiConfig } from './apiProvider';
import { DEFAULT_MAX_TOKENS, DEFAULT_THINKING_BUDGET, MODEL_CACHE_TTL } from './constants';

// Global model cache
let modelCache: ModelInfo[] = [];
let lastFetchTime = 0;
let fetchInProgress: Promise<ModelInfo[]> | null = null;

/** Clear the model cache (call after saving new mappings) */
export function clearModelCache(): void {
  modelCache = [];
  lastFetchTime = 0;
}

/** Get kiroApiProxy configuration */
export function getConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('kiroApiProxy');
}

/** Fetch and cache models from user's API */
export async function loadModelList(force = false): Promise<ModelInfo[]> {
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
    } catch (e: any) {
      console.error('[Kiro API Proxy] loadModelList failed:', e?.message);
    } finally { fetchInProgress = null; }
    return modelCache;
  })();

  return fetchInProgress;
}

/** Get known model IDs */
export function getKnownModelIds(): Set<string> {
  return new Set(modelCache.map((m) => m.id));
}

/** Get model's ownedBy */
export function getModelOwnedBy(modelId: string): string | undefined {
  return modelCache.find((m) => m.id === modelId)?.ownedBy;
}

/**
 * Pass through model ID directly — no mapping needed.
 * The CPS model list is auto-fetched from upstream API.
 */
export function resolveModelId(kiroModelId: string): string {
  const config = getConfig();
  const mapping: Record<string, string> = config.get('modelMapping', {}) || {};
  // If user has explicit mapping, use it; otherwise pass through
  return mapping[kiroModelId] || kiroModelId;
}

/** Get thinking config */
export function getThinkingConfig(): { type: string; budget_tokens?: number } {
  const config = getConfig();
  const thinking = config.get('thinking', 'auto') as string;
  if (thinking === 'disabled') return { type: 'disabled' };
  if (thinking === 'enabled') {
    return { type: 'enabled', budget_tokens: config.get('thinkingBudget', DEFAULT_THINKING_BUDGET) as number };
  }
  return {};
}

/** Load model mapping from stored settings */
export function loadModelMapping(): ModelMappingEntry[] {
  const config = getConfig();
  return (config.get('modelMappings', []) || []) as ModelMappingEntry[];
}

/** Save model mapping to settings */
export async function saveModelMapping(entries: ModelMappingEntry[]): Promise<void> {
  const config = getConfig();
  await config.update('modelMappings', entries, vscode.ConfigurationTarget.Global);
}

/** Get effective API key (from config only, no CDK) */
export function getEffectiveApiKey(): string {
  return getApiConfig().apiKey;
}

/** Check if extension is authorized (has API key configured) */
export function isAuthorized(): boolean {
  return !!getEffectiveApiKey();
}
