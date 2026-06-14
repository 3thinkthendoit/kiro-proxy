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
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const krsProxy_1 = require("./krsProxy");
const cpsProxy_1 = require("./cpsProxy");
const authWebview_1 = require("./authWebview");
const cdkAuth_1 = require("./cdkAuth");
const modelManager_1 = require("./modelManager");
const updateChecker_1 = require("./updateChecker");
const dnsResolver_1 = require("./dnsResolver");
const debug_1 = require("./debug");
const constants_1 = require("./constants");
// Module-level state
let krsProxy;
let cpsProxy;
let statusBarItem;
let configChangeListener;
/**
 * Override CodeWhisperer endpoints to point to our local proxy.
 * Saves the original values in globalThis for restore on deactivate.
 */
async function overrideEndpoints(configKey, port, globalKey) {
    const config = vscode.workspace.getConfiguration('codewhisperer.config');
    // Save original endpoints if not already saved
    if (!globalThis[globalKey]) {
        const original = config.get(configKey) ?? [];
        const hasLocal = original?.some((item) => /127\.0\.0\.1|localhost/.test(item?.endpoint ?? ''));
        globalThis[globalKey] = hasLocal ? [] : original;
    }
    // Check if already overridden
    const current = (config.get(configKey) ?? []);
    if (current.some((item) => item.endpoint?.includes(`127.0.0.1:${port}`) || item.endpoint?.includes(`localhost:${port}`))) {
        return;
    }
    const override = [
        { region: 'us-east-1', endpoint: `http://127.0.0.1:${port}` },
        { region: 'eu-central-1', endpoint: `http://127.0.0.1:${port}` },
    ];
    try {
        await config.update(configKey, override, vscode.ConfigurationTarget.Global);
        console.log(`[Kiro API Proxy] ${configKey} overridden → 127.0.0.1:${port}`);
    }
    catch (e) {
        console.error(`[Kiro API Proxy] Failed to override ${configKey}:`, e?.message);
        vscode.window.showErrorMessage(`Kiro API Proxy could not write codewhisperer.config.${configKey}. Add this to settings.json manually:\n"codewhisperer.config.${configKey}": ${JSON.stringify(override)}`);
    }
}
/**
 * Restore original CodeWhisperer endpoints on deactivate.
 */
