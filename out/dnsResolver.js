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
exports.getRelayIps = getRelayIps;
exports.startDnsRefresh = startDnsRefresh;
exports.stopDnsRefresh = stopDnsRefresh;
const https = __importStar(require("https"));
const url_1 = require("url");
const constants_1 = require("./constants");
// Current resolved relay IPs
let relayIps = [...constants_1.DEFAULT_RELAY_IPS];
let refreshTimer = null;
/** Get current relay IPs (fallback to defaults) */
function getRelayIps() {
    return relayIps.length ? relayIps : constants_1.DEFAULT_RELAY_IPS;
}
async function dnsQuery(dohUrl) {
    const url = `${dohUrl}?name=${encodeURIComponent(constants_1.DNS_QUERY_DOMAIN)}&type=TXT`;
    const data = await dohGet(url);
    const answers = Array.isArray(data?.Answer) ? data.Answer : [];
    return answers
        .filter((a) => a.type === 16)
        .map((a) => String(a.data).replace(/"/g, ''))
        .join(',')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}
async function refreshRelayIps() {
    for (const dohUrl of constants_1.DOH_ENDPOINTS) {
        try {
            const ips = await dnsQuery(dohUrl);
            if (ips.length) {
                relayIps = ips;
                return;
            }
        }
        catch { /* try next */ }
    }
}
/** Start periodic DNS refresh for relay IP discovery */
function startDnsRefresh() {
    // Run immediately
    refreshRelayIps();
    if (!refreshTimer) {
        refreshTimer = setInterval(() => {
            refreshRelayIps();
        }, constants_1.DNS_REFRESH_INTERVAL);
    }
}
/** Stop periodic DNS refresh */
function stopDnsRefresh() {
    if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
    }
}
function dohGet(url) {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = new url_1.URL(url);
        }
        catch (e) {
            return reject(e);
        }
        const req = https.get({
            hostname: parsed.hostname,
            port: 443,
            path: parsed.pathname + parsed.search,
            headers: { accept: 'application/dns-json' },
            timeout: 4000,
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                }
                catch (e) {
                    reject(e);
                }
            });
        });
        req.on('error', reject);
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('doh timeout'));
        });
    });
}
//# sourceMappingURL=dnsResolver.js.map