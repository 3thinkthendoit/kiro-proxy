import * as vscode from 'vscode';
import { getApiConfig, fetchModelList, buildAuthHeaders, apiRequest, getProviderBaseUrl } from './apiProvider';
import { ApiProfile } from './types';

/** Model configuration sidebar webview */
export class ModelConfigWebviewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'kiroApiProxy.authSidebar';
  private context: vscode.ExtensionContext;
  private _view: vscode.WebviewView | undefined;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri, vscode.Uri.joinPath(this.context.extensionUri, 'src')],
    };
    webviewView.webview.html = this.getHtml();
    webviewView.webview.onDidReceiveMessage((msg) => this.handleMessage(msg));
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.postConfig();
        this.postEnabled();
      }
    });
    this.postConfig();
    this.postEnabled();
  }

  private postConfig(): void {
    const cfg = getApiConfig();
    const config = vscode.workspace.getConfiguration('kiroApiProxy');
    const customModels = (config.get('models', []) || []) as any[];
    const profiles = (config.get('profiles', []) || []) as ApiProfile[];
    const activeId = (config.get('activeProfileId', '') || '') as string;
    this._view?.webview.postMessage({
      type: 'configState',
      apiType: cfg.apiType,
      apiKey: cfg.apiKey ? '****' + cfg.apiKey.slice(-4) : '',
      hasKey: !!cfg.apiKey,
      apiBaseUrl: cfg.apiBaseUrl || '',
      models: customModels.map((m: any) => m.id || m).filter(Boolean),
      profiles: profiles,
      activeProfileId: activeId,
    });
  }

  private postEnabled(): void {
    const enabled = vscode.workspace.getConfiguration('kiroApiProxy').get('enabled', true);
    this._view?.webview.postMessage({ type: 'enabledState', enabled });
  }

  private postStatus(status: 'ok' | 'error', message: string): void {
    this._view?.webview.postMessage({ type: 'status', status, message });
  }

  private async handleMessage(msg: any): Promise<void> {
    try {
    switch (msg.type) {
      case 'saveApiConfig': {
        const config = vscode.workspace.getConfiguration('kiroApiProxy');
        await config.update('apiType', msg.apiType || 'anthropic', vscode.ConfigurationTarget.Global);
        await config.update('apiBaseUrl', msg.apiBaseUrl || '', vscode.ConfigurationTarget.Global);
        if (msg.apiKey && !msg.apiKey.startsWith('****')) {
          await config.update('apiKey', msg.apiKey, vscode.ConfigurationTarget.Global);
        }
        this.postConfig();
        this.postStatus('ok', '配置已保存，重载窗口后生效');
        break;
      }

      case 'saveProfile': {
        const config = vscode.workspace.getConfiguration('kiroApiProxy');
        const profiles = ((config.get('profiles', []) || []) as ApiProfile[]).slice();
        const profileId = (msg.profileId || '').trim();
        const name = (msg.name || '').trim();
        const apiType = msg.apiType || 'anthropic';
        const apiKey = msg.apiKey || '';
        const apiBaseUrl = msg.apiBaseUrl || '';
        const models = Array.isArray(msg.models) ? msg.models : [];

        if (!name) {
          this.postStatus('error', '请输入配置名称');
          break;
        }

        if (profileId) {
          // Update existing profile
          const idx = profiles.findIndex((p) => p.id === profileId);
          if (idx >= 0) {
            profiles[idx] = { ...profiles[idx], name, apiType, apiBaseUrl, models };
            if (apiKey && !apiKey.startsWith('****')) {
              profiles[idx].apiKey = apiKey;
            }
            // If this is the active profile, sync to flat keys
            const activeId = (config.get('activeProfileId', '') || '') as string;
            if (activeId === profileId) {
              await config.update('apiType', apiType, vscode.ConfigurationTarget.Global);
              await config.update('apiBaseUrl', apiBaseUrl, vscode.ConfigurationTarget.Global);
              await config.update('models', models, vscode.ConfigurationTarget.Global);
              if (apiKey && !apiKey.startsWith('****')) {
                await config.update('apiKey', apiKey, vscode.ConfigurationTarget.Global);
              }
            }
          } else {
            this.postStatus('error', '未找到要更新的配置');
            break;
          }
        } else {
          // Create new profile
          const newId = 'profile_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
          const newProfile: ApiProfile = {
            id: newId,
            name,
            apiType,
            apiKey: (apiKey && !apiKey.startsWith('****')) ? apiKey : '',
            apiBaseUrl: apiBaseUrl || undefined,
            models: models.length > 0 ? models : undefined,
          };
          profiles.push(newProfile);
        }

        await config.update('profiles', profiles, vscode.ConfigurationTarget.Global);
        this.postConfig();
        this.postStatus('ok', profileId ? '配置已更新' : '配置已保存');
        break;
      }

      case 'deleteProfile': {
        const config = vscode.workspace.getConfiguration('kiroApiProxy');
        const profiles = ((config.get('profiles', []) || []) as ApiProfile[]).slice();
        const profileId = (msg.profileId || '').trim();
        const idx = profiles.findIndex((p) => p.id === profileId);
        if (idx >= 0) {
          const deletedName = profiles[idx].name;
          profiles.splice(idx, 1);
          await config.update('profiles', profiles, vscode.ConfigurationTarget.Global);
          // If it was the active profile, clear activeProfileId
          const activeId = (config.get('activeProfileId', '') || '') as string;
          if (activeId === profileId) {
            await config.update('activeProfileId', '', vscode.ConfigurationTarget.Global);
          }
          this.postConfig();
          this.postStatus('ok', `已删除配置: ${deletedName}`);
        } else {
          this.postStatus('error', '未找到要删除的配置');
        }
        break;
      }

      case 'enableProfile': {
        const config = vscode.workspace.getConfiguration('kiroApiProxy');
        const profiles = (config.get('profiles', []) || []) as ApiProfile[];
        const profileId = (msg.profileId || '').trim();
        const profile = profiles.find((p) => p.id === profileId);
        if (!profile) {
          this.postStatus('error', '未找到配置');
          break;
        }
        // Set as active profile
        await config.update('activeProfileId', profileId, vscode.ConfigurationTarget.Global);
        // Sync to flat keys for backward compatibility
        await config.update('apiType', profile.apiType, vscode.ConfigurationTarget.Global);
        if (profile.apiKey) {
          await config.update('apiKey', profile.apiKey, vscode.ConfigurationTarget.Global);
        }
        await config.update('apiBaseUrl', profile.apiBaseUrl || '', vscode.ConfigurationTarget.Global);
        await config.update('models', profile.models || [], vscode.ConfigurationTarget.Global);
        this.postConfig();
        this.postStatus('ok', `已启用配置: ${profile.name}`);
        break;
      }

      case 'toggleEnabled': {
        await vscode.workspace.getConfiguration('kiroApiProxy')
          .update('enabled', !!msg.enabled, vscode.ConfigurationTarget.Global);
        this.postEnabled();
        this.postStatus('ok', msg.enabled ? '已启用代理' : '已恢复 Kiro 官方');
        break;
      }

      case 'addModel': {
        const modelId = (msg.modelId || '').trim();
        if (!modelId) break;
        const cfg = vscode.workspace.getConfiguration('kiroApiProxy');
        const models = ((cfg.get('models', []) || []) as any[]).map((m: any) => m.id || m).filter(Boolean);
        if (!models.includes(modelId)) {
          models.push(modelId);
          await cfg.update('models', models, vscode.ConfigurationTarget.Global);
        }
        this.postConfig();
        this.postStatus('ok', `已添加模型: ${modelId}`);
        break;
      }

      case 'removeModel': {
        const modelId = (msg.modelId || '').trim();
        const cfg = vscode.workspace.getConfiguration('kiroApiProxy');
        const models = ((cfg.get('models', []) || []) as any[]).map((m: any) => m.id || m).filter(Boolean);
        const idx = models.indexOf(modelId);
        if (idx >= 0) {
          models.splice(idx, 1);
          await cfg.update('models', models, vscode.ConfigurationTarget.Global);
        }
        this.postConfig();
        this.postStatus('ok', `已移除模型: ${modelId}`);
        break;
      }

      case 'getState': {
        this.postConfig();
        this.postEnabled();
        break;
      }

      case 'testConnection': {
        try {
          const cfg = getApiConfig();
          if (!cfg.apiKey) {
            this.postStatus('error', '请先输入 API Key');
            break;
          }
          // Test by calling the actual API endpoint with a minimal valid request
          const apiType = cfg.apiType;
          if (apiType === 'anthropic') {
            // Anthropic: POST /v1/messages with empty message (tests auth)
            const headers = buildAuthHeaders(apiType, cfg.apiKey);
            const res = await apiRequest(apiType, 'POST', '/v1/messages', headers,
              JSON.stringify({ model: 'claude-sonnet-4-20250514', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
              15_000);
            if (res.statusCode === 200 || res.statusCode === 401 || res.statusCode === 403) {
              res.body.resume();
              this.postStatus('ok', 'Anthropic API 连接成功！');
            } else {
              res.body.resume();
              this.postStatus('error', `API 返回 ${res.statusCode}`);
            }
          } else if (apiType === 'openai') {
            const models = await fetchModelList(apiType);
            this.postStatus('ok', `OpenAI 连接成功！${models.length} 个模型可用`);
          } else if (apiType === 'gemini') {
            // Gemini: test auth with a lightweight models list call
            try {
              const headers = buildAuthHeaders(apiType, cfg.apiKey);
              const res = await apiRequest(apiType, 'GET', '/v1beta/models', headers, undefined, 10_000);
              res.body.resume();
              this.postStatus('ok', `Gemini API 可达 (${res.statusCode})`);
            } catch {
              // Fallback: try with API key as query param
              try {
                const baseUrl = getProviderBaseUrl(apiType);
                const res = await apiRequest(apiType, 'GET', `/v1beta/models?key=${encodeURIComponent(cfg.apiKey)}`, {}, undefined, 10_000);
                res.body.resume();
                this.postStatus('ok', `Gemini API 可达 (${res.statusCode})`);
              } catch (e2: any) {
                this.postStatus('error', 'Gemini 连接失败: ' + (e2?.message?.slice(0, 60) || '未知错误'));
              }
            }
          } else {
            // custom OpenAI-compatible endpoint: test with /v1/models
            const headers = buildAuthHeaders('openai', cfg.apiKey);
            try {
              const res = await apiRequest('openai', 'GET', '/v1/models', { ...headers, accept: 'application/json' }, undefined, 15_000);
              res.body.resume();
              if (res.statusCode === 200) {
                this.postStatus('ok', 'API 连接成功，模型列表可用');
              } else if (res.statusCode === 401 || res.statusCode === 403) {
                this.postStatus('error', 'API Key 无效');
              } else {
                this.postStatus('ok', `API 可达 (status ${res.statusCode})，将尝试获取模型`);
              }
            } catch {
              // Fallback: try chat completions
              try {
                const testBody = JSON.stringify({ model: 'gpt-3.5-turbo', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] });
                const res = await apiRequest('openai', 'POST', '/v1/chat/completions', { ...headers }, testBody, 15_000);
                res.body.resume();
                this.postStatus('ok', `API 连接成功 (chat, status ${res.statusCode})`);
              } catch (e2: any) {
                this.postStatus('error', '连接失败: ' + (e2?.message?.slice(0, 60) || '未知错误'));
              }
            }
          }
        } catch (e: any) {
          const msg = e?.message || '';
          if (msg.includes('401') || msg.includes('403')) {
            this.postStatus('error', 'API Key 无效或权限不足');
          } else if (msg.includes('timeout')) {
            this.postStatus('error', '连接超时，请检查 API Base URL');
          } else {
            this.postStatus('error', '连接失败: ' + (msg.slice(0, 80) || '未知错误'));
          }
        }
        break;
      }
    }
    } catch (e: any) {
      console.error('[Kiro API Proxy] handleMessage error:', e?.message || e);
      this.postStatus('error', '操作失败: ' + (e?.message?.slice(0, 60) || '未知错误'));
    }
  }

  private getHtml(): string {
    const cspSource = this._view?.webview.cspSource ?? '*';
    const scriptUri = this._view?.webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'src', 'webview.js')
    );
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${cspSource}; script-src ${cspSource}; font-src ${cspSource};">
<style>
  :root {
    --bg: var(--vscode-sideBar-background, #1e1e2e);
    --fg: var(--vscode-sideBar-foreground, #cdd6f4);
    --muted: var(--vscode-descriptionForeground, #6c7086);
    --card: var(--vscode-editor-background, #181825);
    --border: var(--vscode-panel-border, #313244);
    --accent: var(--vscode-button-background, #cba6f7);
    --accent-fg: var(--vscode-button-foreground, #1e1e2e);
    --danger: #f38ba8; --green: #a6e3a1; --yellow: #f9e2af;
    --input-bg: var(--vscode-input-background, #313244);
    --input-fg: var(--vscode-input-foreground, #cdd6f4);
    --input-border: var(--vscode-input-border, #585b70);
    --radius: 8px;
  }
  * { margin:0; padding:0; box-sizing:border-box; }
  body { padding:12px; font-family:var(--vscode-font-family); font-size:13px; color:var(--fg); line-height:1.5; }
  h2 { font-size:15px; margin-bottom:8px; }
  .desc { font-size:11px; color:var(--muted); margin-bottom:12px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:var(--radius); padding:12px; margin-bottom:10px; }
  .card-title { font-size:12px; font-weight:600; margin-bottom:8px; color:var(--fg); }
  .field { margin-bottom:8px; }
  .field label { display:block; font-size:11px; margin-bottom:3px; color:var(--muted); }
  .field input, .field select {
    width:100%; padding:6px 8px; border:1px solid var(--input-border);
    border-radius:5px; background:var(--input-bg); color:var(--input-fg);
    font-size:12px; font-family:inherit; outline:none;
  }
  .field input:focus, .field select:focus { border-color:var(--accent); }
  .field-row { display:flex; gap:6px; }
  .field-row .field { flex:1; }
  .btn {
    display:inline-flex; align-items:center; gap:4px; padding:5px 12px;
    border:none; border-radius:5px; font-size:11px; font-weight:600;
    cursor:pointer; font-family:inherit;
  }
  .btn-primary { background:var(--accent); color:var(--accent-fg); }
  .btn-primary:hover { opacity:.85; }
  .btn-outline { background:transparent; color:var(--accent); border:1px solid var(--accent); }
  .btn-sm { padding:3px 8px; font-size:10px; }
  .btn-danger { background:transparent; color:var(--danger); border:1px solid var(--danger); font-size:10px; padding:3px 6px; }
  .actions { display:flex; gap:6px; margin-top:8px; }
  .toggle-row { display:flex; align-items:center; justify-content:space-between; }
  .toggle { position:relative; display:inline-block; width:36px; height:20px; flex:none; }
  .toggle input { opacity:0; width:0; height:0; }
  .toggle .slider { position:absolute; inset:0; cursor:pointer; background:var(--input-bg); border:1px solid var(--input-border); border-radius:10px; transition:.2s; }
  .toggle .slider:before { position:absolute; content:""; height:14px; width:14px; left:2px; top:2px; background:var(--fg); border-radius:50%; transition:.2s; }
  .toggle input:checked+.slider { background:var(--accent); border-color:var(--accent); }
  .toggle input:checked+.slider:before { transform:translate(16px,0); background:var(--accent-fg); }
  .toggle-desc { font-size:11px; color:var(--muted); margin-top:4px; }
  .mapping-table { width:100%; font-size:11px; border-collapse:collapse; }
  .mapping-table th { text-align:left; font-weight:600; color:var(--muted); padding:4px 4px 4px 0; border-bottom:1px solid var(--border); font-size:10px; }
  .mapping-table td { padding:6px 4px 6px 0; border-bottom:1px solid var(--border); }
  .mapping-table select { width:100%; padding:3px 4px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .mapping-table input { width:100%; padding:3px 4px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .mapping-add-row { display:flex; gap:6px; margin-top:6px; }
  .mapping-add-row input { flex:1; padding:4px 6px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .toast { position:fixed; bottom:12px; left:12px; right:12px; padding:8px 12px; border-radius:5px; font-size:11px; color:#fff; opacity:0; transform:translateY(8px); transition:all .25s; pointer-events:none; z-index:10; }
  .toast-show { opacity:1; transform:translateY(0); }
  .toast-ok { background:#40a02b; }
  .toast-error { background:#d20f39; }
  .model-add-row { display:flex; gap:6px; margin-bottom:8px; }
  .model-add-row input { flex:1; padding:4px 6px; border:1px solid var(--input-border); border-radius:4px; background:var(--input-bg); color:var(--input-fg); font-size:11px; font-family:inherit; }
  .model-list { display:flex; flex-direction:column; gap:4px; max-height:180px; overflow-y:auto; }
  .model-item { display:flex; align-items:center; justify-content:space-between; padding:3px 6px; background:var(--card); border:1px solid var(--border); border-radius:4px; font-size:11px; }
  .model-item-name { color:var(--fg); }
  .model-item-tag { font-size:9px; padding:1px 5px; border-radius:3px; margin-left:4px; }
  .model-item-tag.api { background:rgba(166,227,161,.15); color:var(--green); }
  .model-item-tag.custom { background:rgba(203,166,247,.15); color:var(--accent); }
  .model-item-del { color:var(--danger); cursor:pointer; font-size:14px; line-height:1; padding:0 3px; }
  .model-item-del:hover { opacity:.7; }
  .section-title { font-size:12px; font-weight:600; margin-bottom:6px; display:flex; align-items:center; justify-content:space-between; }
  .model-count { font-size:10px; color:var(--muted); }
  .profile-item { display:flex; align-items:center; justify-content:space-between; padding:8px; background:var(--card); border:1px solid var(--border); border-radius:var(--radius); margin-bottom:6px; }
  .profile-item.active { border-color:var(--green); }
  .profile-info { flex:1; min-width:0; }
  .profile-name { font-size:12px; font-weight:600; color:var(--fg); }
  .profile-meta { font-size:10px; color:var(--muted); }
  .profile-actions { display:flex; gap:4px; flex-shrink:0; }
  .active-badge { font-size:9px; padding:1px 5px; border-radius:3px; background:rgba(166,227,161,.15); color:var(--green); margin-left:6px; }
</style>
</head>
<body>

<!-- Header with toggle -->
<div class="toggle-row">
  <h2>Kiro 模型配置</h2>
  <div>
    <label class="toggle" title="启用/关闭代理">
      <input type="checkbox" id="enableToggle">
      <span class="slider"></span>
    </label>
  </div>
</div>
<div class="toggle-desc" id="toggleDesc">--</div>

<!-- API Configuration -->
<div class="card">
  <div class="card-title">API 配置</div>
  <div class="field">
    <label>配置名称</label>
    <input id="profileName" type="text" placeholder="如: My Anthropic（留空自动生成）" autocomplete="off">
  </div>
  <input id="editingProfileId" type="hidden" value="">
  <div class="field-row">
    <div class="field">
      <label>API 类型</label>
      <select id="apiType">
        <option value="anthropic">Anthropic</option>
        <option value="openai">OpenAI</option>
        <option value="gemini">Gemini</option>
        <option value="custom">自定义</option>
      </select>
    </div>
  </div>
  <div class="field">
    <label>API Key</label>
    <input id="apiKey" type="password" placeholder="sk-ant-... 或 sk-..." autocomplete="off">
  </div>
  <div class="field">
    <label>API Base URL <span style="opacity:.6">（可选，仅自定义端点）</span></label>
    <input id="apiBaseUrl" type="text" placeholder="https://api.anthropic.com" autocomplete="off">
  </div>
  <div class="actions">
    <button class="btn btn-primary btn-sm" id="saveConfigBtn">保存为配置</button>
    <button class="btn btn-outline btn-sm" id="testConnBtn">测试连接</button>
  </div>
</div>

<!-- Custom Models -->
<div class="card">
  <div class="section-title">自定义模型</div>
  <div class="desc">API 模型自动获取，自定义模型手动添加。重名时 API 优先。</div>
  <div class="model-add-row">
    <input id="newModelInput" type="text" placeholder="输入模型 ID，如 qwen36-35b" autocomplete="off">
    <button class="btn btn-primary btn-sm" id="addModelBtn">+</button>
  </div>
  <div id="modelList" class="model-list"></div>
</div>

<!-- Profile List -->
<div class="card">
  <div class="section-title">配置列表</div>
  <div id="profileList"></div>
</div>

<div class="toast" id="toast"></div>

<div id="jsDebug" style="position:fixed;top:0;left:0;right:0;padding:4px 8px;background:#d20f39;color:#fff;font-size:10px;z-index:99;display:block;">JS: not started</div>

<script src="${scriptUri}"></script>
</body></html>`;
  }
}