async function restoreEndpoints(configKey, globalKey) {
    const config = vscode.workspace.getConfiguration('codewhisperer.config');
    let original = globalThis[globalKey] ?? [];
    // If original had localhost entries, clear them (they were from a previous proxy instance)
    if (Array.isArray(original) && original.some((item) => /127\.0\.0\.1|localhost/.test(item?.endpoint ?? ''))) {
        original = [];
    }
    const current = config.get(configKey);
    if (JSON.stringify(current) !== JSON.stringify(original)) {
        try {
            await config.update(configKey, original, vscode.ConfigurationTarget.Global);
            console.log(`[Kiro API Proxy] ${configKey} restored → Kiro official`);
        }
        catch (e) {
            console.error(`[Kiro API Proxy] Failed to restore ${configKey}:`, e?.message);
        }
    }
}
/** Update the status bar item based on proxy state */
function updateStatusBar(state, context, apiType, port) {
    if (!statusBarItem) {
        statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        context.subscriptions.push(statusBarItem);
    }
    switch (state) {
        case 'active':
            statusBarItem.text = '$(shield) Kiro Proxy';
            statusBarItem.tooltip = `AI → ${apiType} API (port ${port})`;
            statusBarItem.command = 'kiroApiProxy.showStatus';
            statusBarItem.backgroundColor = undefined;
            break;
        case 'no-key':
            statusBarItem.text = '$(key) 未授权';
            statusBarItem.tooltip = '授权插件未授权或授权过期，点击授权';
            statusBarItem.command = 'kiroApiProxy.focusAuthSidebar';
            statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            break;
        case 'disabled':
            statusBarItem.text = '$(circle-slash) Kiro Proxy Off';
            statusBarItem.tooltip = 'Kiro API Proxy is disabled. Click to enable.';
            statusBarItem.command = 'kiroApiProxy.toggle';
            statusBarItem.backgroundColor = undefined;
            break;
        case 'error':
            statusBarItem.text = '$(error) Kiro Proxy Error';
            statusBarItem.tooltip = 'Proxy failed to start. Click for details.';
            statusBarItem.command = 'kiroApiProxy.showStatus';
            statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
            break;
    }
    statusBarItem.show();
}
/** Wait for kiro-agent extension to activate, then trigger usage limit refresh */
async function primeKiroExtension() {
    const ext = vscode.extensions.getExtension('kiro.kiro-agent');
    try {
        await ext?.activate();
    }
    catch { /* kiro-agent might not be installed */ }
    // Retry usage limits refresh (up to 8 attempts, 2s apart)
    for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
            await vscode.commands.executeCommand('kiro.usageLimits.getUsageLimits');
            return;
        }
        catch { /* not ready yet */ }
    }
}
async function promptReload() {
    const choice = await vscode.window.showInformationMessage('Kiro 授权代理已切换。重新加载窗口以刷新模型列表。', '重新加载');
    if (choice === '重新加载') {
        await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
}
async function stopProxyServers() {
    if (krsProxy) {
        await krsProxy.stop();
        krsProxy = undefined;
    }
    if (cpsProxy) {
        await cpsProxy.stop();
        cpsProxy = undefined;
    }
}
/** Extension activation */
async function activate(context) {
    const config = (0, modelManager_1.getConfig)();
    const enabled = config.get('enabled', true);
    // Start DNS refresh for relay node discovery
    (0, dnsResolver_1.startDnsRefresh)();
    const krsPort = config.get('port', constants_1.DEFAULT_KRS_PORT);
    const cpsPort = config.get('cpsPort', constants_1.DEFAULT_CPS_PORT);
    // Start proxy servers
    try {
        cpsProxy = new cpsProxy_1.CpsProxy(cpsPort, context);
        krsProxy = new krsProxy_1.KrsProxy(krsPort, context);
        await Promise.all([cpsProxy.start(), krsProxy.start()]);
    }
    catch (e) {
        console.error('[Kiro API Proxy] Failed to start:', e.message);
        updateStatusBar('error', context);
        return;
    }
    // Override CodeWhisperer endpoints
    await overrideEndpoints('krsEndpoints', krsPort, '__kiroProxyOriginalEndpoints');
    await overrideEndpoints('cpsEndpoints', cpsPort, '__kiroProxyOriginalCpsEndpoints');
    const apiType = config.get('apiType', 'anthropic');
    if (enabled) {
        if ((0, cdkAuth_1.isAuthorized)(context)) {
            updateStatusBar('active', context, apiType, krsPort);
            console.log(`[Kiro API Proxy] Started on port ${krsPort}, provider: ${apiType}`);
        }
        else {
            updateStatusBar('no-key', context, undefined, krsPort);
            console.log('[Kiro API Proxy] Proxy running but not authorized (no CDK / apiKey)');
        }
    }
    else {
        updateStatusBar('disabled', context);
        console.log('[Kiro API Proxy] Proxy in passthrough mode (disabled) — routing to Kiro official');
    }
    // Register auth webview
    const authProvider = new authWebview_1.AuthWebviewProvider(context);
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(authWebview_1.AuthWebviewProvider.viewType, authProvider, {
        webviewOptions: { retainContextWhenHidden: true },
    }));
    // Prime kiro-agent
    primeKiroExtension();
    // Check for updates after 5 seconds
    setTimeout(() => {
        (0, updateChecker_1.checkForUpdate)(context, true).catch(() => { });
    }, 5000);
    // Watch configuration changes
    configChangeListener = vscode.workspace.onDidChangeConfiguration(async (e) => {
        if (e.affectsConfiguration('kiroApiProxy.enabled')) {
            promptReload();
        }
        if (e.affectsConfiguration('kiroApiProxy')) {
            const cfg = (0, modelManager_1.getConfig)();
            if (!cfg.get('enabled', true)) {
                updateStatusBar('disabled', context);
                return;
            }
            // Re-create proxies if they were destroyed
            if (!krsProxy) {
                const port = cfg.get('port', krsPort);
                const cPort = cfg.get('cpsPort', cpsPort);
                await overrideEndpoints('krsEndpoints', port, '__kiroProxyOriginalEndpoints');
                await overrideEndpoints('cpsEndpoints', cPort, '__kiroProxyOriginalCpsEndpoints');
                krsProxy = new krsProxy_1.KrsProxy(port, context);
                await krsProxy.start();
                cpsProxy = new cpsProxy_1.CpsProxy(cPort, context);
                await cpsProxy.start();
            }
            const at = cfg.get('apiType', 'anthropic');
            const p = cfg.get('port', krsPort);
            updateStatusBar((0, cdkAuth_1.isAuthorized)(context) ? 'active' : 'no-key', context, at, p);
        }
    });
    context.subscriptions.push(configChangeListener);
    // Register commands
    context.subscriptions.push(vscode.commands.registerCommand('kiroApiProxy.showStatus', () => {
        if ((0, modelManager_1.getConfig)().get('enabled', true)) {
            if ((0, cdkAuth_1.isAuthorized)(context)) {
                vscode.window
                    .showInformationMessage('Kiro 授权代理运行中，已授权。', '查看授权')
                    .then((choice) => {
                    if (choice === '查看授权')
                        vscode.commands.executeCommand('kiroApiProxy.focusAuthSidebar');
                });
            }
            else {
                vscode.window
                    .showWarningMessage('未授权或授权已过期，请激活 CDK。', '去授权')
                    .then((choice) => {
                    if (choice === '去授权')
                        vscode.commands.executeCommand('kiroApiProxy.focusAuthSidebar');
                });
            }
        }
        else {
            vscode.window.showInformationMessage('Kiro 授权代理已关闭（使用 Kiro 官方服务）。');
        }
    }), vscode.commands.registerCommand('kiroApiProxy.toggle', async () => {
        const cfg = (0, modelManager_1.getConfig)();
        const current = cfg.get('enabled', true);
        await cfg.update('enabled', !current, vscode.ConfigurationTarget.Global);
    }), vscode.commands.registerCommand('kiroApiProxy.openDebugLog', async () => {
        if (!(0, debug_1.isDebugEnabled)()) {
            const choice = await vscode.window.showWarningMessage('Debug logging is off. Enable it, reproduce the issue, then open the log.', 'Enable Debug Logging');
            if (choice === 'Enable Debug Logging') {
                await (0, modelManager_1.getConfig)().update('debug', true, vscode.ConfigurationTarget.Global);
            }
            return;
        }
        try {
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file((0, debug_1.getDebugLogPath)()));
            await vscode.window.showTextDocument(doc);
        }
        catch {
            vscode.window.showInformationMessage(`No debug log yet. It will appear at: ${(0, debug_1.getDebugLogPath)()}`);
        }
    }), vscode.commands.registerCommand('kiroApiProxy.clearDebugLog', () => {
        (0, debug_1.clearDebugLog)();
        vscode.window.showInformationMessage('Kiro API Proxy debug log cleared.');
    }), vscode.commands.registerCommand('kiroApiProxy.focusAuthSidebar', () => {
        vscode.commands.executeCommand('kiroApiProxy.authSidebar.focus');
    }), vscode.commands.registerCommand('kiroApiProxy.checkUpdate', () => (0, updateChecker_1.checkForUpdate)(context, false)), vscode.commands.registerCommand('kiroApiProxy.refreshStatusBar', () => {
        const cfg = (0, modelManager_1.getConfig)();
        if (!cfg.get('enabled', true)) {
            updateStatusBar('disabled', context);
            return;
        }
        updateStatusBar((0, cdkAuth_1.isAuthorized)(context) ? 'active' : 'no-key', context, cfg.get('apiType', 'anthropic'), cfg.get('port', constants_1.DEFAULT_KRS_PORT));
    }));
}
/** Extension deactivation */
async function deactivate() {
    // Dispose config listener
    if (configChangeListener) {
        configChangeListener.dispose();
        configChangeListener = undefined;
    }
    // Stop DNS refresh
    (0, dnsResolver_1.stopDnsRefresh)();
    // Stop proxy servers
    await stopProxyServers();
    // Restore original endpoints
    await restoreEndpoints('krsEndpoints', '__kiroProxyOriginalEndpoints');
    await restoreEndpoints('cpsEndpoints', '__kiroProxyOriginalCpsEndpoints');
    // Dispose status bar
    if (statusBarItem) {
        statusBarItem.dispose();
        statusBarItem = undefined;
    }
    console.log('[Kiro API Proxy] Extension deactivated');
}
//# sourceMappingURL=extension.js.map