/**
 * Browser runtime for the dashboard. Served from /ui/app.js; no imports, no
 * framework, no inline handlers. All dynamic text is written with textContent.
 */

export const UI_CLIENT_JS = `(function () {
  'use strict';

  var DEFAULTS = {
    v: 2, minRes: null, maxRes: null, includeUnknownRes: true,
    maxSizeGB: null, includeUnknownSize: true, subtitleMode: 'all',
    subtitleLangs: [], includeUnknownSubtitleLang: true,
    backends: ['sa7', 'nuvio', 'vega']
  };
  var FLEETS = ['sa7', 'nuvio', 'vega'];
  var TABS = ['overview', 'sources', 'filters', 'install', 'status'];
  var META = {
    overview: ['Overview', 'Three fleets, one stream gateway.'],
    sources: ['Sources', 'Choose which provider fleets answer stream requests.'],
    filters: ['Filters', 'Filters remove streams. Defaults keep everything.'],
    install: ['Install', 'Your choices are encoded in this link.'],
    status: ['Status', 'Live health for fleets and providers.']
  };
  var STORAGE_KEY = 'unified-streams.config.v2';
  var CATALOG_TTL = 15000;
  var HEALTH_INTERVAL = 15000;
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
    if (config.minRes !== null && config.maxRes !== null && config.minRes > config.maxRes) {
      config.minRes = null;
      config.maxRes = null;
    }
    config.maxSizeGB = config.maxSizeGB === null || config.maxSizeGB === '' ? null : Number(config.maxSizeGB);
    if (!Number.isFinite(config.maxSizeGB) || config.maxSizeGB <= 0) config.maxSizeGB = null;
    config.includeUnknownRes = config.includeUnknownRes !== false;
    config.includeUnknownSize = config.includeUnknownSize !== false;
    config.includeUnknownSubtitleLang = config.includeUnknownSubtitleLang !== false;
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
    return [
      { label: 'Fleets', value: config.backends.join(', ') },
      { label: 'Resolution', value: resolution },
      { label: 'File size', value: config.maxSizeGB === null ? 'No limit' : 'Up to ' + config.maxSizeGB + ' GB' },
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
    statusTimer: null,
    sort: { key: 'component', dir: 'asc' },
    drawerTrigger: null,
    dialogTrigger: null
  };

  var saveTimer = null;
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

  function fillSelect(id, value) {
    var node = byId(id);
    if (!node) return;
    var desired = value === null || value === undefined ? '' : String(value);
    var found = false;
    for (var i = 0; i < node.options.length; i += 1) {
      if (node.options[i].value === desired) { found = true; break; }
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

  function statusWord(value) {
    var map = { ok: 'Working', degraded: 'Degraded', error: 'Offline' };
    return map[value] || 'Unknown';
  }

  function readNumber(id) {
    var node = byId(id);
    if (!node || node.value === '') return null;
    var value = Number(node.value);
    return Number.isFinite(value) ? value : null;
  }

  function syncControls() {
    var config = state.config;
    fillSelect('minRes', config.minRes);
    fillSelect('maxRes', config.maxRes);
    if (byId('maxSizeGB')) byId('maxSizeGB').value = config.maxSizeGB === null ? '' : String(config.maxSizeGB);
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
    setText('mobile-readiness', readiness + ' · ' + config.backends.length + ' fleets');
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
    var bar = byId('mobile-install-bar');
    if (bar) bar.hidden = tab === 'install';
    if (tab === 'sources') loadCatalog(false);
    if (tab === 'status') startStatus(); else stopStatus();
    if (tab === 'overview') fetchHealth(false);
    renderDerived();
    if (push) history.pushState(null, '', '#' + tab);
  }

  function tabFromLocation() {
    var hash = window.location.hash.replace(/^#/, '');
    if (TABS.indexOf(hash) !== -1) return hash;
    return TABS.indexOf(boot.initialTab) !== -1 ? boot.initialTab : 'overview';
  }

  function closeDrawer() {
    var drawer = byId('sidebar-drawer');
    if (drawer && drawer.open) drawer.close();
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
    fetch('/health', { cache: 'no-store', signal: controller.signal })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        if (controller !== state.health.controller) return;
        state.health.data = data;
        state.health.status = 'ready';
        state.health.error = null;
        state.health.fetchedAt = Date.now();
        renderHealth();
      })
      .catch(function (error) {
        if (error && error.name === 'AbortError') return;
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
    setBadge('overall-status', word);
    setBadge('status-overall', word);
    var stale = state.health.status === 'error';
    setText('overview-checked', stale
      ? (data && data.checkedAt ? 'Live status unavailable. Last check ' + formatTime(data.checkedAt) : 'Live status unavailable. Your install link still works.')
      : (data && data.checkedAt ? 'Checked ' + formatTime(data.checkedAt) : 'Checking health...'));
    setText('status-checked', stale
      ? (data && data.checkedAt ? 'Live status unavailable. Last check ' + formatTime(data.checkedAt) : 'Live status unavailable. Retry to load health data.')
      : (data && data.checkedAt ? 'Checked ' + formatTime(data.checkedAt) + ' · Auto-refresh every 15s' : 'Checking health...'));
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

    var quick = byId('quick-stats');
    if (quick) {
      quick.replaceChildren();
      if (!data) {
        var retry = document.createElement('span');
        retry.className = 'muted';
        retry.textContent = 'Unavailable. ';
        var link = document.createElement('button');
        link.type = 'button';
        link.className = 'btn-ghost';
        link.setAttribute('data-action', 'health-retry');
        link.textContent = 'Retry';
        quick.appendChild(retry);
        quick.appendChild(link);
      } else {
        var metrics = data.metrics || {};
        var hitRate = metrics.requests ? ((metrics.cacheHits || 0) / metrics.requests * 100).toFixed(1) + '%' : '0.0%';
        var heap = data.memory && data.memory.heapUsedBytes ? Math.round(data.memory.heapUsedBytes / 1048576) + ' MB' : '-';
        var stats = [
          ['Requests', metrics.requests || 0],
          ['Cache hit rate', hitRate],
          ['Empty results', metrics.emptyResults || 0],
          ['Uptime', formatDuration(data.uptimeSec || 0)],
          ['Memory', heap]
        ];
        stats.forEach(function (item) {
          var chip = document.createElement('span');
          chip.className = 'chip';
          chip.textContent = item[0] + ': ' + item[1];
          quick.appendChild(chip);
        });
      }
      quick.removeAttribute('aria-busy');
    }
    renderStatusView();
  }

  function formatTime(value) {
    try { return new Date(value).toLocaleTimeString(); } catch (error) { return String(value); }
  }

  function formatDuration(seconds) {
    var hours = Math.floor(seconds / 3600);
    var minutes = Math.floor((seconds % 3600) / 60);
    return hours + 'h ' + minutes + 'm';
  }

  function pct(value) {
    if (value === null || value === undefined || value === '') return '-';
    var number = Number(value);
    if (!Number.isFinite(number)) return '-';
    return (number <= 1 ? number * 100 : number).toFixed(1) + '%';
  }

  function renderStatusView() {
    var data = state.health.data;
    var summary = byId('status-summary');
    if (!data) {
      if (summary) {
        summary.replaceChildren();
        summary.removeAttribute('aria-busy');
        var unavailable = document.createElement('div');
        unavailable.className = 'alert';
        unavailable.setAttribute('role', 'alert');
        unavailable.textContent = 'Health data unavailable. Retry to load status.';
        summary.appendChild(unavailable);
      }
      setText('status-count', '');
      var emptyBody = byId('status-rows');
      if (emptyBody) emptyBody.replaceChildren();
      return;
    }
    if (summary) {
      summary.replaceChildren();
      summary.removeAttribute('aria-busy');
      var cards = [
        ['Overall', STATUS_LABELS[overall(data)]],
        ['Fleets working', 'x/3'],
        ['Providers reporting', String(data.providers ? data.providers.total || 0 : 0)],
        ['Requests', String((data.metrics && data.metrics.requests) || 0)],
        ['Cache hit rate', pct((data.metrics && data.metrics.requests) ? (data.metrics.cacheHits || 0) / data.metrics.requests : null)]
      ];
      cards.forEach(function (card, index) {
        var node = document.createElement('div');
        node.className = 'card kpi';
        var label = document.createElement('span');
        label.className = 'kpi-label';
        label.textContent = card[0];
        var value = document.createElement('strong');
        value.className = 'kpi-value';
        value.textContent = card[1];
        node.appendChild(label);
        node.appendChild(value);
        if (index === 1) {
          var online = 0;
          FLEETS.forEach(function (fleet) {
            var word = componentStatus(fleet);
            if (word === 'working' || word === 'degraded') online += 1;
          });
          value.textContent = online + '/3';
        }
        summary.appendChild(node);
      });
    }
    var components = byId('status-fleets');
    if (components && Array.isArray(data.components)) {
      components.replaceChildren();
      data.components.forEach(function (component) {
        var card = document.createElement('div');
        card.className = 'component';
        var head = document.createElement('div');
        head.className = 'component-head';
        var name = document.createElement('strong');
        name.className = 'component-name';
        name.textContent = component.displayName || component.name;
        var badge = document.createElement('span');
        badge.className = 'badge ' + (STATUS_CLASS[componentStatus(component.name)] || '');
        badge.textContent = statusWord(component.status);
        head.appendChild(name);
        head.appendChild(badge);
        var meta = document.createElement('div');
        meta.className = 'component-meta';
        [
          ['Latency', typeof component.latencyMs === 'number' ? component.latencyMs + ' ms' : '-'],
          ['Process', component.process && component.process.running ? 'Running' : 'Stopped'],
          ['Uptime', formatDuration((component.process && component.process.uptimeSec) || 0)],
          ['Snapshot', component.health && component.health.snapshot ? String(component.health.snapshot.sha || '').slice(0, 12) : '-']
        ].forEach(function (pair) {
          var item = document.createElement('span');
          var strong = document.createElement('strong');
          strong.textContent = pair[1];
          item.appendChild(document.createTextNode(pair[0] + ': '));
          item.appendChild(strong);
          meta.appendChild(item);
        });
        card.appendChild(head);
        card.appendChild(meta);
        if (component.error) {
          var error = document.createElement('p');
          error.className = 'error-line';
          error.textContent = String(component.error).slice(0, 200);
          card.appendChild(error);
        }
        components.appendChild(card);
      });
    }
    renderStatusTable();
  }

  function statusRows() {
    var data = state.health.data;
    if (!data || !data.providers || !Array.isArray(data.providers.stats)) return [];
    var query = (byId('status-search') && byId('status-search').value || '').trim().toLowerCase();
    var rows = data.providers.stats.filter(function (stat) {
      if (!query) return true;
      return [stat.component, stat.id, stat.state].some(function (value) {
        return String(value || '').toLowerCase().indexOf(query) !== -1;
      });
    });
    var key = state.sort.key;
    var direction = state.sort.dir === 'desc' ? -1 : 1;
    rows.sort(function (a, b) {
      var left = a[key];
      var right = b[key];
      if (typeof left === 'number' && typeof right === 'number') return (left - right) * direction;
      return String(left || '').localeCompare(String(right || '')) * direction;
    });
    return rows;
  }

  function renderStatusTable() {
    var body = byId('status-rows');
    if (!body) return;
    var rows = statusRows();
    body.replaceChildren();
    rows.forEach(function (row) {
      var tr = document.createElement('tr');
      [
        row.component, row.id, row.state, row.calls, row.ok, row.empty, row.errors,
        row.timeouts, pct(row.responseRate), pct(row.yieldRate), row.avgMs,
        String(row.lastError || '').slice(0, 200)
      ].forEach(function (value, index) {
        var td = document.createElement('td');
        td.textContent = value === null || value === undefined || value === '' ? '-' : String(value);
        if (index >= 3 && index <= 7) td.className = 'num';
        if (index === 11) td.className = 'error-cell';
        if (index === 1) td.className = 'mono';
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    setText('status-count', 'Showing ' + rows.length + ' provider' + (rows.length === 1 ? '' : 's'));
    all('[data-sort]').forEach(function (button) {
      var active = button.getAttribute('data-sort') === state.sort.key;
      var header = button.closest ? button.closest('th') : null;
      if (header) header.setAttribute('aria-sort', active ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    });
  }

  function startStatus() {
    stopStatus();
    fetchHealth(true);
    state.statusTimer = window.setInterval(function () {
      if (document.visibilityState === 'visible') fetchHealth(true);
    }, HEALTH_INTERVAL);
  }

  function stopStatus() {
    if (state.statusTimer !== null) {
      window.clearInterval(state.statusTimer);
      state.statusTimer = null;
    }
    if (state.health.controller) {
      state.health.controller.abort();
      state.health.controller = null;
    }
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
            : (types.indexOf('series') !== -1 || types.indexOf('tv') !== -1) ? 'Series' : 'Other';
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
    fetch('/api/providers/catalog', { cache: 'no-store', signal: controller.signal })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        if (controller !== state.catalog.controller) return;
        if (!data || !Array.isArray(data.fleets)) throw new Error('bad catalog');
        state.catalog.status = 'ready';
        state.catalog.fleets = data.fleets;
        state.catalog.error = data.error || null;
        state.catalog.fetchedAt = Date.now();
        renderCatalog();
      })
      .catch(function (error) {
        if (error && error.name === 'AbortError') return;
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
    state.config.includeUnknownRes = true;
    state.config.includeUnknownSize = true;
    state.config.subtitleMode = 'all';
    state.config.subtitleLangs = [];
    state.config.includeUnknownSubtitleLang = true;
    syncControls();
    updateDerivedOnly();
  }

  function resetAll() {
    state.config = normalize({});
    if (byId('config-source-banner')) byId('config-source-banner').hidden = true;
    syncControls();
    updateDerivedOnly();
    showStatus('install-status', 'All settings restored to defaults.');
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
      } else if (action === 'open-drawer') {
        var drawer = byId('sidebar-drawer');
        if (drawer && typeof drawer.showModal === 'function') {
          state.drawerTrigger = trigger;
          drawer.showModal();
          var closeButton = drawer.querySelector('[data-action="close-drawer"]');
          if (closeButton) closeButton.focus();
        }
      } else if (action === 'close-drawer') {
        closeDrawer();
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
      } else if (action === 'health-retry') {
        fetchHealth(true);
      } else if (action === 'catalog-retry') {
        loadCatalog(true);
      } else if (action === 'catalog-clear') {
        state.catalog.query = '';
        if (byId('catalog-search')) byId('catalog-search').value = '';
        renderCatalog();
      } else if (action === 'dismiss-banner') {
        if (byId('config-source-banner')) byId('config-source-banner').hidden = true;
      } else if (action === 'sort') {
        var key = trigger.getAttribute('data-sort');
        if (state.sort.key === key) state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
        else state.sort = { key: key, dir: 'asc' };
        renderStatusTable();
      }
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
    var statusSearch = byId('status-search');
    if (statusSearch) statusSearch.addEventListener('input', renderStatusTable);
    var drawer = byId('sidebar-drawer');
    if (drawer) drawer.addEventListener('close', function () {
      if (state.drawerTrigger && typeof state.drawerTrigger.focus === 'function') state.drawerTrigger.focus();
      state.drawerTrigger = null;
    });
    var install = byId('install-dialog');
    if (install) install.addEventListener('close', function () {
      if (state.dialogTrigger && typeof state.dialogTrigger.focus === 'function') state.dialogTrigger.focus();
      state.dialogTrigger = null;
    });
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (target.closest && target.closest('.help-wrap')) return;
      closeTips();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeTips();
    });
    window.addEventListener('hashchange', function () { setTab(tabFromLocation(), false); });
    window.addEventListener('popstate', function () { setTab(tabFromLocation(), false); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && state.tab === 'status') fetchHealth(true);
      if (document.visibilityState === 'hidden' && state.health.controller) state.health.controller.abort();
    });
    window.addEventListener('beforeunload', function () {
      stopStatus();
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
