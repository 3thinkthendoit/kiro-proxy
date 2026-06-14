import * as vscode from 'vscode';
import { KrsProxy } from './krsProxy';
import { CpsProxy } from './cpsProxy';
import { ModelConfigWebviewProvider } from './modelConfigWebview';
import { getConfig } from './modelManager';
import { isDebugEnabled, getDebugLogPath, clearDebugLog } from './debug';
import { DEFAULT_KRS_PORT, DEFAULT_CPS_PORT } from './constants';
import { StatusBarState } from './types';

// Module-level state
let krsProxy: KrsProxy | undefined;
let cpsProxy: CpsProxy | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;
let configChangeListener: vscode.Disposable | undefined;

/** Override CodeWhisperer endpoints → localhost proxy */
async function overrideEndpoints(configKey: string, port: number, globalKey: string): Promise<void> {
  const config = vscode.workspace.getConfiguration('codewhisperer.config');

  if (!(globalThis as any)[globalKey]) {
    const original = config.get(configKey) ?? [];
    const hasLocal = (original as any[])?.some(
      (item: any) => /127\.0\.0\.1|localhost/.test(item?.endpoint ?? ''),
    );
    (globalThis as any)[globalKey] = hasLocal ? [] : original;
  }

  const current = (config.get(configKey) ?? []) as any[];
  if (current.some((item: any) =>
    item.endpoint?.includes(`127.0.0.1:${port}`) || item.endpoint?.includes(`localhost:${port}`)
  )) {
    return;
  }

  const override = [
    { region: 'us-east-1', endpoint: `http://127.0.0.1:${port}` },
    { region: 'eu-central-1', endpoint: `http://127.0.0.1:${port}` },
  ];

  try {
    await config.update(configKey, override, vscode.ConfigurationTarget.Global);
    console.log(`[Kiro API Proxy] ${configKey} overridden → 127.0.0.1:${port}`);
  } catch (e: any) {
    console.error(`[Kiro API Proxy] Failed to override ${configKey}:`, e?.message);
    vscode.window.showErrorMessage(
      `Kiro API Proxy could not write codewhisperer.config.${configKey}. Add this manually:\n"${configKey}": ${JSON.stringify(override)}`,
    );
  }
}

/** Restore original CodeWhisperer endpoints */
async function restoreEndpoints(configKey: string, globalKey: string): Promise<void> {
  const config = vscode.workspace.getConfiguration('codewhisperer.config');
  let original = (globalThis as any)[globalKey] ?? [];
  if (Array.isArray(original) && original.some((item: any) => /127\.0\.0\.1|localhost/.test(item?.endpoint ?? ''))) {
    original = [];
  }

  const current = config.get(configKey);
  if (JSON.stringify(current) !== JSON.stringify(original)) {
    try {
      await config.update(configKey, original, vscode.ConfigurationTarget.Global);
      console.log(`[Kiro API Proxy] ${configKey} restored → Kiro official`);
    } catch (e: any) {
      console.error(`[Kiro API Proxy] Failed to restore ${configKey}:`, e?.message);
    }
  }
}

/** Update status bar */
function updateStatusBar(state: StatusBarState, context: vscode.ExtensionContext, apiType?: string, port?: number): void {
  if (!statusBarItem) {
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    context.subscriptions.push(statusBarItem);
  }

  switch (state) {
    case 'active':
      statusBarItem.text = '$(shield) Kiro Proxy';
      statusBarItem.tooltip = `AI → ${apiType} API (port ${port})`;
      statusBarItem.command = 'kiroApiProxy.focusConfigSidebar';
      statusBarItem.backgroundColor = undefined;
      break;
    case 'disabled':
      statusBarItem.text = '$(circle-slash) Kiro Proxy Off';
      statusBarItem.tooltip = 'Disabled — routing to Kiro official';
      statusBarItem.command = 'kiroApiProxy.toggle';
      statusBarItem.backgroundColor = undefined;
      break;
    case 'error':
      statusBarItem.text = '$(error) Kiro Proxy Error';
      statusBarItem.tooltip = 'Proxy failed — check config';
      statusBarItem.command = 'kiroApiProxy.focusConfigSidebar';
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      break;
  }
  statusBarItem.show();
}

async function stopProxyServers(): Promise<void> {
  if (krsProxy) { await krsProxy.stop(); krsProxy = undefined; }
  if (cpsProxy) { await cpsProxy.stop(); cpsProxy = undefined; }
}

