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
exports.AuthWebviewProvider = void 0;
const vscode = __importStar(require("vscode"));
const crypto = __importStar(require("crypto"));
const cdkAuth_1 = require("./cdkAuth");
const httpUtils_1 = require("./httpUtils");
const constants_1 = require("./constants");
/** Get machine ID */
function getMachineId() {
    return vscode.env.machineId || process.env.COMPUTERNAME || 'unknown';
}
/** Mask a CDK for display */
function maskCdk(cdk) {
    if (!cdk)
        return '';
    if (cdk.length <= 4)
        return '****';
    if (cdk.length <= 8)
        return cdk.slice(0, 2) + '****' + cdk.slice(-2);
    return cdk.slice(0, 4) + '****' + cdk.slice(-4);
}
/** Check node connectivity */
async function checkNodes() {
    const nodes = (0, httpUtils_1.getGatewayNodes)();
    return Promise.all(nodes.map(async (node, idx) => {
        const label = node.label || `节点${idx + 1}`;
        const ip = node.relay ? (await Promise.resolve().then(() => __importStar(require('./dnsResolver')))).getRelayIps()[0] : node.ip;
        const nodeWithIp = { ...node, ip };
        const start = Date.now();
        try {
            const res = await (0, httpUtils_1.gatewayRequest)(nodeWithIp, 'GET', '/v1/models', {}, undefined, 6000);
            res.body.resume();
            return { label, ok: true, latencyMs: Date.now() - start };
        }
        catch (e) {
            return {
                label,
                ok: false,
                latencyMs: -1,
                detail: e?.code || (e?.message === 'Request timeout' ? 'timeout' : 'error'),
            };
        }
    }));
}
/** Auth sidebar webview provider */
class AuthWebviewProvider {
    constructor(context) {
        this.context = context;
    }
    resolveWebviewView(webviewView, _context, _token) {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.context.extensionUri],
        };
        webviewView.webview.html = this.getHtml();
        webviewView.webview.onDidReceiveMessage((msg) => this.handleMessage(msg));
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this.postState();
                this.postEnabled();
            }
        });
        this.postState();
        this.postEnabled();
    }
    /** Send current CDK state to webview */
    postState() {
        const state = (0, cdkAuth_1.getStoredCdkState)(this.context);
        this._view?.webview.postMessage({
            type: 'cdkState',
            state: state
                ? {
                    cdk: maskCdk(state.cdk),
                    activated: true,
                    activatedAt: state.activatedAt,
                    planName: state.planName,
                    quotaTotal: state.quotaTotal,
                    quotaUsed: state.quotaUsed,
                    account: state.account,
                    startsAt: state.startsAt,
                    expiresAt: state.expiresAt,
                }
                : { activated: false },
        });
    }
    /** Send status toast to webview */
    postStatus(status, message) {
        this._view?.webview.postMessage({ type: 'status', status, message });
    }
    /** Send enabled state to webview */
    postEnabled() {
        const enabled = vscode.workspace.getConfiguration('kiroApiProxy').get('enabled', true);
        this._view?.webview.postMessage({ type: 'enabledState', enabled });
    }
    /** Handle messages from the webview */
    async handleMessage(msg) {
        switch (msg.type) {
            case 'activateCdk': {
                const cdk = (msg.cdk || '').trim();
                if (!cdk) {
                    this.postStatus('error', '请输入 CDK');
                    return;
                }
                const result = await (0, cdkAuth_1.activateCdk)(cdk);
                if (!result.ok || !result.data) {
                    this.postStatus('error', result.message || '激活失败');
                    return;
                }
                const data = result.data;
                const state = {
                    cdk,
                    activated: true,
                    activatedAt: Date.now(),
                    account: data.account,
                    planName: data.planName,
                    quotaTotal: data.quotaTotal,
                    quotaUsed: data.quotaUsed,
                    startsAt: data.startsAt,
                    expiresAt: data.expiresAt,
                };
                await (0, cdkAuth_1.storeCdkState)(this.context, state);
                this.postState();
                this.postStatus('ok', 'CDK 激活成功');
                setTimeout(() => {
                    vscode.commands.executeCommand('workbench.action.reloadWindow');
                }, 1000);
                break;
            }
            case 'getState':
                this.postState();
                this.postEnabled();
                break;
            case 'checkNodes': {
                const results = await checkNodes();
                this._view?.webview.postMessage({ type: 'nodeStatus', results });
                break;
            }
            case 'refreshUsage': {
                const state = (0, cdkAuth_1.getStoredCdkState)(this.context);
                if (!state?.cdk) {
                    this.postState();
                    return;
                }
                const result = await (0, cdkAuth_1.refreshCdkUsage)(state.cdk);
                if (!result.ok || !result.data) {
                    this.postStatus('error', result.message || '刷新失败');
                    return;
                }
                const updated = {
                    ...state,
                    quotaUsed: result.data.quotaUsed,
                    quotaTotal: result.data.quotaTotal,
                    planName: result.data.planName,
                };
                await (0, cdkAuth_1.storeCdkState)(this.context, updated);
                this.postState();
                this.postStatus('ok', '用量已刷新');
                break;
            }
            case 'toggleEnabled': {
                await vscode.workspace
                    .getConfiguration('kiroApiProxy')
                    .update('enabled', !!msg.enabled, vscode.ConfigurationTarget.Global);
                this.postEnabled();
                this.postStatus('ok', msg.enabled ? '已启用授权代理' : '已恢复 Kiro 官方');
                break;
            }
            case 'deactivateCdk': {
                const state = (0, cdkAuth_1.getStoredCdkState)(this.context);
                if (state?.cdk) {
                    const result = await (0, cdkAuth_1.deactivateCdk)(state.cdk);
                    if (!result.ok) {
                        this.postStatus('error', result.message || '解绑失败');
                        return;
                    }
                }
                await this.context.globalState.update(constants_1.GS_CDK, undefined);
                await this.context.globalState.update(constants_1.GS_CDK_MACHINE_ID, undefined);
                this.postState();
                this.postStatus('ok', 'CDK 已解绑');
                vscode.commands.executeCommand('kiroApiProxy.refreshStatusBar');
                break;
            }
        }
    }
    /** Generate the webview HTML */
    getHtml() {
        const nonce = crypto.randomBytes(16).toString('base64');
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${this._view?.webview.cspSource ?? '*'} 'unsafe-inline'; script-src 'nonce-${nonce}' 'unsafe-eval'; font-src ${this._view?.webview.cspSource ?? '*'};">
<style>
  :root {
    --bg: var(--vscode-sideBar-background, #1e1e2e);
    --fg: var(--vscode-sideBar-foreground, #cdd6f4);
    --muted: var(--vscode-descriptionForeground, #6c7086);
    --card: var(--vscode-editor-background, #181825);
    --border: var(--vscode-panel-border, #313244);
    --accent: var(--vscode-button-background, #cba6f7);
    --accent-fg: var(--vscode-button-foreground, #1e1e2e);
    --danger: #f38ba8;
    --green: #a6e3a1;
    --yellow: #f9e2af;
    --input-bg: var(--vscode-input-background, #313244);
    --input-fg: var(--vscode-input-foreground, #cdd6f4);
    --input-border: var(--vscode-input-border, #585b70);
    --radius: 8px;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { padding: 16px; font-family: var(--vscode-font-family); font-size: 13px; color: var(--fg); line-height: 1.5; }
  h2 { font-size: 16px; margin-bottom: 4px; }
  .muted { color: var(--muted); font-size: 12px; margin-bottom: 16px; }
  .app-header { display: flex; align-items: center; justify-content: space-between; }
  .app-header h2 { margin-bottom: 0; }
  .toggle-desc { font-size: 11px; color: var(--muted); margin: 4px 0 16px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; margin-bottom: 14px; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; }
  .badge-active { background: rgba(166,227,161,.15); color: var(--green); }
  .badge-inactive { background: rgba(243,139,168,.15); color: var(--danger); }
  .field { margin-bottom: 10px; }
  .field label { display: block; font-size: 12px; margin-bottom: 4px; color: var(--muted); }
  .field input {
    width: 100%; padding: 8px 10px; border: 1px solid var(--input-border);
    border-radius: 6px; background: var(--input-bg); color: var(--input-fg);
    font-size: 13px; font-family: inherit; outline: none;
  }
  .field input:focus { border-color: var(--accent); }
  .cdk-label { display: block; font-size: 12px; margin-bottom: 4px; color: var(--muted); }
  .cdk-row { display: flex; gap: 8px; align-items: center; }
  .cdk-row input {
    flex: 1; min-width: 0; padding: 8px 10px; border: 1px solid var(--input-border);
    border-radius: 6px; background: var(--card); color: var(--input-fg);
    font-size: 13px; font-family: inherit; outline: none; opacity: .7; cursor: not-allowed;
  }
  .cdk-row .btn { white-space: nowrap; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; padding: 7px 16px;
    border: none; border-radius: 6px; font-size: 12px; font-weight: 600;
    cursor: pointer; font-family: inherit;
  }
  .btn-primary { background: var(--accent); color: var(--accent-fg); }
  .btn-primary:hover { opacity: .85; }
  .btn-danger { background: transparent; color: var(--danger); border: 1px solid var(--danger); }
  .btn-danger:hover { background: rgba(243,139,168,.1); }
  .btn-outline { background: transparent; color: var(--accent); border: 1px solid var(--accent); }
  .quota-bar-wrap { height: 8px; background: var(--input-bg); border: 1px solid var(--input-border); border-radius: 5px; margin: 8px 0 4px; overflow: hidden; }
  .quota-bar-fill { height: 100%; border-radius: 3px; transition: width .5s; }
  .quota-bar-normal { background: var(--green); }
  .quota-bar-warn { background: var(--yellow); }
  .quota-bar-full { background: var(--danger); }
  .toast {
    position: fixed; bottom: 16px; left: 16px; right: 16px; padding: 10px 14px;
    border-radius: 6px; font-size: 12px; color: #fff; opacity: 0; transform: translateY(8px);
    transition: all .25s; pointer-events: none; z-index: 10;
  }
  .toast-show { opacity: 1; transform: translateY(0); }
  .toast-ok { background: #40a02b; }
  .toast-error { background: #d20f39; }
  .toggle-row { display: flex; align-items: center; justify-content: space-between; }
  .toggle { position: relative; display: inline-block; width: 40px; height: 22px; flex: none; }
  .toggle input { opacity: 0; width: 0; height: 0; }
  .toggle .slider { position: absolute; inset: 0; cursor: pointer; background: var(--input-bg); border: 1px solid var(--input-border); border-radius: 11px; transition: .2s; }
  .toggle .slider:before { position: absolute; content: ""; height: 16px; width: 16px; left: 2px; top: 50%; transform: translateY(-50%); background: var(--fg); border-radius: 50%; transition: .2s; }
  .toggle input:checked + .slider { background: var(--accent); border-color: var(--accent); }
  .toggle input:checked + .slider:before { transform: translate(18px, -50%); background: var(--accent-fg); }
  #activatedSection { display: none; }
  #unactivatedSection { display: block; }
  .plan-name { font-weight: 600; color: var(--accent); font-size: 13px; }
  .act-time { font-size: 11px; color: var(--muted); margin-bottom: 8px; }
  .status-card-title { font-size: 12px; font-weight: 600; color: var(--fg); margin-bottom: 10px; }
  .status-row { display: flex; align-items: center; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid var(--border); }
  .status-row:last-child { border-bottom: none; }
  .status-block { border-bottom: 1px solid var(--border); padding-bottom: 6px; }
  .status-row-flush { border-bottom: none; padding-bottom: 2px; }
  .status-block .quota-bar-wrap { margin: 2px 0 0; }
  .quota-val-wrap { display: inline-flex; align-items: center; gap: 6px; }
  .refresh-icon { display: inline-flex; align-items: center; color: var(--muted); cursor: pointer; }
  .refresh-icon:hover { color: var(--accent); }
  .refresh-icon.spinning svg { animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .status-key { font-size: 12px; color: var(--muted); }
  .status-val { font-size: 12px; color: var(--fg); font-weight: 500; text-align: right; word-break: break-all; }
  .status-val.expired { color: var(--danger); }
  .status-expiry { flex-direction: column; align-items: flex-start; gap: 3px; }
  .status-expiry .status-val { text-align: left; font-size: 12.5px; }
  .node-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
  .node-check-btn { color: var(--accent); font-size: 12px; cursor: pointer; }
  .node-check-btn:hover { text-decoration: underline; }
  .node-list { display: flex; flex-direction: column; gap: 7px; }
  .node-row { display: flex; align-items: center; justify-content: space-between; font-size: 12px; }
  .node-name { color: var(--fg); }
  .node-stat { display: flex; align-items: center; gap: 6px; color: var(--muted); }
  .node-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
  .node-dot.up { background: var(--green); }
  .node-dot.down { background: var(--danger); }
  .node-empty, .node-checking { font-size: 11px; color: var(--muted); }
  .expiry-range { display: flex; flex-direction: column; gap: 2px; width: 100%; }
  .expiry-range .status-val { white-space: nowrap; }
</style>
</head>
<body>
<div id="app">
  <div class="app-header">
    <h2>${constants_1.BRAND.displayName}</h2>
    <label class="toggle" title="启用 / 关闭授权代理">
      <input type="checkbox" id="enableToggle" />
      <span class="slider"></span>
    </label>
  </div>
  <div class="toggle-desc" id="toggleDesc">--</div>

  <section id="unactivatedSection">
    <div class="card">
      <div class="field">
        <label>CDK 激活码</label>
        <input id="cdkInput" type="text" placeholder="输入你的 CDK..." autocomplete="off" />
      </div>
      <button class="btn btn-primary" id="activateBtn">激活</button>
    </div>
  </section>

  <section id="activatedSection">
    <span class="badge badge-active" id="statusBadge">已激活</span>
    <div class="card">
      <label class="cdk-label">CDK 激活码</label>
      <div class="cdk-row">
        <input id="cdkLocked" type="text" readonly disabled autocomplete="off" />
        <button class="btn btn-danger" id="deactivateBtn">解绑</button>
      </div>
      <div class="act-time" id="actInfo" style="margin-top:8px"></div>
    </div>

    <div class="card status-card">
      <div class="status-card-title">当前状态</div>
      <div class="status-row">
        <span class="status-key">账号</span>
        <span class="status-val" id="statAccount">--</span>
      </div>
      <div class="status-block">
        <div class="status-row status-row-flush">
          <span class="status-key">配额</span>
          <span class="quota-val-wrap">
            <span class="status-val" id="statQuota">--</span>
            <span class="refresh-icon" id="refreshBtn" title="刷新用量" role="button">
              <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M4.681 3H2V2h3.5l.5.5V6H5V4a5 5 0 1 0 4.53-.761l.302-.954A6 6 0 1 1 4.681 3z"/></svg>
            </span>
          </span>
        </div>
        <div class="quota-bar-wrap"><div class="quota-bar-fill quota-bar-normal" id="statQuotaBar" style="width:0%"></div></div>
      </div>
      <div class="status-row status-expiry">
        <span class="status-key">有效期</span>
        <div class="expiry-range">
          <span class="status-val" id="statStart">--</span>
          <span class="status-val" id="statEnd"></span>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="node-head">
        <span class="status-card-title">节点连通性</span>
        <a class="node-check-btn" id="checkNodesBtn">检测</a>
      </div>
      <div id="nodeList" class="node-list">
        <div class="node-empty">点击「检测」查看各节点连通性</div>
      </div>
    </div>
  </section>
</div>
<div class="toast" id="toast"></div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (s) => document.getElementById(s);
  const toastTimer = { id: 0 };
  function showToast(type, msg) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast toast-show toast-' + type;
    clearTimeout(toastTimer.id);
    toastTimer.id = setTimeout(() => { t.className = 'toast'; }, 3000);
  }
  function showSection(activ) {
    $('unactivatedSection').style.display = activ ? 'none' : 'block';
    $('activatedSection').style.display = activ ? 'block' : 'none';
  }
  function renderActivated(st) {
    const d = new Date(st.activatedAt);
    $('cdkLocked').value = st.cdk || '已激活';
    $('actInfo').textContent = d.toLocaleDateString('zh-CN') + ' 激活';
    renderStatusCard(st);
  }
  function fmtLocal(utcStr) {
    if (!utcStr) return '--';
    const d = new Date(utcStr.replace(' ', 'T') + 'Z');
    if (isNaN(d.getTime())) return utcStr;
    const p = function(n){ return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function renderStatusCard(st) {
    $('statAccount').textContent = st.account || '--';
    updateStatusQuota(st.quotaUsed, st.quotaTotal);
    const hasRange = st.startsAt && st.expiresAt;
    $('statStart').textContent = hasRange ? fmtLocal(st.startsAt) : (st.expiresAt ? fmtLocal(st.expiresAt) : '--');
    const endEl = $('statEnd');
    endEl.textContent = hasRange ? ('至 ' + fmtLocal(st.expiresAt)) : '';
    endEl.style.display = hasRange ? '' : 'none';
    const endTs = st.expiresAt ? new Date(st.expiresAt.replace(' ', 'T') + 'Z').getTime() : NaN;
    const expired = !isNaN(endTs) && endTs < Date.now();
    endEl.className = 'status-val' + (expired ? ' expired' : '');
  }
  function updateStatusQuota(used, total) {
    const sbar = $('statQuotaBar');
    const hasQuota = used != null && total != null;
    if (!hasQuota) {
      $('statQuota').textContent = '--';
      sbar.style.width = '0%';
      sbar.className = 'quota-bar-fill quota-bar-normal';
      return;
    }
    if (total <= 0) {
      $('statQuota').textContent = '$' + used.toFixed(2) + ' / 不限';
      sbar.style.width = '0%';
      sbar.className = 'quota-bar-fill quota-bar-normal';
      return;
    }
    const pct = Math.min(100, Math.round(used / total * 100));
    $('statQuota').textContent = '$' + used.toFixed(2) + ' / $' + total.toFixed(2) + ' (' + pct + '%)';
    sbar.style.width = pct + '%';
    sbar.className = 'quota-bar-fill ' + (pct >= 90 ? 'quota-bar-full' : pct >= 70 ? 'quota-bar-warn' : 'quota-bar-normal');
  }
  function activate() {
    const cdk = $('cdkInput').value;
    vscode.postMessage({ type: 'activateCdk', cdk });
  }
  function deactivate() {
    vscode.postMessage({ type: 'deactivateCdk' });
  }
  $('activateBtn').addEventListener('click', activate);
  $('cdkInput').addEventListener('keydown', function(e) { if(e.key==='Enter') activate(); });
  $('deactivateBtn').addEventListener('click', deactivate);
  $('refreshBtn').addEventListener('click', function() {
    $('refreshBtn').classList.add('spinning');
    vscode.postMessage({ type:'refreshUsage' });
  });
  $('checkNodesBtn').addEventListener('click', function() {
    var el = $('nodeList');
    el.textContent = '';
    var c = document.createElement('div'); c.className = 'node-checking'; c.textContent = '检测中…';
    el.appendChild(c);
    vscode.postMessage({ type:'checkNodes' });
  });
  function renderNodes(results) {
    var el = $('nodeList');
    el.textContent = '';
    (results || []).forEach(function(r) {
      var row = document.createElement('div'); row.className = 'node-row';
      var name = document.createElement('span'); name.className = 'node-name'; name.textContent = r.label;
      var stat = document.createElement('span'); stat.className = 'node-stat';
      var dot = document.createElement('span'); dot.className = 'node-dot ' + (r.ok ? 'up' : 'down');
      var txt = document.createElement('span');
      txt.textContent = r.ok ? (r.latencyMs + 'ms') : ('不通' + (r.detail ? ' (' + r.detail + ')' : ''));
      stat.appendChild(dot); stat.appendChild(txt);
      row.appendChild(name); row.appendChild(stat);
      el.appendChild(row);
    });
  }
  $('enableToggle').addEventListener('change', function(e) {
    vscode.postMessage({ type:'toggleEnabled', enabled: e.target.checked });
  });
  function renderEnabled(enabled) {
    $('enableToggle').checked = !!enabled;
    $('toggleDesc').textContent = enabled
      ? '已启用 · 正在使用授权代理'
      : '已关闭 · 使用 Kiro 官方服务';
  }
  window.addEventListener('message', function(ev) {
    const msg = ev.data;
    switch (msg.type) {
      case 'cdkState':
        showSection(msg.state && msg.state.activated);
        if (msg.state && msg.state.activated) renderActivated(msg.state);
        break;
      case 'cdkQuotaUpdate':
        updateStatusQuota(msg.quotaUsed, msg.quotaTotal);
        break;
      case 'enabledState':
        renderEnabled(msg.enabled);
        break;
      case 'nodeStatus':
        renderNodes(msg.results);
        break;
      case 'status':
        showToast(msg.status, msg.message);
        var rb = $('refreshBtn'); if (rb) rb.classList.remove('spinning');
        break;
    }
  });
</script>
</body></html>`;
    }
}
exports.AuthWebviewProvider = AuthWebviewProvider;
AuthWebviewProvider.viewType = 'kiroApiProxy.authSidebar';
//# sourceMappingURL=authWebview.js.map