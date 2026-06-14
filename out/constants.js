"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_THINKING_BUDGET = exports.DEFAULT_MAX_TOKENS = exports.WARNING_THROTTLE = exports.PORT_TAKEOVER_INTERVAL = exports.HOP_BY_HOP_HEADERS = exports.EVENT_STREAM_CONTENT_TYPE = exports.UPDATE_PATH = exports.GS_CDK_MACHINE_ID = exports.GS_CDK = exports.DEFAULT_CPS_PORT = exports.DEFAULT_KRS_PORT = exports.MODEL_CACHE_TTL = exports.DNS_REFRESH_INTERVAL = exports.DEFAULT_RELAY_IPS = exports.DOH_ENDPOINTS = exports.DNS_QUERY_DOMAIN = exports.KIRO_KRS_UPSTREAM = exports.KIRO_CPS_UPSTREAM = exports.PORTAL_URL = exports.DEFAULT_API_TYPE = exports.DEFAULT_GATEWAY_URL = exports.RELAY_NODES = exports.BRAND = void 0;
// Brand identity
exports.BRAND = {
    id: 'default',
    displayName: 'Kiro 授权',
    purchaseUrl: 'https://www.geek2api.com',
    supportUrl: 'https://www.geek2api.com',
};
// Gateway relay nodes
exports.RELAY_NODES = [
    { url: 'https://cn.geek2api.com:8443', relay: true, label: '国内一', frontSni: 'www.bing.com' },
    { url: 'https://hk.geek2api.com', label: '香港一', relay: false },
    { url: 'https://www.geek2api.com', label: '通用', relay: false },
];
exports.DEFAULT_GATEWAY_URL = exports.RELAY_NODES[0].url;
exports.DEFAULT_API_TYPE = 'anthropic';
exports.PORTAL_URL = exports.BRAND.purchaseUrl;
// Kiro official upstream endpoints
exports.KIRO_CPS_UPSTREAM = 'https://management.us-east-1.kiro.dev';
exports.KIRO_KRS_UPSTREAM = 'https://runtime.us-east-1.kiro.dev';
// DNS resolver for relay nodes
exports.DNS_QUERY_DOMAIN = '_relays.geek2api.com';
exports.DOH_ENDPOINTS = [
    'https://dns.alidns.com/resolve',
    'https://doh.pub/dns-query',
];
exports.DEFAULT_RELAY_IPS = ['110.42.57.107'];
exports.DNS_REFRESH_INTERVAL = 300000; // 5 minutes
// Model cache TTL
exports.MODEL_CACHE_TTL = 60000; // 1 minute
// Server port defaults
exports.DEFAULT_KRS_PORT = 19800;
exports.DEFAULT_CPS_PORT = 19801;
// Global state keys
exports.GS_CDK = 'kiroApiProxy.cdk';
exports.GS_CDK_MACHINE_ID = 'kiroApiProxy.cdkMachineId';
// Update check endpoint
exports.UPDATE_PATH = '/extension/latest';
// Event stream content type
exports.EVENT_STREAM_CONTENT_TYPE = 'application/vnd.amazon.eventstream';
// Hop-by-hop headers to strip
exports.HOP_BY_HOP_HEADERS = [
    'connection',
    'keep-alive',
    'transfer-encoding',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'upgrade',
];
// Port takeover polling interval
exports.PORT_TAKEOVER_INTERVAL = 3000;
// Ratelimit for expiry warnings (30s)
exports.WARNING_THROTTLE = 30000;
// Default max tokens
exports.DEFAULT_MAX_TOKENS = 16384;
// Default thinking budget
exports.DEFAULT_THINKING_BUDGET = 8192;
//# sourceMappingURL=constants.js.map