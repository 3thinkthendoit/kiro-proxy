// Kiro API Proxy - Webview Script
(function() {
  var dbg = document.getElementById('jsDebug');
  try { dbg.textContent = 'JS: executing...'; } catch(e) {}

  var vscode;
  try {
    vscode = acquireVsCodeApi();
    if (dbg) { dbg.textContent = 'JS: acquireVsCodeApi OK'; dbg.style.background = '#40a02b'; }
  } catch(e) {
    if (dbg) { dbg.textContent = 'JS: acquireVsCodeApi FAILED - ' + (e && e.message ? e.message : e); dbg.style.background = '#d20f39'; }
    try {
      vscode = { postMessage: function(m) { console.log('[stub] postMessage:', JSON.stringify(m)); } };
    } catch(e2) { vscode = null; }
  }

  var $ = function(s) { return document.getElementById(s); };

  var toastTimer = { id: 0 };
  function showToast(type, msg) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast toast-show toast-' + type;
    clearTimeout(toastTimer.id);
    toastTimer.id = setTimeout(function() { t.className = 'toast'; }, 3000);
  }

  function esc(s) { return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  var apiModels = [];
  var customModels = [];
  var formModels = [];
  var profiles = [];
  var activeProfileId = '';
  var editingProfileId = '';

  function renderModelList() {
    var el = $('modelList');
    if (!el) return;
    var seen = new Set();
    var items = [];
    for (var i = 0; i < apiModels.length; i++) {
      var m = apiModels[i];
      seen.add(m);
      items.push('<div class="model-item"><span class="model-item-name">' + esc(m) + '</span><span class="model-item-tag api">API</span></div>');
    }
    var displayModels = formModels.length > 0 ? formModels : customModels;
    for (var j = 0; j < displayModels.length; j++) {
      var cm = displayModels[j];
      if (!seen.has(cm)) {
        items.push('<div class="model-item"><span class="model-item-name">' + esc(cm) + '</span><span class="model-item-tag custom">自定义</span><span class="model-item-del" onclick="window._delModel(\'' + esc(cm) + '\')">×</span></div>');
      }
    }
    el.innerHTML = items.join('') || '<div class="desc">暂无模型，请添加或连接 API</div>';
  }

  window._delModel = function(id) {
    // Remove from formModels (local editing state)
    var idx = formModels.indexOf(id);
    if (idx >= 0) {
      formModels.splice(idx, 1);
      renderModelList();
      return;
    }
    // Fallback: send to backend for global config
    if (vscode) vscode.postMessage({ type: 'removeModel', modelId: id });
  };

  var addBtn = $('addModelBtn');
  if (addBtn) addBtn.addEventListener('click', function() {
    var inp = $('newModelInput');
    var id = inp ? inp.value.trim() : '';
    if (!id) return;
    // Add to local formModels
    if (formModels.indexOf(id) < 0) {
      formModels.push(id);
    }
    renderModelList();
    if (inp) inp.value = '';
  });
  var newModelInp = $('newModelInput');
  if (newModelInp) newModelInp.addEventListener('keydown', function(e) { if (e.key === 'Enter') { var b = $('addModelBtn'); if (b) b.click(); } });

  function getApiTypeLabel(type) {
    var map = { 'anthropic': 'Anthropic', 'openai': 'OpenAI', 'gemini': 'Gemini', 'custom': '自定义' };
    return map[type] || type;
  }

  function maskKey(key) {
    if (!key) return '未设置';
    if (key.length <= 4) return '****';
    return '****' + key.slice(-4);
  }

  function renderProfileList() {
    var el = $('profileList');
    if (!el) return;
    if (!profiles || profiles.length === 0) {
      el.innerHTML = '<div class="desc">暂无保存的配置</div>';
      return;
    }
    var items = [];
    for (var i = 0; i < profiles.length; i++) {
      var p = profiles[i];
      var isActive = p.id === activeProfileId;
      var itemClass = 'profile-item' + (isActive ? ' active' : '');
      var meta = getApiTypeLabel(p.apiType) + ' · ' + maskKey(p.apiKey);
      var badge = isActive ? '<span class="active-badge">启用中</span>' : '';
      var enableBtn = isActive ? '' : '<button class="btn btn-primary btn-sm" onclick="window._enableProfile(\'' + esc(p.id) + '\')">启用</button>';
      items.push(
        '<div class="' + itemClass + '">' +
          '<div class="profile-info">' +
            '<div class="profile-name">' + esc(p.name) + badge + '</div>' +
            '<div class="profile-meta">' + esc(meta) + '</div>' +
          '</div>' +
          '<div class="profile-actions">' +
            enableBtn +
            '<button class="btn btn-outline btn-sm" onclick="window._editProfile(\'' + esc(p.id) + '\')">编辑</button>' +
            '<button class="btn btn-danger" onclick="window._deleteProfile(\'' + esc(p.id) + '\')">删除</button>' +
          '</div>' +
        '</div>'
      );
    }
    el.innerHTML = items.join('');
  }

  window._enableProfile = function(id) {
    if (vscode) vscode.postMessage({ type: 'enableProfile', profileId: id });
  };

  window._editProfile = function(id) {
    var profile = null;
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].id === id) { profile = profiles[i]; break; }
    }
    if (!profile) return;
    // Load profile data into form
    var nameEl = $('profileName');
    if (nameEl) nameEl.value = profile.name || '';
    var typeEl = $('apiType');
    if (typeEl) typeEl.value = profile.apiType || 'anthropic';
    var keyEl = $('apiKey');
    if (keyEl) {
      keyEl.value = profile.apiKey ? maskKey(profile.apiKey) : '';
      keyEl.placeholder = '输入新 Key 以覆盖';
    }
    var urlEl = $('apiBaseUrl');
    if (urlEl) urlEl.value = profile.apiBaseUrl || '';
    var editEl = $('editingProfileId');
    if (editEl) editEl.value = id;
    editingProfileId = id;
    // Load profile models into formModels
    formModels = (profile.models || []).slice();
    renderModelList();
    showToast('ok', '已加载配置: ' + profile.name);
  };

  window._deleteProfile = function(id) {
    var profile = null;
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].id === id) { profile = profiles[i]; break; }
    }
    var name = profile ? profile.name : id;
    if (vscode) vscode.postMessage({ type: 'deleteProfile', profileId: id });
  };

  function clearEditingState() {
    var editEl = $('editingProfileId');
    if (editEl) editEl.value = '';
    editingProfileId = '';
    formModels = [];
    var nameEl = $('profileName');
    if (nameEl) nameEl.value = '';
  }

  var saveBtn = $('saveConfigBtn');
  if (saveBtn) saveBtn.addEventListener('click', function() {
    if (!vscode) { showToast('error', 'vscode API 不可用'); return; }
    var nameEl = $('profileName');
    var name = nameEl ? nameEl.value.trim() : '';
    if (!name) {
      // Auto-generate name from apiType
      var typeEl = $('apiType');
      var apiType = typeEl ? typeEl.value : 'anthropic';
      name = getApiTypeLabel(apiType) + ' 配置';
    }
    var editEl = $('editingProfileId');
    var profId = editEl ? editEl.value.trim() : '';
    var keyEl = $('apiKey');
    var apiKey = keyEl ? keyEl.value : '';
    var typeEl2 = $('apiType');
    var apiType2 = typeEl2 ? typeEl2.value : 'anthropic';
    var urlEl = $('apiBaseUrl');
    var baseUrl = urlEl ? urlEl.value : '';

    // Gather models: use formModels if editing, otherwise use customModels merged with formModels
    var models = formModels.length > 0 ? formModels.slice() : customModels.slice();

    vscode.postMessage({
      type: 'saveProfile',
      name: name,
      apiType: apiType2,
      apiKey: apiKey,
      apiBaseUrl: baseUrl,
      models: models,
      profileId: profId || undefined
    });
    // Clear editing state after save
    clearEditingState();
  });

  var testBtn = $('testConnBtn');
  if (testBtn) testBtn.addEventListener('click', function() {
    if (!vscode) { showToast('error', 'vscode API 不可用'); return; }
    $('testConnBtn').textContent = '测试中...';
    $('testConnBtn').disabled = true;
    vscode.postMessage({ type: 'testConnection' });
  });

  var toggle = $('enableToggle');
  if (toggle) toggle.addEventListener('change', function(e) {
    if (vscode) vscode.postMessage({ type: 'toggleEnabled', enabled: e.target.checked });
  });

  function renderEnabled(enabled) {
    var t = $('enableToggle');
    var d = $('toggleDesc');
    if (t) t.checked = !!enabled;
    if (d) d.textContent = enabled ? '已启用 · 使用自定义 API' : '已关闭 · 使用 Kiro 官方';
  }

  window.addEventListener('message', function(ev) {
    var msg = ev.data;
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case 'configState':
        var apiTypeEl = $('apiType');
        if (apiTypeEl && !editingProfileId) apiTypeEl.value = msg.apiType || 'anthropic';
        var apiKeyEl = $('apiKey');
        if (apiKeyEl && !editingProfileId) {
          if (msg.hasKey) {
            apiKeyEl.value = msg.apiKey || '';
            apiKeyEl.placeholder = '已设置';
          } else {
            apiKeyEl.value = '';
            apiKeyEl.placeholder = 'sk-ant-... 或 sk-...';
          }
        }
        var baseUrlEl = $('apiBaseUrl');
        if (baseUrlEl && !editingProfileId) baseUrlEl.value = msg.apiBaseUrl || '';
        customModels = msg.models || [];
        if (!editingProfileId) {
          formModels = [];
        }
        // Update profiles state
        profiles = msg.profiles || [];
        activeProfileId = msg.activeProfileId || '';
        renderModelList();
        renderProfileList();
        break;
      case 'enabledState':
        renderEnabled(msg.enabled);
        break;
      case 'status':
        showToast(msg.status, msg.message);
        var tb = $('testConnBtn');
        if (tb) { tb.textContent = '测试连接'; tb.disabled = false; }
        break;
    }
  });

  try { if (dbg) { dbg.textContent = 'JS: ready'; dbg.style.background = '#40a02b'; } } catch(e) {}
})();
