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
exports.getStoredCdkState = getStoredCdkState;
exports.storeCdkState = storeCdkState;
exports.getEffectiveCdk = getEffectiveCdk;
exports.isAuthorized = isAuthorized;
exports.activateCdk = activateCdk;
exports.deactivateCdk = deactivateCdk;
exports.refreshCdkUsage = refreshCdkUsage;
const vscode = __importStar(require("vscode"));
const httpUtils_1 = require("./httpUtils");
const debug_1 = require("./debug");
const constants_1 = require("./constants");
/** Get the machine ID for CDK binding */
function getMachineId() {
    return vscode.env.machineId || process.env.COMPUTERNAME || 'unknown';
}
/** Read the stored CDK state from globalState (machine-bound).
 *  Returns undefined if the CDK was activated on a different machine. */
function getStoredCdkState(context) {
    const state = context.globalState.get(constants_1.GS_CDK);
    if (!state)
        return undefined;
    const storedMachineId = context.globalState.get(constants_1.GS_CDK_MACHINE_ID);
    // If a machineId is stored and it differs from the current machine,
    // the CDK was activated elsewhere — invalidate.
    if (storedMachineId && storedMachineId !== getMachineId())
        return undefined;
    return state;
}
/** Store CDK state to globalState */
async function storeCdkState(context, state) {
    await context.globalState.update(constants_1.GS_CDK, state);
    await context.globalState.update(constants_1.GS_CDK_MACHINE_ID, getMachineId());
}
/** Get effective CDK (only if activated) */
function getEffectiveCdk(context) {
    const state = getStoredCdkState(context);
    return state?.activated ? state.cdk : undefined;
}
/** Check if extension is authorized (CDK or direct apiKey) */
function isAuthorized(context) {
    return !!(getEffectiveCdk(context) ||
        vscode.workspace.getConfiguration('kiroApiProxy').get('apiKey', ''));
}
/**
 * Generic CDK API call with gateway node failover.
 */
async function cdkApiCall(action, payload) {
    let lastError;
    const nodes = (0, httpUtils_1.getGatewayNodes)();
    const body = JSON.stringify(payload);
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const hasNext = i < nodes.length - 1;
        try {
            const res = await (0, httpUtils_1.gatewayRequest)(node, 'POST', `/cdk/${action}`, { 'Content-Type': 'application/json', Accept: 'application/json' }, body, 15000);
            if (res.statusCode >= 500 && hasNext) {
                res.body.resume();
                lastError = new Error(`cdk ${action} → ${res.statusCode}`);
                continue;
            }
            const responseBody = await (0, httpUtils_1.readBody)(res.body);
            let parsed = {};
            try {
                parsed = JSON.parse(responseBody);
            }
            catch { /* ignore */ }
            if ((0, debug_1.isDebugEnabled)()) {
                (0, debug_1.debugLog)({
                    phase: 'cdk-call',
                    path: action,
                    node: node.url,
                    status: res.statusCode,
                    code: parsed?.code,
                    reason: parsed?.reason,
                });
            }
            if (res.statusCode === 200 && parsed && parsed.code === 0) {
                return { ok: true, data: parsed.data };
            }
            return { ok: false, httpStatus: res.statusCode, message: parsed?.message, reason: parsed?.reason };
        }
        catch (e) {
            lastError = e;
            if (!hasNext)
                break;
        }
    }
    if ((0, debug_1.isDebugEnabled)()) {
        (0, debug_1.debugLog)({ phase: 'cdk-call-fail', path: action, error: lastError?.message });
    }
    return {
        ok: false,
        message: '网络错误：所有节点不可用，请稍后重试',
        reason: 'NETWORK_ERROR',
    };
}
/** Activate a CDK */
async function activateCdk(cdk) {
    return cdkApiCall('activate', { cdk, machineId: getMachineId() });
}
/** Deactivate a CDK */
async function deactivateCdk(cdk) {
    return cdkApiCall('deactivate', { cdk, machineId: getMachineId() });
}
/** Refresh CDK usage */
async function refreshCdkUsage(cdk) {
    return cdkApiCall('usage', { cdk, machineId: getMachineId() });
}
//# sourceMappingURL=cdkAuth.js.map