async function promptReload(): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    'Kiro 代理已切换。重新加载窗口以刷新模型列表。',
    '重新加载',
  );
  if (choice === '重新加载') {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

/** Prime kiro-agent for usage limits */
async function primeKiroExtension(): Promise<void> {
  const ext = vscode.extensions.getExtension('kiro.kiro-agent');
  try { await ext?.activate(); } catch { /* not installed */ }
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try { await vscode.commands.executeCommand('kiro.usageLimits.getUsageLimits'); return; }
    catch { /* retry */ }
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const config = getConfig();
  const enabled = config.get('enabled', true) as boolean;
  const apiType = config.get('apiType', 'anthropic') as string;

  const krsPort = config.get('port', DEFAULT_KRS_PORT) as number;
  const cpsPort = config.get('cpsPort', DEFAULT_CPS_PORT) as number;

  // Start proxy servers
  try {
    cpsProxy = new CpsProxy(cpsPort, context);
    krsProxy = new KrsProxy(krsPort, context);
    await Promise.all([cpsProxy.start(), krsProxy.start()]);
  } catch (e: any) {
    console.error('[Kiro API Proxy] Failed to start:', e.message);
    updateStatusBar('error', context);
    return;
  }

  // Override CodeWhisperer endpoints
  await overrideEndpoints('krsEndpoints', krsPort, '__kiroProxyOriginalEndpoints');
  await overrideEndpoints('cpsEndpoints', cpsPort, '__kiroProxyOriginalCpsEndpoints');

  if (enabled) {
    updateStatusBar('active', context, apiType, krsPort);
    console.log(`[Kiro API Proxy] Started on port ${krsPort}, provider: ${apiType}`);
  } else {
    updateStatusBar('disabled', context);
    console.log('[Kiro API Proxy] Proxy in passthrough mode (disabled)');
  }

  // Register model config webview
  const webviewProvider = new ModelConfigWebviewProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ModelConfigWebviewProvider.viewType, webviewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  // Prime kiro-agent
  primeKiroExtension();

  // Watch config changes
  configChangeListener = vscode.workspace.onDidChangeConfiguration(async (e) => {
    if (e.affectsConfiguration('kiroApiProxy.enabled')) {
      promptReload();
    }

    if (e.affectsConfiguration('kiroApiProxy')) {
      const cfg = getConfig();
      if (!cfg.get('enabled', true)) {
        updateStatusBar('disabled', context);
        return;
      }

      if (!krsProxy) {
        const port = cfg.get('port', krsPort) as number;
        const cPort = cfg.get('cpsPort', cpsPort) as number;
        await overrideEndpoints('krsEndpoints', port, '__kiroProxyOriginalEndpoints');
        await overrideEndpoints('cpsEndpoints', cPort, '__kiroProxyOriginalCpsEndpoints');
        krsProxy = new KrsProxy(port, context);
        await krsProxy.start();
        cpsProxy = new CpsProxy(cPort, context);
        await cpsProxy.start();
      }

      const at = cfg.get('apiType', 'anthropic') as string;
      const p = cfg.get('port', krsPort) as number;
      updateStatusBar('active', context, at, p);
    }
  });
  context.subscriptions.push(configChangeListener);

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('kiroApiProxy.toggle', async () => {
      const cfg = getConfig();
      await cfg.update('enabled', !cfg.get('enabled', true), vscode.ConfigurationTarget.Global);
    }),

    vscode.commands.registerCommand('kiroApiProxy.openDebugLog', async () => {
      if (!isDebugEnabled()) {
        const choice = await vscode.window.showWarningMessage(
          'Debug logging is off. Enable it, reproduce, then open the log.',
          'Enable Debug Logging',
        );
        if (choice === 'Enable Debug Logging') {
          await getConfig().update('debug', true, vscode.ConfigurationTarget.Global);
        }
        return;
      }
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(getDebugLogPath()));
        await vscode.window.showTextDocument(doc);
      } catch {
        vscode.window.showInformationMessage(`No debug log yet. Path: ${getDebugLogPath()}`);
      }
    }),

    vscode.commands.registerCommand('kiroApiProxy.clearDebugLog', () => {
      clearDebugLog();
      vscode.window.showInformationMessage('Debug log cleared.');
    }),

    vscode.commands.registerCommand('kiroApiProxy.focusConfigSidebar', () => {
      vscode.commands.executeCommand('kiroApiProxy.authSidebar.focus');
    }),

    vscode.commands.registerCommand('kiroApiProxy.refreshStatusBar', () => {
      const cfg = getConfig();
      if (!cfg.get('enabled', true)) {
        updateStatusBar('disabled', context);
        return;
      }
      updateStatusBar(
        'active',
        context,
        cfg.get('apiType', 'anthropic') as string,
        cfg.get('port', DEFAULT_KRS_PORT) as number,
      );
    }),
  );
}

/** Extension deactivation */
export async function deactivate(): Promise<void> {
  if (configChangeListener) {
    configChangeListener.dispose();
    configChangeListener = undefined;
  }

  await stopProxyServers();
  await restoreEndpoints('krsEndpoints', '__kiroProxyOriginalEndpoints');
  await restoreEndpoints('cpsEndpoints', '__kiroProxyOriginalCpsEndpoints');

  if (statusBarItem) {
    statusBarItem.dispose();
    statusBarItem = undefined;
  }

  console.log('[Kiro API Proxy] Extension deactivated');
}
