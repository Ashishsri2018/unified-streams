/**
 * Browser runtime for the dashboard. Served from /ui/app.js; no imports, no
 * framework, no inline handlers. All dynamic text is written with textContent.
 */

export const UI_CLIENT_JS = `(function () {
  'use strict';

  var DEFAULTS = {
    v: 2, minRes: null, maxRes: null, includeUnknownRes: true,
    maxSizeGB: null, includeUnknownSize: true, excludeQualities: [],
    subtitleMode: 'all',
    subtitleLangs: [], includeUnknownSubtitleLang: true, sortBy: 'default',
    backends: ['sa7', 'nuvio', 'vega']
  };
  var QUALITY_OPTIONS = ['cam', 'hdtc', 'hdts', 'ts', 'telesync', 'hdcam', 'camrip', 'workprint', 'wp'];
  var QUALITY_LABELS = {
    cam: 'CAM', hdtc: 'HDTC', hdts: 'HDTS', ts: 'TS / Telesync', telesync: 'Telesync',
    hdcam: 'HDCAM', camrip: 'CAMRip', workprint: 'Workprint', wp: 'WP'
  };
  var FLEETS = ['sa7', 'nuvio', 'vega'];
  var SORT_OPTIONS = ['default', 'resolution-desc', 'resolution-asc', 'size-desc', 'size-asc'];
  var SORT_LABELS = {
    'default': 'Default (best match)',
    'resolution-desc': 'Resolution: high to low',
    'resolution-asc': 'Resolution: low to high',
    'size-desc': 'File size: large to small',
    'size-asc': 'File size: small to large'
  };
  var TABS = ['overview', 'sources', 'filters', 'install', 'providers'];
  var META = {
    overview: ['Overview', 'Three fleets, one stream gateway.'],
    sources: ['Sources', 'Choose which provider fleets answer stream requests.'],
    filters: ['Filters', 'Filters remove streams. Defaults keep everything.'],
    install: ['Install', 'Your choices are encoded in this link.'],
    providers: ['Working providers', 'Providers that returned at least one stream in the recorded provider stats.']
  };
  var STORAGE_KEY = 'unified-streams.config.v2';
  var CATALOG_TTL = 15000;
  var STATUS_LABELS = { working: 'Working', degraded: 'Degraded', offline: 'Offline', unknown: 'Unknown' };
  var STATUS_CLASS = { working: 'ok', degraded: 'warn', offline: 'bad', unknown: '' };

  function byId(id) { return document.getElementById(id); }
  function all(selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); }
  function setText(id, value) { var node = byId(id); if (node) node.textContent = String(value); }
  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function readBootstrap() {
    var node = byId('us-bootstrap');
    if (!node) return { baseUrl: '', version: '', adminEnabled: false, configSource: 'default', config: {} };
    try {
      var value = JSON.parse(node.textContent || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (error) {
      return { baseUrl: '', version: '', adminEnabled: false, configSource: 'default', config: {} };
    }
  }

  function readStorage() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) {
      return null;
    }
  }

  function normalize(value) {
    var source = value && typeof value === 'object' ? value : {};
    var config = {};
    var keys = Object.keys(DEFAULTS);
    for (var i = 0; i < keys.length; i += 1) {
      var key = keys[i];
      config[key] = source[key] === undefined ? DEFAULTS[key] : source[key];
    }
    config.v = 2;
    config.minRes = config.minRes === null || config.minRes === '' ? null : Number(config.minRes);
    config.maxRes = config.maxRes === null || config.maxRes === '' ? null : Number(config.maxRes);
    if (!Number.isFinite(config.minRes)) config.minRes = null;
    if (!Number.isFinite(config.maxRes)) config.maxRes = null;
    if (config.minRes !== null && (!Number.isInteger(config.minRes) || config.minRes < 240 || config.minRes > 4320)) config.minRes = null;
    if (config.maxRes !== null && (!Number.isInteger(config.maxRes) || config.maxRes < 240 || config.maxRes > 4320)) config.maxRes = null;
    if (config.minRes !== null && config.maxRes !== null && config.minRes > config.maxRes) {
      config.minRes = null;
      config.maxRes = null;
    }
    config.maxSizeGB = config.maxSizeGB === null || config.maxSizeGB === '' ? null : Number(config.maxSizeGB);
    if (!Number.isFinite(config.maxSizeGB) || config.maxSizeGB < 0.1 || config.maxSizeGB > 1024) config.maxSizeGB = null;
    config.includeUnknownRes = config.includeUnknownRes !== false;
    config.includeUnknownSize = config.includeUnknownSize !== false;
    config.includeUnknownSubtitleLang = config.includeUnknownSubtitleLang !== false;
    if (SORT_OPTIONS.indexOf(config.sortBy) === -1) config.sortBy = 'default';
    if (config.subtitleMode !== 'none' && config.subtitleMode !== 'languages') config.subtitleMode = 'all';
    var seen = {};
    var langs = [];
    if (Array.isArray(config.subtitleLangs)) {
      for (var j = 0; j < config.subtitleLangs.length && langs.length < 20; j += 1) {
        var lang = String(config.subtitleLangs[j] || '').trim().toLowerCase().slice(0, 20);
        if (lang && !seen[lang]) { seen[lang] = true; langs.push(lang); }
      }
    }
    config.subtitleLangs = langs;
    var qualities = [];
    if (Array.isArray(config.excludeQualities)) {
      for (var q = 0; q < config.excludeQualities.length && qualities.length < 9; q += 1) {
        var tag = String(config.excludeQualities[q] || '').trim().toLowerCase();
        if (QUALITY_OPTIONS.indexOf(tag) !== -1 && qualities.indexOf(tag) === -1) qualities.push(tag);
      }
    }
    config.excludeQualities = qualities;
    var backends = [];
    if (Array.isArray(config.backends)) {
      for (var k = 0; k < FLEETS.length; k += 1) {
        if (config.backends.indexOf(FLEETS[k]) !== -1) backends.push(FLEETS[k]);
      }
    }
    config.backends = backends.length > 0 ? backends : FLEETS.slice();
    return config;
  }

  function issues(config) {
    var result = [];
    if (config.minRes !== null && config.maxRes !== null && config.minRes > config.maxRes) {
      result.push('Minimum resolution cannot be higher than maximum resolution.');
    }
    if (config.maxSizeGB !== null && (config.maxSizeGB < 0.1 || config.maxSizeGB > 1024)) {
      result.push('Maximum file size must be between 0.1 and 1024 GB.');
    }
    if (config.backends.length === 0) result.push('Select at least one provider fleet.');
    if (config.subtitleMode === 'languages' && config.subtitleLangs.length === 0) {
      result.push('Add at least one subtitle language or switch to All tracks.');
    }
    return result;
  }

  function activeCount(config) {
    var count = 0;
    if (config.minRes !== null || config.maxRes !== null) count += 1;
    if (config.maxSizeGB !== null) count += 1;
    if (config.excludeQualities && config.excludeQualities.length > 0) count += 1;
    if (config.subtitleMode !== 'all' || config.subtitleLangs.length > 0) count += 1;
    return count;
  }

  function resolutionLabel(value) {
    if (value === null) return 'Any';
    return value + 'p';
  }

  function summaryItems(config) {
    var resolution = config.minRes === null && config.maxRes === null
      ? 'Any resolution'
      : config.minRes !== null && config.maxRes === null
        ? resolutionLabel(config.minRes) + ' and above'
        : config.maxRes !== null && config.minRes === null
          ? resolutionLabel(config.maxRes) + ' and below'
          : config.minRes === config.maxRes
            ? resolutionLabel(config.minRes) + ' only'
            : resolutionLabel(config.minRes) + ' to ' + resolutionLabel(config.maxRes);
    var subtitles = config.subtitleMode === 'none'
      ? 'None'
      : config.subtitleLangs.length === 0
        ? 'All tracks retained'
        : config.subtitleLangs.join(', ');
    var qualities = config.excludeQualities && config.excludeQualities.length > 0
      ? 'Hide ' + config.excludeQualities.map(function (tag) { return QUALITY_LABELS[tag] || tag; }).join(', ')
      : 'All sources';
    return [
      { label: 'Fleets', value: config.backends.join(', ') },
      { label: 'Resolution', value: resolution },
      { label: 'File size', value: config.maxSizeGB === null ? 'No limit' : 'Up to ' + config.maxSizeGB + ' GB' },
      { label: 'Source quality', value: qualities },
      { label: 'Order', value: SORT_LABELS[config.sortBy] || SORT_LABELS['default'] },
      { label: 'Subtitles', value: subtitles }
    ];
  }

  function base64UrlJson(value) {
    var bytes = new TextEncoder().encode(JSON.stringify(value));
    var binary = '';
    for (var i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  }

  function manifestUrl(config, baseUrl) {
    return baseUrl + '/' + base64UrlJson(config) + '/manifest.json';
  }

  function stremioUrl(url) {
    return url.replace(/^https?:\\/\\//, 'stremio://');
  }

  var boot = readBootstrap();
  var stored = readStorage();
  var fromUrl = boot.configSource === 'url';
  var state = {
    tab: 'overview',
    theme: boot.theme === 'light' ? 'light' : 'dark',
    config: normalize(fromUrl ? boot.config : (stored || boot.config)),
    configSource: fromUrl ? 'url' : (stored ? 'storage' : 'default'),
    manifest: '',
    catalog: { status: 'idle', fleets: [], query: '', error: null, fetchedAt: 0, controller: null },
    health: { status: 'idle', data: null, error: null, fetchedAt: 0, controller: null },
    dialogTrigger: null
  };

  var saveTimer = null;
  var providersTimer = null;
  function saveConfig() {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(function () {
      try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config)); } catch (error) { /* storage is optional */ }
    }, 150);
  }

  function setCookie(name, value) {
    var secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = name + '=' + encodeURIComponent(value) + '; Path=/; Max-Age=31536000; SameSite=Lax' + secure;
  }

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f6fa' : '#101114');
    setCookie('us_theme', theme);
    all('[data-action="theme"]').forEach(function (button) {
      var next = theme === 'dark' ? 'light' : 'dark';
      button.setAttribute('aria-label', 'Switch to ' + next + ' theme');
      button.setAttribute('title', 'Switch to ' + next + ' theme');
      button.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
    });
  }

  function applySidebar(mode) {
    var layout = document.querySelector('.app-layout');
    if (layout) layout.setAttribute('data-sidebar', mode);
    setCookie('us_sidebar', mode);
    all('[data-action="collapse"]').forEach(function (button) {
      button.setAttribute('aria-expanded', mode === 'expanded' ? 'true' : 'false');
    });
  }

  function setSwitch(node, on) {
    if (node) node.setAttribute('aria-checked', on ? 'true' : 'false');
  }

  function fillSelect(id, value, customSuffix) {
    var node = byId(id);
    if (!node) return;
    var desired = value === null || value === undefined ? '' : String(value);
    var found = false;
    var custom = null;
    for (var i = 0; i < node.options.length; i += 1) {
      var option = node.options[i];
      if (option.value === desired) found = true;
      if (option.getAttribute && option.getAttribute('data-custom-option') === 'true') {
        if (custom === null) custom = option;
        else if (typeof option.remove === 'function') option.remove();
      }
    }
    if (!found && desired !== '') {
      if (custom === null) {
        custom = document.createElement('option');
        custom.setAttribute('data-custom-option', 'true');
        node.appendChild(custom);
      }
      custom.value = desired;
      custom.textContent = desired + (customSuffix || '');
      found = true;
    } else if (custom !== null && custom.value !== desired && typeof custom.remove === 'function') {
      custom.remove();
    }
    node.value = found ? desired : '';
  }

  function renderChips() {
    var host = byId('language-chips');
    if (!host) return;
    host.replaceChildren();
    state.config.subtitleLangs.forEach(function (lang) {
      var chip = document.createElement('span');
      chip.className = 'chip chip-accent';
      var label = document.createTextNode(lang + ' ');
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-ghost';
      remove.setAttribute('data-action', 'remove-lang');
      remove.setAttribute('data-lang', lang);
      remove.setAttribute('aria-label', 'Remove ' + lang);
      remove.textContent = '×';
      chip.appendChild(label);
      chip.appendChild(remove);
      host.appendChild(chip);
    });
  }

  function renderSummary(host, items) {
    if (!host) return;
    host.replaceChildren();
    items.forEach(function (item) {
      var li = document.createElement('li');
      var strong = document.createElement('strong');
      strong.textContent = item.label + ': ';
      li.appendChild(strong);
      li.appendChild(document.createTextNode(item.value));
      host.appendChild(li);
    });
  }

  function readNumber(id) {
    var node = byId(id);
    if (!node || node.value === '') return null;
    var value = Number(node.value);
    return Number.isFinite(value) ? value : null;
  }

  function syncControls() {
    var config = state.config;
    fillSelect('minRes', config.minRes, 'p');
    fillSelect('maxRes', config.maxRes, 'p');
    if (byId('maxSizeGB')) byId('maxSizeGB').value = config.maxSizeGB === null ? '' : String(config.maxSizeGB);
    if (byId('sortBy')) byId('sortBy').value = config.sortBy;
    if (byId('subtitleLangs')) byId('subtitleLangs').value = '';
    setSwitch(byId('includeUnknownRes'), config.includeUnknownRes);
    setSwitch(byId('includeUnknownSize'), config.includeUnknownSize);
    setSwitch(byId('includeUnknownSubtitleLang'), config.includeUnknownSubtitleLang);
    all('[name="subtitle-mode"]').forEach(function (radio) {
      radio.checked = radio.value === config.subtitleMode;
    });
    FLEETS.forEach(function (fleet) {
      setSwitch(byId('fleet-switch-' + fleet), config.backends.indexOf(fleet) !== -1);
    });
    var editor = byId('language-editor');
    if (editor) editor.hidden = config.subtitleMode !== 'languages';
    var unknownRes = byId('includeUnknownRes');
    if (unknownRes) unknownRes.disabled = config.minRes === null && config.maxRes === null;
    var unknownSize = byId('includeUnknownSize');
    if (unknownSize) unknownSize.disabled = config.maxSizeGB === null;
    var unknownLang = byId('includeUnknownSubtitleLang');
    if (unknownLang) unknownLang.disabled = config.subtitleMode !== 'languages' || config.subtitleLangs.length === 0;
    renderChips();
    var activePreset = config.minRes === null && config.maxRes === null ? 'any'
      : config.minRes === 720 && config.maxRes === null ? '720'
        : config.minRes === 1080 && config.maxRes === null ? '1080'
          : config.minRes === 2160 && config.maxRes === 2160 ? '2160' : 'custom';
    all('[data-preset]').forEach(function (button) {
      var active = button.getAttribute('data-preset') === activePreset;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    all('[data-quality]').forEach(function (button) {
      var active = config.excludeQualities.indexOf(button.getAttribute('data-quality')) !== -1;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderDerived() {
    var config = state.config;
    var problems = issues(config);
    var url = problems.length === 0 ? manifestUrl(config, boot.baseUrl || '') : '';
    state.manifest = url;

    var items = summaryItems(config);
    renderSummary(byId('config-summary'), items);
    renderSummary(byId('active-filters'), items);
    renderSummary(byId('install-summary'), items);
    all('[data-filter-count]').forEach(function (node) { node.textContent = String(activeCount(config)); });
    all('[data-source-count]').forEach(function (node) { node.textContent = config.backends.length + '/3'; });

    var fields = all('[data-manifest-field]');
    fields.forEach(function (field) { if (field) field.value = url; });
    all('[data-manifest-link]').forEach(function (link) {
      if (url) link.setAttribute('href', url); else link.removeAttribute('href');
      link.setAttribute('aria-disabled', url ? 'false' : 'true');
    });
    all('[data-action="install"], [data-action="install-dialog"], [data-action="copy"], [data-action="dialog-install"], [data-action="dialog-copy"]').forEach(function (button) {
      button.disabled = !url;
    });

    var readiness = problems.length === 0 ? 'Ready for Stremio' : 'Fix ' + problems.length + ' issue' + (problems.length === 1 ? '' : 's');
    setText('install-readiness', readiness);
    setText('dialog-readiness', readiness);
    var readinessBadge = byId('dialog-readiness');
    if (readinessBadge) readinessBadge.className = 'badge ' + (problems.length === 0 ? 'tint-ok' : 'tint-bad');
    setText('kpi-ready', readiness);
    setText('kpi-filters', activeCount(config) + ' active');
    setText('kpi-fleets-hint', config.backends.map(function (fleet) { return fleet.toUpperCase(); }).join(', '));

    var alert = byId('install-alert');
    if (alert) {
      alert.replaceChildren();
      if (problems.length > 0) {
        alert.hidden = false;
        var title = document.createElement('strong');
        title.textContent = 'Fix these before installing';
        alert.appendChild(title);
        var list = document.createElement('ul');
        problems.forEach(function (problem) {
          var li = document.createElement('li');
          li.textContent = problem;
          list.appendChild(li);
        });
        alert.appendChild(list);
      } else {
        alert.hidden = true;
      }
    }
    setText('url-note', url.length > 2000 ? 'This link is longer than 2000 characters. Some apps may limit URL length.' : '');
    renderChips();
    applyPresetState();
  }

  function applyPresetState() {
    var config = state.config;
    var active = config.minRes === null && config.maxRes === null ? 'any'
      : config.minRes === 720 && config.maxRes === null ? '720'
        : config.minRes === 1080 && config.maxRes === null ? '1080'
          : config.minRes === 2160 && config.maxRes === 2160 ? '2160' : 'custom';
    all('[data-preset]').forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-preset') === active ? 'true' : 'false');
    });
  }

  function readForm() {
    var config = state.config;
    config.minRes = readNumber('minRes');
    config.maxRes = readNumber('maxRes');
    config.maxSizeGB = readNumber('maxSizeGB');
    updateDerivedOnly();
  }

  function markEdited() {
    var banner = byId('config-source-banner');
    if (banner) banner.hidden = true;
    if (state.configSource !== 'storage') {
      state.configSource = 'storage';
      setText('current-source', 'Saved in this browser');
    }
    saveConfig();
  }

  function updateDerivedOnly() {
    var unknownRes = byId('includeUnknownRes');
    if (unknownRes) unknownRes.disabled = state.config.minRes === null && state.config.maxRes === null;
    var unknownSize = byId('includeUnknownSize');
    if (unknownSize) unknownSize.disabled = state.config.maxSizeGB === null;
    var unknownLang = byId('includeUnknownSubtitleLang');
    if (unknownLang) unknownLang.disabled = state.config.subtitleMode !== 'languages' || state.config.subtitleLangs.length === 0;
    renderDerived();
    markEdited();
  }

  function closeTips() {
    all('.help-wrap.is-open').forEach(function (wrap) {
      wrap.classList.remove('is-open');
      var button = wrap.querySelector('.help');
      if (button) button.setAttribute('aria-expanded', 'false');
    });
  }

  function closeDrawer() {
    var layout = document.querySelector('.app-layout');
    if (layout) layout.removeAttribute('data-nav-open');
    all('[data-action="open-drawer"]').forEach(function (button) {
      button.setAttribute('aria-expanded', 'false');
    });
  }

  function setTab(tab, push) {
    if (TABS.indexOf(tab) === -1) tab = 'overview';
    state.tab = tab;
    all('[data-panel]').forEach(function (panel) { panel.hidden = panel.getAttribute('data-panel') !== tab; });
    all('[data-tab]').forEach(function (link) {
      if (link.getAttribute('data-tab') === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    setText('page-title', META[tab][0]);
    setText('page-subtitle', META[tab][1]);
    document.title = 'Unified Streams - ' + META[tab][0];
    if (tab === 'sources') loadCatalog(false);
    if (tab === 'overview' || tab === 'sources') fetchHealth(false);
    if (tab === 'providers') {
      fetchHealth(true);
      if (!providersTimer) providersTimer = setInterval(function () { fetchHealth(true); }, 15000);
    } else if (providersTimer) {
      clearInterval(providersTimer);
      providersTimer = null;
    }
    renderDerived();
    if (push) history.pushState(null, '', '#' + tab);
  }

  function tabFromLocation() {
    var hash = window.location.hash.replace(/^#/, '');
    if (TABS.indexOf(hash) !== -1) return hash;
    return TABS.indexOf(boot.initialTab) !== -1 ? boot.initialTab : 'overview';
  }

  function openInstall(trigger) {
    var dialog = byId('install-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') return;
    state.dialogTrigger = trigger || null;
    renderDerived();
    dialog.showModal();
    var focusTarget = dialog.querySelector('[data-action="close-dialog"]');
    if (focusTarget) focusTarget.focus();
  }

  function closeInstall() {
    var dialog = byId('install-dialog');
    if (dialog && dialog.open) dialog.close();
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(area);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  function showStatus(id, message, isError) {
    var node = byId(id);
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('is-error', Boolean(isError));
    if (!isError && message) {
      window.setTimeout(function () { if (node.textContent === message) node.textContent = ''; }, 4000);
    }
  }

  function setBadge(id, word) {
    var node = byId(id);
    if (!node) return;
    node.className = 'badge ' + (STATUS_CLASS[word] || '');
    node.replaceChildren();
    var dot = document.createElement('span');
    dot.className = 'badge-dot';
    dot.setAttribute('aria-hidden', 'true');
    var label = document.createElement('span');
    label.textContent = STATUS_LABELS[word] || 'Unknown';
    node.appendChild(dot);
    node.appendChild(label);
  }

  function fetchHealth(force) {
    if (state.health.controller) state.health.controller.abort();
    if (!force && Date.now() - state.health.fetchedAt < 30000 && state.health.data) return;
    var controller = new AbortController();
    state.health.controller = controller;
    state.health.status = 'loading';
    var healthTimer = setTimeout(function () { controller.abort(); }, 10000);
    fetch('api/healthz', { cache: 'no-store', signal: controller.signal })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        clearTimeout(healthTimer);
        if (controller !== state.health.controller) return;
        state.health.data = data;
        state.health.status = 'ready';
        state.health.error = null;
        state.health.fetchedAt = Date.now();
        renderHealth();
      })
      .catch(function (error) {
        clearTimeout(healthTimer);
        if (controller !== state.health.controller) return;
        if (error && error.name === 'AbortError') {
          state.health.status = state.health.data ? 'ready' : 'error';
          if (!state.health.data) state.health.error = 'Live status unavailable';
          renderHealth();
          return;
        }
        state.health.status = 'error';
        state.health.error = 'Live status unavailable';
        renderHealth();
      });
  }

  function overall(data) {
    if (!data || typeof data.status !== 'string') return 'unknown';
    if (data.status === 'ok') return 'working';
    if (data.status === 'degraded') return 'degraded';
    if (data.status === 'error') return 'offline';
    return 'unknown';
  }

  function componentStatus(name) {
    var data = state.health.data;
    if (!data || !Array.isArray(data.components)) return 'unknown';
    for (var i = 0; i < data.components.length; i += 1) {
      if (data.components[i].name === name) {
        var status = data.components[i].status;
        if (status === 'ok') return 'working';
        if (status === 'degraded') return 'degraded';
        if (status === 'error') return 'offline';
        return 'unknown';
      }
    }
    return 'unknown';
  }

  function renderHealth() {
    var data = state.health.data;
    var word = state.health.status === 'error' ? 'unknown' : overall(data);
    setBadge('health-pill', word);
    setBadge('overview-status', word);
    var stale = state.health.status === 'error';
    setText('overview-checked', stale
      ? (data && data.checkedAt ? 'Live status unavailable. Last check ' + formatTime(data.checkedAt) : 'Live status unavailable. Your install link still works.')
      : (data && data.checkedAt ? 'Checked ' + formatTime(data.checkedAt) : 'Checking health...'));
    setText('overview-version', data ? (data.version || '') + (data.policyVersion ? ' · policy ' + data.policyVersion : '') : '');

    var online = 0;
    FLEETS.forEach(function (fleet) {
      var fleetWord = componentStatus(fleet);
      if (fleetWord === 'working' || fleetWord === 'degraded') online += 1;
      var node = document.querySelector('[data-fleet-status="' + fleet + '"]');
      if (node) {
        node.className = 'badge ' + (STATUS_CLASS[fleetWord] || '');
        node.textContent = STATUS_LABELS[fleetWord];
      }
      var latency = document.querySelector('[data-fleet-latency="' + fleet + '"]');
      if (latency && data && data.components) {
        for (var i = 0; i < data.components.length; i += 1) {
          if (data.components[i].name === fleet && typeof data.components[i].latencyMs === 'number') {
            latency.textContent = data.components[i].latencyMs + ' ms';
          }
        }
      }
      var snapshot = document.querySelector('[data-fleet-snapshot="' + fleet + '"]');
      if (snapshot && data && data.fleets && data.fleets[fleet] && data.fleets[fleet].snapshot) {
        var sha = data.fleets[fleet].snapshot.sha || data.fleets[fleet].snapshot.hash;
        if (sha) snapshot.textContent = String(sha).slice(0, 12);
      }
      var updaterNode = document.querySelector('[data-fleet-updater="' + fleet + '"]');
      var updater = data && data.updater ? data.updater[fleet] : null;
      if (updaterNode && updater) {
        updaterNode.textContent = 'Updater: ' + (updater.refreshing ? 'refreshing' : updater.lastError ? 'error' : updater.sha ? 'synced' : 'idle');
      }
    });
    setText('kpi-fleets', online + '/3');
    var providers = data && data.providers && typeof data.providers.total === 'number' ? data.providers.total : null;
    setText('kpi-providers', providers === null ? 'Unavailable' : String(providers));
    setText('kpi-providers-hint', providers === null ? 'Health data unavailable' : 'reporting');
    renderProviders(data, state.health.status === 'error');
  }

  function escHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>\\x22\\x27]/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function isWorkingProvider(stat) {
    if (!stat) return false;
    if (String(stat.state || 'closed') === 'open') return false;
    var ok = Number(stat.ok) || 0;
    var empty = Number(stat.empty) || 0;
    var responded = Number.isFinite(Number(stat.responded)) ? Number(stat.responded) : ok - empty;
    return responded > 0;
  }

  function renderProviders(data, unavailable) {
    var list = byId('providers-list');
    if (!list) return;
    if (unavailable) {
      setText('providers-count', 'Unavailable');
      list.innerHTML = '<p class="card-note">Live provider status unavailable. Your install link still works.</p>';
      setText('providers-updated', 'Live status unavailable');
      return;
    }
    var stats = data && data.providers && Array.isArray(data.providers.stats) ? data.providers.stats : [];
    var seen = {};
    var names = [];
    stats.forEach(function (stat) {
      if (!isWorkingProvider(stat)) return;
      var id = String(stat.id || '').trim();
      if (!id) return;
      var key = id.toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(seen, key)) {
        seen[key] = id;
        names.push(id);
      }
    });
    names.sort(function (a, b) { return a.localeCompare(b); });
    setText('providers-count', names.length + (names.length === 1 ? ' provider' : ' providers'));
    list.innerHTML = names.length === 0
      ? '<p class="card-note">No working providers observed yet. Play something in Stremio to populate this list.</p>'
      : names.map(function (name) { return '<span class="chip">' + escHtml(name) + '</span>'; }).join('');
    var checkedAt = data && data.checkedAt ? new Date(data.checkedAt) : new Date();
    setText('providers-updated', 'Checked ' + checkedAt.toLocaleTimeString() + ' · refreshes every 15 seconds');
  }

  function formatTime(value) {
    try { return new Date(value).toLocaleTimeString(); } catch (error) { return String(value); }
  }

  function catalogUrlMatches(fleet, entry) {
    var query = state.catalog.query.trim().toLowerCase();
    if (!query) return true;
    return [fleet.fleet, entry.name, entry.id].concat(entry.types).some(function (value) {
      return String(value).toLowerCase().indexOf(query) !== -1;
    });
  }

  function renderCatalog() {
    var host = byId('catalog-results');
    if (!host) return;
    host.replaceChildren();
    var catalog = state.catalog;
    if (catalog.status === 'loading') {
      setText('catalog-count', '');
      for (var i = 0; i < 3; i += 1) {
        var line = document.createElement('div');
        line.className = 'skeleton skeleton-row';
        line.setAttribute('aria-hidden', 'true');
        host.appendChild(line);
      }
      host.setAttribute('aria-busy', 'true');
      return;
    }
    host.removeAttribute('aria-busy');
    if (catalog.status === 'error') {
      setText('catalog-count', '');
      var alert = document.createElement('div');
      alert.className = 'alert';
      alert.setAttribute('role', 'alert');
      alert.textContent = 'Provider catalog unavailable. Fleet health and install are unaffected.';
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-sm';
      retry.setAttribute('data-action', 'catalog-retry');
      retry.textContent = 'Retry';
      alert.appendChild(retry);
      host.appendChild(alert);
      return;
    }
    var visible = 0;
    catalog.fleets.forEach(function (fleet) {
      if (!fleet.ok) {
        var fleetError = document.createElement('div');
        fleetError.className = 'alert';
        fleetError.setAttribute('role', 'alert');
        fleetError.textContent = fleet.fleet.toUpperCase() + ': ' + (fleet.error || 'unavailable');
        host.appendChild(fleetError);
      }
      var matched = fleet.providers.filter(function (entry) { return catalogUrlMatches(fleet, entry); });
      if (matched.length === 0) return;
      visible += matched.length;
      var header = document.createElement('div');
      header.className = 'group-header';
      header.textContent = fleet.fleet.toUpperCase();
      var count = document.createElement('span');
      count.className = 'group-count';
      count.textContent = matched.length + ' of ' + fleet.providers.length;
      header.appendChild(count);
      host.appendChild(header);
      var groups = { Movies: [], Series: [], Anime: [], Other: [] };
      matched.forEach(function (entry) {
        var types = entry.types.map(function (type) { return type.toLowerCase(); });
        var group = types.indexOf('anime') !== -1 ? 'Anime'
          : types.indexOf('movie') !== -1 ? 'Movies'
            : (types.indexOf('series') !== -1 || types.indexOf('tv') !== -1 || types.indexOf('show') !== -1) ? 'Series' : 'Other';
        groups[group].push(entry);
      });
      Object.keys(groups).forEach(function (name) {
        if (groups[name].length === 0) return;
        var label = document.createElement('div');
        label.className = 'group-header';
        label.textContent = name;
        host.appendChild(label);
        groups[name].forEach(function (entry) {
          var row = document.createElement('div');
          row.className = 'provider-row';
          row.setAttribute('data-fleet', fleet.fleet);
          row.setAttribute('data-provider-id', entry.id);
          var dot = document.createElement('span');
          dot.className = 'check-dot' + (entry.enabled ? '' : ' off');
          dot.setAttribute('aria-hidden', 'true');
          var nameNode = document.createElement('span');
          nameNode.className = 'provider-name';
          nameNode.textContent = entry.name;
          var idNode = document.createElement('span');
          idNode.className = 'provider-id mono';
          idNode.textContent = entry.id;
          var chips = document.createElement('span');
          chips.className = 'provider-chips';
          var chipsToShow = [];
          if (entry.loaded) chipsToShow.push({ text: 'Loaded', lead: false });
          if (!entry.enabled) chipsToShow.push({ text: 'Disabled', lead: false });
          if (!entry.upstreamEnabled) chipsToShow.push({ text: 'Upstream off', lead: false });
          if (entry.missing) chipsToShow.push({ text: 'Missing', lead: false });
          if (entry.isNew) chipsToShow.push({ text: 'New', lead: true });
          if (entry.updated) chipsToShow.push({ text: 'Updated', lead: true });
          chipsToShow.slice(0, 3).forEach(function (chip) {
            var node = document.createElement('span');
            node.className = 'chip' + (chip.lead ? ' chip-lead' : '');
            node.textContent = chip.text;
            chips.appendChild(node);
          });
          row.appendChild(dot);
          row.appendChild(nameNode);
          row.appendChild(idNode);
          row.appendChild(chips);
          host.appendChild(row);
        });
      });
    });
    if (visible === 0) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      var title = document.createElement('strong');
      title.textContent = catalog.query ? 'No providers match "' + catalog.query + '"' : 'No providers available';
      var note = document.createElement('p');
      note.textContent = catalog.query ? 'Try a different search term.' : 'The fleet did not report a catalog.';
      var clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn btn-sm';
      clear.setAttribute('data-action', 'catalog-clear');
      clear.textContent = 'Clear search';
      empty.appendChild(title);
      empty.appendChild(note);
      empty.appendChild(clear);
      host.appendChild(empty);
    }
    setText('catalog-count', catalog.status === 'ready' ? visible + ' shown' : '');
  }

  function loadCatalog(force) {
    if (state.catalog.controller) state.catalog.controller.abort();
    if (!force && state.catalog.status === 'ready' && Date.now() - state.catalog.fetchedAt < CATALOG_TTL) return;
    var controller = new AbortController();
    state.catalog.controller = controller;
    state.catalog.status = 'loading';
    renderCatalog();
    var catalogTimer = setTimeout(function () { controller.abort(); }, 10000);
    fetch('/api/providers/catalog', { cache: 'no-store', signal: controller.signal })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        clearTimeout(catalogTimer);
        if (controller !== state.catalog.controller) return;
        if (!data || data.ok === false || !Array.isArray(data.fleets)) throw new Error('bad catalog');
        state.catalog.status = 'ready';
        state.catalog.fleets = data.fleets;
        state.catalog.error = data.error || null;
        state.catalog.fetchedAt = Date.now();
        renderCatalog();
      })
      .catch(function (error) {
        clearTimeout(catalogTimer);
        if (controller !== state.catalog.controller) return;
        if (error && error.name === 'AbortError') {
          state.catalog.status = state.catalog.fleets && state.catalog.fleets.length ? 'ready' : 'error';
          if (state.catalog.status === 'error') state.catalog.error = 'unavailable';
          renderCatalog();
          return;
        }
        state.catalog.status = 'error';
        state.catalog.error = 'unavailable';
        renderCatalog();
      });
  }

  function addLanguage(value) {
    var parts = String(value || '').split(',');
    for (var i = 0; i < parts.length; i += 1) {
      var clean = parts[i].trim().toLowerCase().slice(0, 20);
      if (!clean || state.config.subtitleLangs.indexOf(clean) !== -1 || state.config.subtitleLangs.length >= 20) continue;
      state.config.subtitleLangs.push(clean);
    }
    var input = byId('subtitleLangs');
    if (input) input.value = '';
    updateDerivedOnly();
  }

  function applyPreset(preset) {
    var values = {
      any: [null, null],
      '720': [720, null],
      '1080': [1080, null],
      '2160': [2160, 2160]
    };
    if (preset === 'custom') { applyPresetState(); return; }
    var pair = values[preset];
    if (!pair) return;
    state.config.minRes = pair[0];
    state.config.maxRes = pair[1];
    syncControls();
    updateDerivedOnly();
  }

  function resetFilters() {
    state.config.minRes = null;
    state.config.maxRes = null;
    state.config.maxSizeGB = null;
    state.config.excludeQualities = [];
    state.config.includeUnknownRes = true;
    state.config.includeUnknownSize = true;
    state.config.subtitleMode = 'all';
    state.config.subtitleLangs = [];
    state.config.includeUnknownSubtitleLang = true;
    state.config.sortBy = 'default';
    syncControls();
    updateDerivedOnly();
  }

  function resetAll() {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (error) { /* storage is optional */ }
    state.config = normalize({});
    state.configSource = 'default';
    if (byId('config-source-banner')) byId('config-source-banner').hidden = true;
    setText('current-source', 'Defaults');
    syncControls();
    renderDerived();
    showStatus('install-status', 'All settings restored to defaults.');
    showStatus('overview-install-status', 'All settings restored to defaults.');
  }

  function bindEvents() {
    document.addEventListener('click', function (event) {
      var trigger = event.target.closest('[data-action]');
      if (!trigger) return;
      var action = trigger.getAttribute('data-action');
      if (action === 'nav') {
        event.preventDefault();
        var tab = trigger.getAttribute('data-tab');
        closeDrawer();
        setTab(tab, true);
      } else if (action === 'open-drawer') {
        var drawerLayout = document.querySelector('.app-layout');
        if (drawerLayout) {
          var isOpen = drawerLayout.getAttribute('data-nav-open') === 'true';
          if (isOpen) closeDrawer();
          else {
            drawerLayout.setAttribute('data-nav-open', 'true');
            trigger.setAttribute('aria-expanded', 'true');
          }
        }
      } else if (action === 'tip') {
        var wrap = trigger.closest ? trigger.closest('.help-wrap') : null;
        var open = wrap && !wrap.classList.contains('is-open');
        closeTips();
        if (open) {
          wrap.classList.add('is-open');
          trigger.setAttribute('aria-expanded', 'true');
        }
      } else if (action === 'theme') {
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      } else if (action === 'collapse') {
        var layout = document.querySelector('.app-layout');
        var mode = layout && layout.getAttribute('data-sidebar') === 'collapsed' ? 'expanded' : 'collapsed';
        applySidebar(mode);
      } else if (action === 'switch') {
        var key = trigger.getAttribute('data-config');
        var next = trigger.getAttribute('aria-checked') !== 'true';
        setSwitch(trigger, next);
        if (key === 'includeUnknownRes') state.config.includeUnknownRes = next;
        if (key === 'includeUnknownSize') state.config.includeUnknownSize = next;
        if (key === 'includeUnknownSubtitleLang') state.config.includeUnknownSubtitleLang = next;
        if (key && key.indexOf('fleet:') === 0) {
          var fleet = key.slice(6);
          var index = state.config.backends.indexOf(fleet);
          if (next && index === -1) state.config.backends.push(fleet);
          if (!next && index !== -1) state.config.backends.splice(index, 1);
          if (state.config.backends.length === 0) {
            state.config.backends.push(fleet);
            setSwitch(trigger, true);
            showStatus('fleet-note-' + fleet, 'At least one fleet must stay enabled.', true);
          } else {
            showStatus('fleet-note-' + fleet, '');
          }
          state.config.backends.sort(function (a, b) { return FLEETS.indexOf(a) - FLEETS.indexOf(b); });
        }
        updateDerivedOnly();
      } else if (action === 'quality-toggle') {
        var tag = trigger.getAttribute('data-quality');
        var index = state.config.excludeQualities.indexOf(tag);
        if (index === -1) state.config.excludeQualities.push(tag);
        else state.config.excludeQualities.splice(index, 1);
        state.config.excludeQualities.sort(function (a, b) { return QUALITY_OPTIONS.indexOf(a) - QUALITY_OPTIONS.indexOf(b); });
        syncControls();
        updateDerivedOnly();
      } else if (action === 'preset') {
        applyPreset(trigger.getAttribute('data-preset'));
      } else if (action === 'add-lang') {
        var lang = trigger.getAttribute('data-lang');
        if (!lang && byId('subtitleLangs')) lang = byId('subtitleLangs').value;
        addLanguage(lang);
      } else if (action === 'remove-lang') {
        var remove = trigger.getAttribute('data-lang');
        state.config.subtitleLangs = state.config.subtitleLangs.filter(function (item) { return item !== remove; });
        updateDerivedOnly();
      } else if (action === 'reset-filters') {
        resetFilters();
      } else if (action === 'reset-all') {
        resetAll();
      } else if (action === 'install-dialog') {
        openInstall(trigger);
      } else if (action === 'close-dialog') {
        closeInstall();
      } else if (action === 'install' || action === 'dialog-install') {
        if (!state.manifest) return;
        window.location.href = stremioUrl(state.manifest);
      } else if (action === 'copy' || action === 'dialog-copy') {
        if (!state.manifest) return;
        var label = trigger.textContent;
        trigger.setAttribute('aria-busy', 'true');
        copyText(state.manifest).then(function () {
          showStatus('install-status', 'Install link copied.');
          showStatus('dialog-status', 'Install link copied.');
          trigger.textContent = 'Copied';
          window.setTimeout(function () { trigger.textContent = label; }, 2000);
        }).catch(function () {
          showStatus('install-status', 'Copy failed. Select the link and copy it manually.', true);
          showStatus('dialog-status', 'Copy failed. Select the link and copy it manually.', true);
        }).then(function () {
          trigger.removeAttribute('aria-busy');
        });
      } else if (action === 'catalog-retry') {
        loadCatalog(true);
      } else if (action === 'providers-refresh') {
        fetchHealth(true);
      } else if (action === 'catalog-clear') {
        state.catalog.query = '';
        if (byId('catalog-search')) byId('catalog-search').value = '';
        renderCatalog();
      } else if (action === 'dismiss-banner') {
        if (byId('config-source-banner')) byId('config-source-banner').hidden = true;
      }
    });

    var sortSelect = byId('sortBy');
    if (sortSelect) sortSelect.addEventListener('change', function () {
      state.config.sortBy = SORT_OPTIONS.indexOf(sortSelect.value) === -1 ? 'default' : sortSelect.value;
      updateDerivedOnly();
    });
    ['minRes', 'maxRes', 'maxSizeGB'].forEach(function (id) {
      var node = byId(id);
      if (!node) return;
      node.addEventListener('input', readForm);
      node.addEventListener('change', readForm);
    });
    var langInput = byId('subtitleLangs');
    if (langInput) langInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        addLanguage(langInput.value);
      }
    });
    all('[name="subtitle-mode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        state.config.subtitleMode = radio.value;
        if (radio.value === 'all') state.config.subtitleLangs = [];
        var editor = byId('language-editor');
        if (editor) editor.hidden = radio.value !== 'languages';
        updateDerivedOnly();
      });
    });
    var search = byId('catalog-search');
    if (search) {
      var searchTimer = null;
      search.addEventListener('input', function () {
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(function () {
          state.catalog.query = search.value;
          renderCatalog();
        }, 150);
      });
    }
    var install = byId('install-dialog');
    if (install) install.addEventListener('close', function () {
      if (state.dialogTrigger && typeof state.dialogTrigger.focus === 'function') state.dialogTrigger.focus();
      state.dialogTrigger = null;
    });
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (target.closest && target.closest('.help-wrap')) return;
      closeTips();
      var layout = document.querySelector('.app-layout');
      if (layout && layout.getAttribute('data-nav-open') === 'true'
        && !(target.closest && (target.closest('.sidebar') || target.closest('[data-action="open-drawer"]')))) {
        closeDrawer();
      }
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        closeTips();
        closeDrawer();
      }
    });
    window.addEventListener('hashchange', function () { setTab(tabFromLocation(), false); });
    window.addEventListener('popstate', function () { setTab(tabFromLocation(), false); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        if (state.health.controller) state.health.controller.abort();
        return;
      }
      if (state.tab === 'overview' || state.tab === 'sources' || state.tab === 'providers') fetchHealth(false);
    });
    window.addEventListener('beforeunload', function () {
      if (state.catalog.controller) state.catalog.controller.abort();
    });
    var scrollTarget = document.querySelector('.topbar');
    if (scrollTarget) window.addEventListener('scroll', function () {
      scrollTarget.classList.toggle('is-scrolled', window.scrollY > 8);
    }, { passive: true });
  }

  function init() {
    applyTheme(state.theme);
    var layout = document.querySelector('.app-layout');
    if (layout) applySidebar(layout.getAttribute('data-sidebar') || 'expanded');
    if (fromUrl && stored) {
      var banner = byId('config-source-banner');
      if (banner && JSON.stringify(normalize(stored)) !== JSON.stringify(state.config)) banner.hidden = false;
    }
    setText('current-source', state.configSource === 'url' ? 'From this link' : state.configSource === 'storage' ? 'Saved in this browser' : 'Defaults');
    syncControls();
    bindEvents();
    var initial = tabFromLocation();
    if (window.location.hash !== '#' + initial) history.replaceState(null, '', '#' + initial);
    setTab(initial, false);
    renderDerived();
  }

  init();
})();
`;
