// ---- API defaults ----
export const DEFAULT_API_TYPE = 'anthropic';
export const KIRO_CPS_UPSTREAM = 'https://management.us-east-1.kiro.dev';
export const KIRO_KRS_UPSTREAM = 'https://runtime.us-east-1.kiro.dev';

// ---- Default base URLs per provider ----
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const OPENAI_BASE_URL = 'https://api.openai.com';
export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';

// ---- Server ports ----
export const DEFAULT_KRS_PORT = 19800;
export const DEFAULT_CPS_PORT = 19801;

// ---- Cache TTLs ----
export const MODEL_CACHE_TTL = 60_000; // 1 minute
export const PORT_TAKEOVER_INTERVAL = 3_000; // 3 seconds

// ---- Event stream ----
export const EVENT_STREAM_CONTENT_TYPE = 'application/vnd.amazon.eventstream';

// ---- Hop-by-hop headers (strip when proxying) ----
export const HOP_BY_HOP_HEADERS = [
  'connection', 'keep-alive', 'transfer-encoding',
  'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade',
];

// ---- Token defaults ----
export const DEFAULT_MAX_TOKENS = 16_384;
export const DEFAULT_THINKING_BUDGET = 8_192;

// ---- Global state keys ----
export const GS_MODEL_MAPPING = 'kiroApiProxy.modelMappingConfig';

// ---- Model mapping default ----
export const DEFAULT_UPSTREAM_MODEL = 'claude-sonnet-4-20250514';
