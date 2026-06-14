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
exports.getDebugLogPath = getDebugLogPath;
exports.isDebugEnabled = isDebugEnabled;
exports.redactHeaders = redactHeaders;
exports.debugLog = debugLog;
exports.clearDebugLog = clearDebugLog;
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const DEBUG_FILE_PATH = path.join(os.tmpdir(), 'kiro-api-proxy-debug.jsonl');
/** Get debug log file path */
function getDebugLogPath() {
    return DEBUG_FILE_PATH;
}
/** Check if debug logging is enabled */
function isDebugEnabled() {
    return vscode.workspace.getConfiguration('kiroApiProxy').get('debug', false);
}
/** Redact sensitive headers for logging */
function redactHeaders(headers) {
    const result = {};
    for (const [key, val] of Object.entries(headers)) {
        const lower = key.toLowerCase();
        if ((lower === 'x-api-key' || lower === 'authorization') && val) {
            const str = String(val);
            const suffix = str.length > 12 ? str.slice(-4) : '';
            result[key] = `***redacted(${str.length} chars, …${suffix})`;
        }
        else {
            result[key] = val;
        }
    }
    return result;
}
/** Write a debug log entry */
function debugLog(entry) {
    if (isDebugEnabled()) {
        try {
            const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
            fs.appendFileSync(DEBUG_FILE_PATH, line, 'utf8');
        }
        catch { /* silent */ }
    }
}
/** Clear the debug log file */
function clearDebugLog() {
    try {
        fs.writeFileSync(DEBUG_FILE_PATH, '', 'utf8');
    }
    catch { /* silent */ }
}
//# sourceMappingURL=debug.js.map