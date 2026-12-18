/* ROM Tools — front-end app (vanilla JS, no build step).
 * Talks to the local backend described in docs/API.md, or to window.RomMock when enabled. */
(() => {
  'use strict';

  /* ================================================================ basics */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const I = (name, cls) => window.Icons.svg(name, cls);
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hash = (s) => { let h = 2166136261; s = String(s || ''); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const hue = (s) => hash(s) % 360;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('romtools.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('romtools.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  };

  const metaTok = $('meta[name="api-token"]');
  const TOKEN = metaTok ? metaTok.getAttribute('content') || '' : '';
  const MOCK = !!(window.RomMock && window.RomMock.enabled);

  /* ============================================================ formatting */
  function fmtBytes(n) {
    if (n == null || isNaN(n)) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = Math.abs(n);
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    if (i === 0) return `${Math.round(v)} B`;
    return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
  }
  function fmtSpeed(bps) {
    if (bps == null || isNaN(bps)) return '—';
    if (bps < 1048576) return `${Math.round(bps / 1024)} KB/s`;
    return `${(bps / 1048576).toFixed(1)} MB/s`;
  }
  function fmtEta(s) {
    if (s == null || isNaN(s)) return '—';
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
  }
  function parseStamp(s) {
    const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(s || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
  }
  function dayDiff(d) {
    const a = new Date(); const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    return Math.round((day(a) - day(d)) / 86400000);
  }
  function fmtWhen(s) {
    const d = parseStamp(s); if (!d) return s || '—';
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}`, diff = dayDiff(d);
    if (diff === 0) return `Today, ${t}`;
    if (diff === 1) return `Yesterday, ${t}`;
    if (diff > 1 && diff < 7) return `${d.toLocaleDateString(undefined, { weekday: 'long' })}, ${t}`;
    const opt = { month: 'short', day: 'numeric' }; if (d.getFullYear() !== new Date().getFullYear()) opt.year = 'numeric';
    return `${d.toLocaleDateString(undefined, opt)}, ${t}`;
  }
  function fmtAgo(s) {
    const d = parseStamp(s); if (!d) return 'Never';
    const diff = dayDiff(d);
    if (diff <= 0) return 'Today'; if (diff === 1) return 'Yesterday';
    if (diff < 30) return `${diff} days ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function initials(title) {
    const words = String(title || '').replace(/[^A-Za-z0-9&' ]+/g, ' ').split(/\s+/)
      .filter((w) => w && /^[A-Za-z0-9]/.test(w) && !/^(the|of|and|a|in|to|with|ds|version)$/i.test(w));
    return (words.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
  }
  const joinPath = (base, rel) => String(base || '').replace(/[\\/]+$/, '') + '\\' + String(rel || '').replace(/\//g, '\\');

  /* ================================================================= state */
  const PAGES = [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'discover', label: 'Discover', icon: 'sparkles' },
    { id: 'downloads', label: 'Downloads', icon: 'arrow-down-circle' },
    { id: 'library', label: 'Library', icon: 'square-grid' },
    { id: 'saves', label: 'Saves', icon: 'clock-arrow' },
    { id: 'sd', label: 'SD Card', icon: 'sd-card' },
    { id: 'files', label: 'Files', icon: 'folder' },
    { id: 'wireless', label: 'Wireless', icon: 'wifi' },
    { id: 'settings', label: 'Settings', icon: 'gear' },
    { id: 'guide', label: 'Guide', icon: 'book' }
  ];
  const TASK_NAMES = {
    list: 'Building download list', download: 'Downloading games', boxart: 'Filling box art', backup: 'Backing up saves',
    restore: 'Restoring saves', sort: 'Sorting downloads', cheats_install: 'Installing cheats', check_updates: 'Checking for updates',
    tidy_scan: 'Scanning for clutter', tidy_apply: 'Cleaning up the card', delete_games: 'Removing games',
    wifi_discover: 'Looking for your DSi', wifi_check: 'Testing the connection', wifi_scan: 'Scanning the DSi', wifi_send: 'Sending games to the DSi',
    wifi_upload: 'Sending files to the DSi', wifi_backup: 'Backing up saves over Wi-Fi', wifi_restore: 'Restoring saves over Wi-Fi',
    wifi_boxart: 'Adding box art over Wi-Fi', wifi_cheats: 'Sending cheats to the DSi', wifi_sort: 'Sorting downloads to the DSi',
    files_mkdir: 'Making a folder', files_rename: 'Renaming', files_delete: 'Deleting', files_upload: 'Uploading files',
    files_download: 'Copying to this PC', files_extract: 'Extracting', files_move: 'Moving'
  };
  // Each style's own accent, used while the accent setting is "" (Default).
  const STYLE_ACCENT = { flat: '#F68330', glass: '#0A84FF' };
  const ACCENTS = [['Blue', '#0A84FF'], ['Purple', '#BF5AF2'], ['Pink', '#FF375F'], ['Orange', '#FF9F0A'], ['Green', '#30D158'], ['Teal', '#40C8E0'], ['Indigo', '#5E5CE6']];
  const SOURCES = [['vimm', 'Vimm monthly'], ['wikipedia', 'Wikipedia all-time'], ['both', 'Both']];
  const REGIONS = [['ALL', 'All'], ['USA', 'USA']];
  const MAX_STEPS = [5, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200, 300, 500];

  const initialPage = (() => {
    const h = (location.hash || '').replace(/^#\/?/, '');
    if (PAGES.some((p) => p.id === h)) return h;
    const p = store.get('page', 'home');
    return PAGES.some((x) => x.id === p) ? p : 'home';
  })();

  const S = {
    state: null, library: null, queue: null, backups: null,
    loadError: null, conn: MOCK ? 'mock' : 'connecting',
    task: null, progress: null, startedId: null,
    logs: [], logOpen: false,
    page: initialPage,
    listFeed: [], listSummary: null,
    dl: { states: {}, summary: null, dry: false },
    itemFeed: [],
    findings: null, tidySel: new Set(), tidyResult: null,
    lib: { q: '', sort: 'title', filter: 'all', view: store.get('libView', 'grid') === 'list' ? 'list' : 'grid', selecting: false, sel: new Set() },
    q: { filter: 'pending', q: '', sel: new Set() },
    saves: { open: null, details: {}, sel: new Set(), target: 'card' },
    disc: null,
    sortDry: false, sortPath: null,
    wlib: null, wifiFeed: [],
    wl: { q: '', dest: null, showPass: false, found: null }
  };

  const busy = () => !!(S.task && S.task.status === 'running');
  const XFER = ['wifi_send', 'wifi_upload', 'wifi_backup', 'wifi_restore', 'wifi_cheats', 'wifi_boxart'];
  const FILE_XFER = ['files_upload', 'files_download'];
  const byteTask = (n) => n === 'download' || XFER.includes(n) || FILE_XFER.includes(n);
  const wifiOn = () => !!(S.state && S.state.wifi && S.state.wifi.configured);
  // No SD card in this PC, but a DSi is set up: card jobs run on the DSi over Wi-Fi.
  const viaWifi = () => !!(S.state && S.state.target === 'wifi');
  const restoreTarget = () => (viaWifi() ? 'wifi' : S.saves.target);
  const wifiDot = () => { const w = S.state && S.state.wifi; return w && w.online === true ? 'ok' : w && w.online === false ? 'bad' : ''; };
  function wantsXferCard() {
    if (!busy()) return false;
    const n = S.task.name;
    if (S.page === 'downloads') return n === 'download' || n === 'wifi_send';
    if (S.page === 'wireless') return XFER.includes(n);
    if (S.page === 'files') return FILE_XFER.includes(n);
    return false;
  }
  const settings = () => (S.state && S.state.settings) || {};

  /* =================================================================== API */
  class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data || {}; } }

  async function api(path, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    let status, data;
    if (MOCK) {
      const r = await window.RomMock.request(method, path, opts.body);
      status = r.status; data = r.data;
    } else {
      let res;
      try {
        res = await fetch(path, {
          method,
          headers: Object.assign({ 'X-Token': TOKEN }, opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          cache: 'no-store'
        });
      } catch (e) {
        throw new ApiError(0, 'Can’t reach the ROM Tools server.');
      }
      status = res.status;
      try { data = await res.json(); } catch (e) { data = {}; }
    }
    if (status < 200 || status >= 300) throw new ApiError(status, (data && data.error) || `Request failed (${status})`, data);
    return data;
  }

  async function loadState() { S.state = await api('/api/state'); if (S.state.task !== undefined && !S.task) S.task = S.state.task; applyTheme(); maybeAutoScan(); }
  // Using the DSi instead of a card for the first time: read its games once, so the pages have something to show.
  function maybeAutoScan() {
    if (MOCK || S.autoScanned || !viaWifi() || S.state.wifi.last_scan || S.state.task) return;
    S.autoScanned = true;
    setTimeout(() => { if (!busy()) startTask('wifi_scan', {}); }, 400);
  }
  async function loadLibrary() { S.library = (await api('/api/library')).games || []; }
  async function loadQueue() { S.queue = await api('/api/queue'); }
  async function loadBackups() { S.backups = await api('/api/backups'); S.saves.details = {}; }
  async function loadWifi() { S.wlib = await api('/api/wifi/library'); }
  const LOADERS = { state: loadState, library: loadLibrary, queue: loadQueue, backups: loadBackups, wifi: loadWifi };

  async function refetch(what) {
    const list = (what && what.length ? what : Object.keys(LOADERS)).filter((w) => LOADERS[w]);
    const res = await Promise.allSettled(list.map((w) => LOADERS[w]()));
    const failed = res.find((r) => r.status === 'rejected');
    if (failed && list.includes('state') && !S.state) S.loadError = failed.reason.message;
    else if (!failed) S.loadError = null;
    if (S.saves.open && list.includes('backups')) loadBackupDetail(S.saves.open);
    scheduleRender();
  }

  async function saveSettings(partial, quiet) {
    if (!S.state) return;
    Object.assign(S.state.settings, partial);
    applyTheme();
    try {
      const r = await api('/api/settings', { method: 'POST', body: partial });
      if (r && r.settings) S.state.settings = r.settings;
      applyTheme();
      if (!quiet) toast('Saved', { icon: 'check', kind: 'ok', timeout: 1400 });
    } catch (e) {
      toast(e.message, { kind: 'error' });
      refetch(['state']);
    }
  }

  async function startTask(name, params) {
    if (busy()) { toast(`Please wait — ${S.task.label || TASK_NAMES[S.task.name]} is still running`, { kind: 'warn', icon: 'clock-arrow' }); return false; }
    try {
      const r = await api(`/api/tasks/${name}`, { method: 'POST', body: params || {} });
      if (r && r.task) onTaskStart(r.task);
      return true;
    } catch (e) {
      if (e.status === 409) {
        if (e.data && e.data.task) onTaskStart(e.data.task);
        toast(`Busy — ${(S.task && S.task.label) || 'another task'} is running`, { kind: 'warn', icon: 'clock-arrow' });
      } else toast(e.message, { kind: 'error' });
      return false;
    }
  }

  async function cancelTask() {
    try { await api('/api/tasks/cancel', { method: 'POST', body: {} }); toast('Stopping…', { icon: 'stop', timeout: 1600 }); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  }

  async function openPath(path) {
    if (!path) return;
    try { await api('/api/open', { method: 'POST', body: { path } }); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  }

  async function pick(kind, title, filetypes) {
    try {
      const body = { kind, title }; if (filetypes) body.filetypes = filetypes;
      const r = await api('/api/pick', { method: 'POST', body });
      return r && r.path ? r.path : null;
    } catch (e) { toast(e.message, { kind: 'error' }); return null; }
  }

  /* ================================================================ events */
  const EVENT_TYPES = ['hello', 'task_start', 'task_end', 'log', 'progress', 'item', 'task_progress', 'state_changed'];

  function connectEvents() {
    if (MOCK) { window.RomMock.connect(handleEvent); return; }
    let es = null, delay = 1000, timer = null;
    const open = () => {
      clearTimeout(timer);
      try { es = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN)); }
      catch (e) { setConn('offline'); timer = setTimeout(open, delay); return; }
      EVENT_TYPES.forEach((t) => es.addEventListener(t, (ev) => {
        let d = {}; try { d = JSON.parse(ev.data || '{}'); } catch (e) { /* ignore */ }
        handleEvent(t, d);
      }));
      es.onopen = () => { delay = 1000; setConn('live'); };
      es.onerror = () => {
        setConn('offline');
        if (es.readyState === 2) { es.close(); timer = setTimeout(open, delay); delay = Math.min(delay * 2, 15000); }
      };
    };
    open();
  }
  function setConn(c) {
    if (S.conn === c) return;
    S.conn = c; renderActivity();
  }

  const ENDED = new Set(); // task ids whose task_end already arrived (fast tasks can finish before the POST reply)
  function onTaskStart(t) {
    if (!t || ENDED.has(t.id)) return;
    const fresh = S.startedId !== t.id;
    S.task = Object.assign({}, S.task && S.task.id === t.id ? S.task : {}, t);
    if (fresh) {
      S.startedId = t.id;
      if (t.name === 'list') { S.listFeed = []; S.listSummary = null; }
      if (t.name === 'download') { S.dl.states = {}; S.dl.summary = null; S.progress = null; }
      if (t.name === 'boxart' || t.name === 'sort') S.itemFeed = S.itemFeed.filter((x) => x.kind !== t.name);
      if (t.name === 'tidy_scan') { S.tidyResult = null; }
      S.progress = null;
      if (XFER.includes(t.name)) S.wifiFeed = [];
      if (t.name === 'wifi_send') { S.dl.states = {}; S.dl.summary = null; S.dl.dry = false; }
    }
    scheduleRender();
  }

  const SUMMARY = {
    list: (s) => `Queued ${s.queued || 0} new game${s.queued === 1 ? '' : 's'}` + (s.duplicate ? ` · ${s.duplicate} already queued` : '') + (s.have ? ` · ${s.have} already owned` : '') + (s.unmatched ? ` · ${s.unmatched} not found` : ''),
    download: (s) => (S.dl.dry ? `Dry run: ${s.matched || 0} matched` : `Installed ${plural(s.installed || 0, 'game')}`) + (s.missing ? ` · ${s.missing} missing` : '') + (s.failed ? ` · ${s.failed} failed` : ''),
    boxart: (s) => `Added ${plural(s.added || 0, 'cover')}` + (s.missing ? ` · ${s.missing} still missing` : ''),
    files_mkdir: (s) => `Made /${s.path || ''}`,
    files_move: (s) => `Moved ${plural(s.moved || 0, 'item')} to /${s.dest || ''}`,
    files_rename: (s) => `Renamed to ${s.name || ''}`,
    files_delete: (s) => `Deleted ${plural(s.deleted || 0, 'item')}` + (s.kept ? ' · a copy is on this PC' : ''),
    files_upload: (s) => `Uploaded ${plural(s.sent || 0, 'file')} · ${fmtBytes(s.bytes || 0)}`,
    files_download: (s) => `Copied ${plural(s.copied || 0, 'file')} · ${fmtBytes(s.bytes || 0)}`,
    files_extract: (s) => (s.extracted != null ? `Extracted ${plural(s.extracted, 'file')}` : 'Extracted') + (s.skipped ? ` · ${s.skipped} already there` : ''),
    backup: (s) => (s.skipped_unchanged ? 'Saves unchanged since the last backup' : `Backed up ${plural(s.files || 0, 'save file')}`),
    restore: (s) => `Restored ${plural(s.restored || 0, 'save')} · safety backup made`,
    sort: (s) => `Sorted ${s.sorted || 0} · skipped ${s.skipped || 0}` + (s.failed ? ` · ${s.failed} failed` : ''),
    cheats_install: (s) => `Installed cheats for ${(s.games || 0).toLocaleString()} games`,
    check_updates: (s) => `TWiLight ${s.twilight || '?'} · nds-bootstrap ${s.bootstrap || '?'}`,
    tidy_scan: (s) => { const n = (s.findings || []).length; return n ? `Found ${plural(n, 'item')} to review` : 'Your card is tidy'; },
    tidy_apply: (s) => `Moved ${plural(s.moved || 0, 'item')} off the card`,
    delete_games: (s) => `Moved ${plural(s.moved || 0, 'game')} to your PC`,
    wifi_discover: (s) => ((s.found || []).length ? `Found scpDS at ${(s.found || []).map((f) => f.host).join(', ')}` : 'No DSi found — is scpDS open and on the same Wi-Fi?'),
    wifi_check: (s) => (s.online ? `DSi online${s.latency_ms != null ? ` · ${s.latency_ms} ms` : ''}` : 'The DSi didn\u2019t answer'),
    wifi_scan: (s) => `${plural(s.games || 0, 'game')} · ${plural(s.saves || 0, 'save')} on the DSi` + (s.missing_boxart ? ` · ${s.missing_boxart} without box art` : ''),
    wifi_send: (s) => `Sent ${plural(s.sent || 0, 'game')} (${fmtBytes(s.bytes || 0)})` + (s.missing ? ` · ${s.missing} not found` : '') + (s.failed ? ` · ${s.failed} failed` : '') + (s.staged_left ? ` · ${s.staged_left} still staged` : ''),
    wifi_upload: (s) => `Sent ${plural(s.sent || 0, 'file')} (${fmtBytes(s.bytes || 0)}) to the DSi`,
    wifi_backup: (s) => (s.skipped_unchanged ? 'DSi saves unchanged since the last backup' : `Backed up ${plural(s.files || 0, 'save file')} from the DSi`),
    wifi_restore: (s) => `Restored ${plural(s.restored || 0, 'save')} on the DSi · safety backup made`,
    wifi_boxart: (s) => `Added ${plural(s.added || 0, 'cover')} on the DSi` + (s.missing ? ` · ${s.missing} still missing` : ''),
    wifi_cheats: (s) => `Cheat database sent · ${(s.games || 0).toLocaleString()} games`
  };

  function handleEvent(type, d) {
    switch (type) {
      case 'hello':
        S.task = d.task || null;
        if (S.task) S.startedId = S.task.id;
        if (!MOCK) setConn('live');
        refetch();
        scheduleRender();
        break;
      case 'task_start': onTaskStart(d); break;
      case 'task_end': {
        const t = d.task || {};
        const s = d.summary || {};
        if (t.id) ENDED.add(t.id);
        S.task = null; S.progress = null;
        if (t.name === 'list') S.listSummary = d.error ? null : s;
        if (t.name === 'download') S.dl.summary = d.error ? null : s;
        if (t.name === 'tidy_scan' && !d.error) {
          S.findings = s.findings || [];
          S.tidySel = new Set(S.findings.filter((f) => f.recommended).map((f) => f.id));
        }
        if (t.name === 'tidy_apply' && !d.error) { S.tidyResult = s; S.findings = (S.findings || []).filter((f) => !S.tidySel.has(f.id)); S.tidySel = new Set(); }
        if (t.name === 'delete_games' && !d.error) { S.lib.sel = new Set(); S.lib.selecting = false; }
        if ((t.name === 'restore' || t.name === 'wifi_restore') && !d.error) S.saves.sel = new Set();
        if (t.name === 'wifi_discover' && !d.error) S.wl.found = s.found || [];
        if (/^wifi_/.test(t.name || '')) refetch(['state', 'wifi']);
        if (/^files_/.test(t.name || '')) {
          if ((t.name === 'files_delete' || t.name === 'files_move') && !d.error && S.fm) S.fm.sel = new Set();
          if (S.page === 'files' && S.fm && S.fm.src) fmLoad();
        }
        if (d.error) toast(d.error, { kind: 'error', icon: 'warning', title: `${TASK_NAMES[t.name] || t.label || 'Task'} failed`, timeout: 8000 });
        else if (t.status === 'cancelled') toast(`${t.label || TASK_NAMES[t.name] || 'Task'} cancelled`, { kind: 'warn', icon: 'stop' });
        else {
          const msg = SUMMARY[t.name] ? SUMMARY[t.name](s) : 'Done';
          const opts = { kind: 'ok', icon: 'check-circle', title: t.label || TASK_NAMES[t.name], timeout: 5200 };
          if ((t.name === 'backup' || t.name === 'wifi_backup') && s.skipped_unchanged) opts.action = { label: 'Back up anyway', run: () => startTask(t.name, { force: true }) };
          if ((t.name === 'wifi_discover' && !(s.found || []).length) || (t.name === 'wifi_check' && !s.online)) { opts.kind = 'warn'; opts.icon = 'wifi'; }
          if (t.name === 'wifi_scan' && S.page !== 'wireless') opts.action = { label: 'View', run: () => navigate('wireless') };
          if (t.name === 'list' && s.queued && S.page !== 'downloads') opts.action = { label: 'View queue', run: () => navigate('downloads') };
          if ((t.name === 'tidy_apply' || t.name === 'delete_games' || t.name === 'files_download' || (t.name === 'files_delete' && s.kept)) && s.folder) opts.action = { label: 'Show folder', run: () => openPath(s.folder) };
          toast(msg, opts);
        }
        scheduleRender();
        break;
      }
      case 'log': addLog(d.line, d.level); break;
      case 'progress':
        S.progress = d;
        patchProgress();
        break;
      case 'item': onItem(d); break;
      case 'task_progress':
        if (S.task) S.task.progress = { done: d.done, total: d.total };
        patchProgress();
        break;
      case 'state_changed': refetch(d.what); break;
      default: break;
    }
  }

  function onItem(d) {
    if (d.kind === 'list') {
      S.listFeed.unshift(d);
      if (S.listFeed.length > 500) S.listFeed.length = 500;
      if (S.page === 'discover') {
        const list = $('#feed-list');
        if (list) {
          const em = $('.feed-empty', list); if (em) em.remove();
          list.insertAdjacentHTML('afterbegin', feedRow(d, true));
          while (list.children.length > 300) list.lastElementChild.remove();
        }
        const c = $('#feed-counts'); if (c) c.innerHTML = feedCounts();
      }
    } else if (d.kind === 'wifi') {
      const i = S.wifiFeed.findIndex((x) => x.key === d.key);
      if (i >= 0) S.wifiFeed[i] = d; else S.wifiFeed.unshift(d);
      if (S.wifiFeed.length > 300) S.wifiFeed.length = 300;
      if (S.page === 'wireless') {
        const list = $('#wifi-feed');
        if (!list) scheduleRender();
        else {
          const row = $(`.feed-row[data-key="${CSS.escape(d.key)}"]`, list);
          if (row) row.outerHTML = wifiFeedRow(d); else list.insertAdjacentHTML('afterbegin', wifiFeedRow(d).replace('class="feed-row"', 'class="feed-row fresh"'));
        }
      }
    } else if (d.kind === 'download') {
      S.dl.states[d.key] = { state: d.state, detail: d.detail, title: d.title };
      if (S.page === 'downloads') {
        const row = $(`.qrow[data-id="${CSS.escape(d.key)}"] .qstatus`);
        if (row) row.innerHTML = livePill(d.state, d.detail);
        if (d.state === 'matching' || d.state === 'downloading') { const ct = $('#dl-title'); if (ct) ct.textContent = d.title || ''; }
      }
    } else {
      S.itemFeed.unshift(d);
      if (S.itemFeed.length > 100) S.itemFeed.length = 100;
      if (S.page === 'sd') scheduleRender();
    }
  }

  /* =================================================================== log */
  function addLog(line, level) {
    const d = new Date();
    const e = { t: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`, line: String(line ?? ''), level: level || 'info' };
    S.logs.push(e);
    const body = $('#log-body');
    if (S.logs.length > 2000) { S.logs.splice(0, S.logs.length - 2000); if (body && body.firstElementChild) body.firstElementChild.remove(); }
    if (body) {
      const near = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
      const em = $('.log-empty', body); if (em) em.remove();
      body.insertAdjacentHTML('beforeend', logLine(e));
      if (near) body.scrollTop = body.scrollHeight;
    }
    const last = $('#log-last'); if (last) { last.textContent = e.line; last.className = `log-last lv-${e.level}`; }
    const cnt = $('#log-count'); if (cnt) cnt.textContent = S.logs.length;
  }
  const logLine = (e) => `<div class="log-line lv-${esc(e.level)}"><span class="log-time">${e.t}</span><span class="log-dot"></span><span class="log-text">${esc(e.line)}</span></div>`;
  function renderLogBody() {
    const body = $('#log-body'); if (!body) return;
    body.innerHTML = S.logs.length ? S.logs.map(logLine).join('') : `<div class="log-empty">Nothing logged yet. Task output will appear here.</div>`;
    body.scrollTop = body.scrollHeight;
  }

  /* ============================================================ components */
  function button(label, o = {}) {
    const cls = ['btn', `btn-${o.kind || 'glass'}`, o.size ? `btn-${o.size}` : '', o.cls || ''].join(' ').trim();
    const a = [
      o.act ? `data-act="${o.act}"` : '', o.task ? `data-task="${o.task}"` : '', o.disabled ? 'disabled' : '',
      o.title ? `title="${esc(o.title)}"` : '', o.aria ? `aria-label="${esc(o.aria)}"` : (!label && o.title ? `aria-label="${esc(o.title)}"` : ''),
      o.attrs || ''
    ].join(' ');
    return `<button type="button" class="${cls}" ${a}>${o.icon ? I(o.icon) : ''}${label ? `<span class="btn-label">${esc(label)}</span>` : ''}</button>`;
  }
  function seg(key, options, value, act, o = {}) {
    return `<div class="seg ${o.cls || ''}" role="radiogroup" data-key="${key}" aria-label="${esc(o.label || key)}"><span class="seg-thumb" aria-hidden="true"></span>` +
      options.map(([v, l, extra]) => `<button type="button" role="radio" aria-checked="${v === value}" class="${v === value ? 'on' : ''}" data-act="${act}" data-value="${esc(v)}" ${extra || ''}>${l}</button>`).join('') + '</div>';
  }
  function toggle(change, checked, label, attrs) {
    return `<label class="switch"><input type="checkbox" role="switch" data-change="${change}" ${checked ? 'checked' : ''} aria-label="${esc(label)}" ${attrs || ''}><span class="track"><span class="knob"></span></span></label>`;
  }
  function ring(p, size, stroke, inner, cls) {
    size = size || 44; stroke = stroke || 4;
    const r = (size - stroke) / 2, c = 2 * Math.PI * r, ind = p == null;
    const off = ind ? c * 0.72 : c * (1 - clamp(p, 0, 1));
    return `<div class="ring ${ind ? 'ring-ind' : ''} ${cls || ''}" style="width:${size}px;height:${size}px" data-c="${c}">` +
      `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"/>` +
      `<circle class="ring-fg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>` +
      `<span class="ring-label">${inner || ''}</span></div>`;
  }
  function setRing(el, p) {
    if (!el) return;
    const c = +el.dataset.c, fg = $('.ring-fg', el);
    el.classList.toggle('ring-ind', p == null);
    if (fg) fg.setAttribute('stroke-dashoffset', p == null ? c * 0.72 : c * (1 - clamp(p, 0, 1)));
  }
  const bar = (p, cls, id) => `<div class="bar ${cls || ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round((p || 0) * 100)}"><div class="bar-fill" ${id ? `id="${id}"` : ''} style="width:${(clamp(p || 0, 0, 1) * 100).toFixed(2)}%"></div></div>`;
  const pageHead = (title, sub, tools) => `<header class="page-head"><div class="ph-text"><h1 class="large-title">${esc(title)}</h1>${sub ? `<p class="ph-sub">${sub}</p>` : ''}</div>${tools ? `<div class="ph-tools">${tools}</div>` : ''}</header>`;
  const cardHead = (icon, title, sub, right, tint) => `<div class="card-head"><span class="ch-icon" ${tint ? `style="--tint:${tint}"` : ''}>${I(icon)}</span><div class="ch-text"><h3>${title}</h3>${sub ? `<p>${sub}</p>` : ''}</div>${right ? `<div class="ch-right">${right}</div>` : ''}</div>`;
  const empty = (icon, title, text, action) => `<div class="empty"><div class="empty-icon">${I(icon)}</div><h3>${title}</h3>${text ? `<p>${text}</p>` : ''}${action || ''}</div>`;
  const skel = (h, w, r) => `<div class="skel" style="height:${h}px;${w ? `width:${w};` : ''}${r ? `border-radius:${r}px` : ''}"></div>`;
  const badge = (txt, cls) => `<span class="badge ${cls || ''}">${txt}</span>`;
  const sysBadge = (s) => `<span class="badge sys" style="--h:${hue(s) % 360}">${esc(s)}</span>`;
  function srcBadge(e) {
    if (!e.list_source) return '';
    const name = { wikipedia: 'Wikipedia', search: 'Picked' }[e.list_source] || 'Vimm';
    return `<span class="badge src src-${e.list_source}">${name}${e.rank != null ? ` #${e.rank}` : ''}</span>`;
  }
  const qCover = (title, size) => `<div class="qcover" style="--h:${hue(title)};${size ? `--s:${size}px` : ''}" aria-hidden="true">${esc(initials(title))}</div>`;
  function iconTile(g) {
    return `<div class="icon-tile" style="--h:${hue(g.title)}">${g.icon_url ? `<img class="pix" src="${esc(g.icon_url)}" alt="" draggable="false">` : `<span>${esc(initials(g.title))}</span>`}</div>`;
  }
  function cover(g) {
    if (g.boxart_url) return `<img class="cover-img" src="${esc(g.boxart_url)}" alt="" loading="lazy" decoding="async" draggable="false" data-fallback="${esc(g.icon_url || '')}" data-h="${hue(g.title)}">`;
    return iconTile(g);
  }
  function stepper(id, value, actPrefix, disabled) {
    return `<div class="stepper ${disabled ? 'is-off' : ''}"><button type="button" class="step" data-act="${actPrefix}-dec" aria-label="Fewer" ${disabled ? 'disabled' : ''}>${I('minus')}</button>` +
      `<input id="${id}" class="step-val" inputmode="numeric" data-change="${actPrefix}" value="${esc(value)}" aria-label="Maximum games" ${disabled ? 'disabled' : ''}>` +
      `<button type="button" class="step" data-act="${actPrefix}-inc" aria-label="More" ${disabled ? 'disabled' : ''}>${I('plus')}</button></div>`;
  }
  function stepMax(cur, dir) {
    const n = parseInt(cur, 10) || 30;
    if (dir > 0) return String(MAX_STEPS.find((x) => x > n) || n + 100);
    const lower = MAX_STEPS.filter((x) => x < n); return String(lower.length ? lower[lower.length - 1] : Math.max(1, n - 1));
  }
  function sdArt(label, cap) {
    return `<svg class="sd-art" viewBox="0 0 120 150" aria-hidden="true">
      <defs><linearGradient id="sdBody" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#454b59"/><stop offset="1" stop-color="#16181f"/></linearGradient>
      <linearGradient id="sdLabel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--accent)"/><stop offset="1" style="stop-color:var(--accent-2)"/></linearGradient>
      <linearGradient id="sdShine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
      <path d="M22 4h62l30 30v104a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8V12a8 8 0 0 1 8-8z" fill="url(#sdBody)"/>
      ${[0, 1, 2, 3, 4, 5].map((i) => `<rect x="${28 + i * 11}" y="12" width="6" height="18" rx="2" fill="#d9b45a" opacity=".9"/>`).join('')}
      <rect x="22" y="44" width="84" height="88" rx="8" fill="url(#sdLabel)"/>
      <text x="64" y="86" text-anchor="middle" font-size="30" font-weight="800" fill="#fff" font-family="inherit">SD</text>
      <text x="64" y="106" text-anchor="middle" font-size="11" font-weight="700" fill="#fff" opacity=".9" font-family="inherit" letter-spacing="1">${esc(cap)}</text>
      <text x="64" y="123" text-anchor="middle" font-size="9" font-weight="600" fill="#fff" opacity=".75" font-family="inherit" letter-spacing="1.5">${esc(label)}</text>
      <path d="M22 4h62l30 30v104a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8V12a8 8 0 0 1 8-8z" fill="url(#sdShine)"/>
    </svg>`;
  }
  function capLabel(total) {
    if (!total) return '';
    const gb = total / 1e9; const sizes = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
    const nominal = sizes.find((s) => gb <= s * 1.02) || Math.round(gb);
    return nominal >= 1024 ? `${nominal / 1024} TB` : `${nominal} GB`;
  }
  function taskBanner() {
    if (!busy()) return '';
    return `<div class="busy-note">${ring(null, 16, 2.4)}<span>${esc(S.task.label || TASK_NAMES[S.task.name])} is running — other tasks are paused until it finishes.</span></div>`;
  }

  /* ============================================================= rendering */
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return; renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; renderNav(); renderActivity(); renderPage(false); });
  }

  function renderNav() {
    const st = S.state, c = st && st.counts;
    $('#nav').innerHTML = PAGES.map((p) => {
      let b = '';
      if (c && p.id === 'downloads' && c.queue_pending) b = `<span class="nav-badge accent">${c.queue_pending}</span>`;
      if (c && p.id === 'library' && c.games) b = `<span class="nav-badge">${c.games + (c.homebrew || 0)}</span>`;
      if (p.id === 'wireless' && st && st.wifi && st.wifi.staged) b = `<span class="nav-badge orange" title="Files waiting to be sent">${st.wifi.staged}</span>`;
      if (busy() && p.id === 'wireless' && /^wifi_/.test(S.task.name)) b = `<span class="nav-live" title="Running"></span>`;
      if (busy() && ((p.id === 'downloads' && S.task.name === 'download') || (p.id === 'discover' && S.task.name === 'list'))) b = `<span class="nav-live" title="Running"></span>`;
      const on = p.id === S.page;
      return `<a href="#/${p.id}" class="nav-item ${on ? 'on' : ''}" data-act="nav" data-page="${p.id}" ${on ? 'aria-current="page"' : ''}>${I(p.icon)}<span>${p.label}</span>${b}</a>`;
    }).join('');
    const v = $('#app-version'); if (v && st && st.app) v.textContent = `Version ${st.app.version}${MOCK ? ' · Demo data' : ''}`;
  }

  function overallFrac() {
    const t = S.task; if (!t || !t.progress || !t.progress.total) return null;
    let done = t.progress.done || 0;
    if (byteTask(t.name) && S.progress && S.progress.total && done < t.progress.total) done += clamp(S.progress.done / S.progress.total, 0, 0.999);
    return clamp(done / t.progress.total, 0, 1);
  }
  function activitySub() {
    const t = S.task; if (!t) return '';
    const parts = [];
    if (t.progress && t.progress.total) parts.push(`${t.progress.done} of ${t.progress.total}`);
    if (byteTask(t.name) && S.progress && S.progress.speed != null) parts.push(`${S.progress.direction === 'up' ? '↑ ' : S.progress.direction === 'down' ? '↓ ' : ''}${fmtSpeed(S.progress.speed)}`);
    if (!parts.length) parts.push(`Started ${t.started || 'just now'}`);
    return parts.join(' · ');
  }

  // The file being transferred right now: fraction done and "12.3 MB of 128 MB · 2 min left".
  const fileFrac = () => (S.progress && S.progress.total ? clamp(S.progress.done / S.progress.total, 0, 1) : 0);
  function bytesText() {
    const p = S.progress; if (!p || !p.total) return 'Starting…';
    return `${fmtBytes(p.done)} of ${fmtBytes(p.total)}${p.eta != null && p.done < p.total ? ` · ${fmtEta(p.eta)} left` : ''}`;
  }

  function renderActivity() {
    const el = $('#activity'); if (!el) return;
    const wasRunning = !!$('.act-card.running', el);
    if (busy()) {
      const t = S.task, p = overallFrac();
      el.innerHTML = `<div class="act-card running" role="status" aria-live="polite">
        <div class="act-top">${ring(p, 46, 4.5, p == null ? '' : `${Math.round(p * 100)}<small>%</small>`, 'act-ring')}
          <div class="act-text"><div class="act-name" title="${esc(t.label || '')}">${esc(t.label || TASK_NAMES[t.name] || t.name)}</div><div class="act-sub" id="act-sub">${esc(activitySub())}</div></div></div>
        ${(t.name === 'download' && !S.dl.dry) || XFER.includes(t.name) || FILE_XFER.includes(t.name) ? `<div class="act-file" id="act-file">${esc(S.progress ? S.progress.label : 'Preparing…')}</div>${bar(fileFrac(), 'act-bytes', 'act-bar')}<div class="act-bytes-text num" id="act-bytes">${esc(bytesText())}</div>` : ''}
        <button type="button" class="btn btn-danger btn-sm btn-block" data-act="cancel">${I('stop')}<span class="btn-label">Stop</span></button>
      </div>`;
      if (wasRunning) el.firstElementChild.classList.add('static');
      return;
    }
    const sd = S.state && S.state.sd;
    let dot = 'ok', text = 'SD card connected';
    if (!S.state) { dot = S.loadError ? 'bad' : 'wait'; text = S.loadError ? 'Server unreachable' : 'Connecting…'; }
    else if (viaWifi()) { dot = wifiDot(); text = 'No card here · using the DSi'; }
    else if (!sd || !sd.present) { dot = 'warn'; text = 'No SD card'; }
    if (S.conn === 'offline') { dot = 'bad'; text = 'Reconnecting…'; }
    const w = S.state && S.state.wifi;
    let wifiLine = '';
    if (w && w.configured) {
      const wd = w.online === true ? 'ok' : w.online === false ? 'bad' : '';
      const wt = w.online === true ? `DSi online · ${w.host}` : w.online === false ? 'DSi offline' : `DSi · ${w.host} (not checked)`;
      wifiLine = `<div class="act-line" title="${esc(w.checked ? `Checked ${fmtWhen(w.checked)}` : 'Not checked yet')}"><span class="status-dot ${wd}"></span><span class="ellipsis">${esc(wt)}</span></div>`;
    }
    el.innerHTML = `<div class="act-card idle"><div class="act-name">Idle</div><div class="act-line"><span class="status-dot ${dot}"></span><span class="ellipsis">${esc(text)}${sd && sd.present && sd.label ? ` · ${esc(sd.label)}` : ''}</span></div>${wifiLine}</div>`;
  }

  function patchProgress() {
    const p = overallFrac();
    const ar = $('#activity .act-ring');
    if (ar && busy()) {
      setRing(ar, p);
      const lbl = $('.ring-label', ar); if (lbl) lbl.innerHTML = p == null ? '' : `${Math.round(p * 100)}<small>%</small>`;
      const sub = $('#act-sub'); if (sub) sub.textContent = activitySub();
      const f = $('#act-file'); if (f && S.progress) f.textContent = S.progress.label;
      const ab = $('#act-bar'); if (ab) { ab.style.width = `${(fileFrac() * 100).toFixed(2)}%`; ab.parentElement.setAttribute('aria-valuenow', Math.round(fileFrac() * 100)); }
      const at = $('#act-bytes'); if (at) at.textContent = bytesText();
    } else if (busy() && !ar) renderActivity();
    if (S.page === 'downloads' || S.page === 'wireless' || S.page === 'files') patchDlCard();
    if (S.page === 'discover') { const r = $('#disc-ring'); if (r) setRing(r, p); }
  }

  const segPos = {};
  function layoutSegs(root) {
    $$('.seg', root || document).forEach((s) => {
      const key = s.dataset.key, on = $('button.on', s), th = $('.seg-thumb', s);
      if (!th) return;
      if (!on || !on.offsetWidth) { th.style.opacity = on ? '' : '0'; return; }
      th.style.opacity = '';
      const to = { x: on.offsetLeft, w: on.offsetWidth };
      const from = segPos[key];
      if (!from) {
        th.style.transition = 'none'; th.style.transform = `translateX(${to.x}px)`; th.style.width = `${to.w}px`;
        void th.offsetWidth; th.style.transition = ''; segPos[key] = to; return;
      }
      if (from.x !== to.x || from.w !== to.w) {
        th.style.transition = 'none'; th.style.transform = `translateX(${from.x}px)`; th.style.width = `${from.w}px`;
        void th.offsetWidth; th.style.transition = '';
      }
      th.style.transform = `translateX(${to.x}px)`; th.style.width = `${to.w}px`;
      segPos[key] = to;
    });
  }

  function renderPage(animate) {
    const root = $('#page'); if (!root) return;
    const ae = document.activeElement;
    const fid = ae && ae.id && root.contains(ae) ? ae.id : null;
    let ss = null, se = null;
    if (fid && ae.tagName === 'INPUT' && /text|search/.test(ae.type)) { try { ss = ae.selectionStart; se = ae.selectionEnd; } catch (e) { /* ignore */ } }
    let html;
    if (!S.state && S.loadError) html = renderOffline();
    else {
      try { html = (PAGE_RENDER[S.page] || PAGE_RENDER.home)(); }
      catch (e) { console.error(e); html = pageHead('Something went wrong') + `<div class="card glass">${empty('warning', 'This page failed to render', esc(e.message))}</div>`; }
    }
    const hadXfer = !!$('#dlcard', root);
    root.innerHTML = html;
    root.dataset.page = S.page;
    if (hadXfer) { const x = $('#dlcard', root); if (x) x.classList.add('static'); }
    clearTimeout(renderPage.t);
    if (animate) {
      root.classList.remove('enter'); void root.offsetWidth; root.classList.add('enter');
      renderPage.t = setTimeout(() => root.classList.remove('enter'), 1100);
    } else root.classList.remove('enter');
    if (fid) { const el = document.getElementById(fid); if (el) { el.focus({ preventScroll: true }); if (ss != null) { try { el.setSelectionRange(ss, se); } catch (e) { /* ignore */ } } } }
    layoutSegs(root);
    syncTaskButtons();
    renderSelbar();
  }

  function syncTaskButtons() {
    const b = busy();
    $$('[data-task]').forEach((el) => {
      const running = b && S.task.name === el.dataset.task && (el.dataset.dry === undefined || (el.dataset.dry === '1') === !!S.dl.dry);
      el.disabled = b || el.hasAttribute('data-off');
      el.classList.toggle('is-running', running);
      if (b) el.title = running ? `${S.task.label || TASK_NAMES[S.task.name]}…` : `Busy: ${S.task.label || TASK_NAMES[S.task.name]}`;
      else el.removeAttribute('title');
    });
  }

  function renderOffline() {
    return pageHead('Can’t connect') + `<section class="card glass">${empty('cloud', 'The ROM Tools server isn’t responding',
      `${esc(S.loadError || '')}<br>Make sure <code>rom_tools_app.py</code> is still running, then try again.`, button('Try again', { kind: 'primary', icon: 'refresh', act: 'retry-load' }))}</section>`;
  }

  function loadingPage(title) {
    return pageHead(title, skel(14, '220px', 7)) +
      `<div class="grid-tiles">${[0, 1, 2, 3].map(() => `<div class="card glass tile">${skel(34, '34px', 12)}${skel(26, '60%', 8)}${skel(12, '80%', 6)}</div>`).join('')}</div>` +
      `<div class="card glass">${skel(18, '40%', 8)}<div style="height:14px"></div>${skel(12, '90%', 6)}<div style="height:10px"></div>${skel(12, '70%', 6)}</div>`;
  }

  /* ================================================================= pages */
  const PAGE_RENDER = {};

  /* ------------------------------------------------------------------ Home */
  PAGE_RENDER.home = () => {
    const st = S.state; if (!st) return loadingPage('Home');
    const sd = st.sd || {}, c = st.counts || {};
    const h = new Date().getHours();
    const greet = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    const sub = sd.present ? `${greet} · ${plural(c.games || 0, 'game')} on ${esc(sd.label || 'your card')}`
      : viaWifi() ? `${greet} · ${plural(c.games || 0, 'game')} on your DSi` : `${greet} · insert your SD card to get started`;
    const w = st.wifi;
    const wifiChip = w && w.configured ? `<button type="button" class="wifi-chip" data-act="nav-to" data-page="wireless" title="Wireless · ${esc(w.host || '')}">${I('wifi')}<span class="status-dot ${w.online === true ? 'ok' : w.online === false ? 'bad' : ''}"></span><span>${w.online === true ? 'DSi online' : w.online === false ? 'DSi offline' : 'DSi not checked'}</span>${w.staged ? `<span class="nav-badge orange" title="Files waiting to be sent">${w.staged}</span>` : ''}</button>` : '';
    let out = pageHead('Home', sub, wifiChip + button('Refresh', { icon: 'refresh', act: 'refresh', kind: 'glass' }));

    if (!sd.present && viaWifi()) {
      const on = w.online === true, off = w.online === false;
      out += `<section class="card glass stagger-1">${cardHead('wifi', 'Using your DSi over Wi-Fi',
        `No SD card in this PC, so downloads, backups, restores, box art and cheats go straight to the DSi at <b class="mono">${esc(w.host || '')}</b>${w.last_scan ? ` · games last read ${esc(fmtWhen(w.last_scan))}` : ''}. Plug the card in here any time to use the card reader instead.`, '', '#0A84FF')}
        <div class="chips"><span class="chip ${on ? 'ok' : ''}"><span class="status-dot ${wifiDot()}"></span>${on ? 'DSi online' : off ? 'DSi offline: open scpDS on the DSi' : 'Not checked yet'}</span></div>
        <div class="row gap">${button('Read the DSi’s games', { kind: 'primary', icon: 'refresh', act: 'wl-scan', task: 'wifi_scan' })}${button('Test connection', { kind: 'glass', icon: 'wifi', act: 'wl-check', task: 'wifi_check' })}${button('Wireless page', { kind: 'tinted', icon: 'wifi', act: 'nav-to', attrs: 'data-page="wireless"' })}</div></section>`;
    } else if (!sd.present) {
      out += `<section class="card glass warn-card">${cardHead('warning', 'SD card not found', settings().base_dir ? `ROM Tools looks for your card at the ROM folder in Settings (<code>${esc(settings().base_dir)}</code>). Insert the card, or clear that folder so any card with TWiLight Menu++ is found automatically.` : 'Insert an SD card with TWiLight Menu++ on it and ROM Tools finds it automatically, or choose its roms folder in Settings.', '', '#FF9F0A')}
        <div class="row gap">${button('Open Settings', { kind: 'primary', icon: 'gear', act: 'nav-to', attrs: 'data-page="settings"' })}${button('Check again', { icon: 'refresh', act: 'refresh' })}${w && w.configured ? button('Use Wireless instead', { kind: 'tinted', icon: 'wifi', act: 'nav-to', attrs: 'data-page="wireless"' }) : ''}</div></section>`;
    } else {
      const used = Math.max(0, (sd.total || 0) - (sd.free || 0));
      const games = Math.min(c.library_size || 0, used), other = Math.max(0, used - games);
      const pct = (v) => (sd.total ? (v / sd.total) * 100 : 0).toFixed(2);
      out += `<section class="card glass hero stagger-1">
        <div class="hero-left">${sdArt(sd.label || 'SD', capLabel(sd.total))}
          <div class="hero-id"><div class="eyebrow">SD card</div><h2 class="hero-title">${esc(sd.label || 'Untitled')}</h2>
            <div class="chips"><span class="chip ok"><span class="status-dot ok"></span>Connected</span><span class="chip">${esc(sd.fs || '—')}</span><span class="chip mono">${esc(sd.root || '')}</span>${sd.cluster ? `<span class="chip">${fmtBytes(sd.cluster)} clusters</span>` : ''}</div></div></div>
        <div class="hero-cap">
          <div class="cap-nums"><span class="cap-big num">${fmtBytes(sd.free)}</span><span class="cap-of">free of ${fmtBytes(sd.total)}</span></div>
          <div class="capbar" role="img" aria-label="${fmtBytes(used)} used of ${fmtBytes(sd.total)}"><span class="cap-games" style="width:${pct(games)}%"></span><span class="cap-other" style="width:${pct(other)}%"></span></div>
          <div class="cap-legend"><span><i class="lg games"></i>Games ${fmtBytes(games)}</span><span><i class="lg other"></i>Other ${fmtBytes(other)}</span><span><i class="lg free"></i>Free ${fmtBytes(sd.free)}</span></div>
        </div></section>`;
    }

    const artTotal = (c.boxart_have || 0) + (c.boxart_missing || 0);
    const artPct = artTotal ? Math.round((c.boxart_have / artTotal) * 100) : 0;
    const cheatPct = c.games ? Math.round(((c.cheats_covered || 0) / c.games) * 100) : 0;
    const tiles = [
      ['library', 'square-grid', '#0A84FF', 'Games', `${c.games || 0}`, `${c.homebrew ? `${c.homebrew} homebrew · ` : ''}${fmtBytes(c.library_size || 0)}`],
      ['saves', 'save', '#30D158', 'Saves', `${c.saves || 0}`, viaWifi() ? 'games with saves on the DSi' : 'save files on card'],
      ['sd', 'photo', '#BF5AF2', 'Box art', `${artPct}<small>%</small>`, c.boxart_missing ? `${c.boxart_missing} missing` : artTotal ? 'All covers present' : 'No games yet'],
      ['sd', 'bolt', '#FF9F0A', 'Cheats', viaWifi() ? '—' : `${cheatPct}<small>%</small>`, viaWifi() ? 'Install or update over Wi-Fi' : sd.cheats && sd.cheats.installed ? `${c.cheats_covered || 0} of ${c.games || 0} games` : 'No database installed'],
      ['downloads', 'arrow-down-circle', '#40C8E0', 'Queue', `${c.queue_pending || 0}`, c.queue_pending ? 'waiting to download' : `${c.queue_installed || 0} installed`],
      ['saves', 'clock-arrow', '#FF375F', 'Last backup', esc(fmtAgo(c.last_backup)), c.last_backup ? `${plural(c.backups || 0, 'backup')} · ${esc(c.last_backup.slice(11))}` : 'No backups yet']
    ];
    out += `<div class="grid-tiles stagger">${tiles.map((t) => `<button type="button" class="card glass tile" data-act="nav-to" data-page="${t[0]}" style="--tint:${t[2]}">
      <span class="tile-icon">${I(t[1])}</span><span class="tile-val num">${t[4]}</span><span class="tile-label">${t[3]}</span><span class="tile-sub">${t[5]}</span></button>`).join('')}</div>`;

    // System software + quick actions
    const swRow = (name, v, desc) => {
      let badgeHtml;
      if (viaWifi()) badgeHtml = badge('Shown with the card in this PC', 'gray');
      else if (!v || !v.installed) badgeHtml = badge('Not installed', 'gray');
      else if (v.update) badgeHtml = badge(`Update available · ${esc(v.latest)}`, 'orange');
      else if (v.latest) badgeHtml = badge(`${I('check')}Up to date`, 'green');
      else badgeHtml = badge('Not checked', 'gray');
      return `<div class="sw-row"><div class="sw-icon">${I(name === 'TWiLight Menu++' ? 'sparkles' : 'cpu')}</div><div class="sw-text"><div class="sw-name">${name}</div><div class="sw-sub">${desc}</div></div>
        <div class="sw-ver"><span class="num">${esc((v && v.installed) || '—')}</span>${badgeHtml}</div></div>`;
    };
    out += `<div class="two-col stagger">
      <section class="card glass">${cardHead('shield', 'System software', 'What’s installed on the card', button('Check for updates', { icon: 'refresh', act: 'task-check', task: 'check_updates', size: 'sm' }), '#5E5CE6')}
        <div class="sw-list">${swRow('TWiLight Menu++', sd.twilight, 'Menu and launcher')}${swRow('nds-bootstrap', sd.bootstrap, 'Runs DS games from the SD card')}</div>
        ${(sd.twilight && sd.twilight.update) || (sd.bootstrap && sd.bootstrap.update) ? `<p class="hint">${I('info')}Download the new release from GitHub and copy it to the card to update.</p>` : ''}</section>
      <section class="card glass">${cardHead('wand', 'Quick actions', 'Common jobs in one click', '', '#FF9F0A')}
        <div class="quick">
          <button type="button" class="quick-btn" data-act="task-backup" data-task="backup"><span class="qi" style="--tint:#30D158">${I('clock-arrow')}</span><span><b>Back up saves now</b><small>Zip every save to your PC</small></span>${I('chevron', 'qchev')}</button>
          <button type="button" class="quick-btn" data-act="nav-to" data-page="discover"><span class="qi" style="--tint:#BF5AF2">${I('sparkles')}</span><span><b>Find new games</b><small>Build a list from popular charts</small></span>${I('chevron', 'qchev')}</button>
          <button type="button" class="quick-btn" data-act="task-boxart" data-task="boxart"><span class="qi" style="--tint:#0A84FF">${I('photo')}</span><span><b>Fill missing box art</b><small>${c.boxart_missing ? `${c.boxart_missing} games need covers` : 'Every game has a cover'}</small></span>${I('chevron', 'qchev')}</button>
        </div></section></div>`;

    // Recently played
    const recent = (S.library || []).filter((g) => g.recent_rank != null).sort((a, b) => a.recent_rank - b.recent_rank);
    out += `<section class="card glass">${cardHead('gamepad', 'Recently played', recent.length ? 'From TWiLight Menu++’s history' : '', recent.length ? button('Library', { kind: 'plain', size: 'sm', act: 'nav-to', attrs: 'data-page="library"', icon: 'chevron' }) : '', '#FF375F')}
      ${S.library == null ? `<div class="strip">${[0, 1, 2, 3, 4].map(() => `<div class="strip-item">${skel(110, '124px', 14)}</div>`).join('')}</div>`
        : recent.length ? `<div class="strip stagger">${recent.map((g) => `<div class="strip-item" role="button" tabindex="0" data-act="lib-open" data-id="${esc(g.id)}" title="${esc(g.title)}">
          <div class="strip-cover">${cover(g)}</div><div class="strip-title">${esc(g.title)}</div><div class="strip-sub">${g.played ? `Played ${g.played}×` : 'Recently'}</div></div>`).join('')}</div>`
        : empty('gamepad', 'Nothing played yet', 'Games you launch from TWiLight Menu++ will show up here.')}</section>`;
    return out;
  };

  /* -------------------------------------------------------------- Discover */
  const LIST_STATES = {
    queued: ['Queued', 'green', 'check-circle'], duplicate: ['Already queued', 'gray', 'list'], owned: ['Already have', 'blue', 'square-grid'],
    region: ['Other region', 'orange', 'info'], unmatched: ['Not found', 'red', 'x-circle']
  };
  function feedRow(d, fresh) {
    const m = LIST_STATES[d.state] || [d.state, 'gray', 'info'];
    return `<div class="feed-row ${fresh ? 'fresh' : ''}"><span class="feed-ic c-${m[1]}">${I(m[2])}</span>
      <div class="feed-main"><div class="feed-title">${esc(d.title)}</div><div class="feed-detail">${esc(d.detail || '')}</div></div>
      ${sysBadge(d.system || '')}<span class="pill p-${m[1]}">${m[0]}</span></div>`;
  }
  function feedCounts() {
    const n = { queued: 0, owned: 0, duplicate: 0, region: 0, unmatched: 0 };
    S.listFeed.forEach((d) => { if (d.state in n) n[d.state]++; });
    return [['queued', 'Queued'], ['owned', 'Already have'], ['duplicate', 'Duplicate'], ['region', 'Region'], ['unmatched', 'Not found']]
      .map(([k, l]) => `<div class="counter c-${LIST_STATES[k][1]}"><span class="num">${n[k]}</span><small>${l}</small></div>`).join('');
  }

  PAGE_RENDER.discover = () => {
    const st = S.state; if (!st) return loadingPage('Discover');
    const s = st.settings || {};
    if (!S.disc) S.disc = { systems: (s.systems && s.systems.length ? s.systems : ['DS']).slice(), source: s.source || 'both', region: s.region || 'ALL', max: String(s.max || '30') };
    const D = S.disc;
    const running = busy() && S.task.name === 'list';
    const systems = st.systems || [];
    const wikiWarn = D.source !== 'vimm' && systems.some((x) => D.systems.includes(x.code) && !x.wikipedia);
    let out = pageHead('Discover', 'Find well-loved games and add them to your download queue.');
    if (!running) out += taskBanner();
    out += lsCard();
    out += `<section class="card glass build-card">
      ${cardHead('sparkles', 'Build a download list', 'Pick where to look — ROM Tools matches each title, skips what you already have and queues the rest.', '', '#BF5AF2')}
      <div class="form-grid">
        <div class="form-label">Systems</div>
        <div class="chip-row">${systems.map((x) => `<button type="button" class="chip-toggle ${D.systems.includes(x.code) ? 'on' : ''}" data-act="disc-sys" data-value="${esc(x.code)}" aria-pressed="${D.systems.includes(x.code)}" title="${esc(x.name)}">${D.systems.includes(x.code) ? I('check') : ''}<span>${esc(x.code)}</span><small>${esc(x.name)}</small></button>`).join('')}</div>
        <div class="form-label">Source</div>
        <div>${seg('disc-source', SOURCES, D.source, 'disc-source', { label: 'Source' })}${wikiWarn ? `<p class="hint">${I('info')}Some selected systems have no Wikipedia list — only Vimm will be used for them.</p>` : ''}</div>
        <div class="form-label">Region</div>
        <div>${seg('disc-region', REGIONS, D.region, 'disc-region', { label: 'Region' })}</div>
        <div class="form-label">Max per list</div>
        <div class="row gap">${stepper('disc-max', D.max === 'all' ? '∞' : D.max, 'disc-max', D.max === 'all')}<button type="button" class="chip-toggle ${D.max === 'all' ? 'on' : ''}" data-act="disc-all" aria-pressed="${D.max === 'all'}">${D.max === 'all' ? I('check') : ''}<span>All</span></button></div>
      </div>
      <div class="build-row">
        <button type="button" class="btn btn-primary btn-lg" data-act="disc-build" data-task="list">${I('sparkles')}<span class="btn-label">${running ? 'Building list…' : 'Build list'}</span></button>
        <span class="muted">${D.systems.length ? `${esc(D.systems.join(', '))} · ${esc(SOURCES.find((x) => x[0] === D.source)[1])} · ${D.region === 'ALL' ? 'any region' : 'USA only'} · ${D.max === 'all' ? 'no limit' : `up to ${esc(D.max)}`}` : 'Choose at least one system'}</span>
      </div></section>`;

    if (running || S.listFeed.length) {
      const p = overallFrac();
      out += `<section class="card glass feed-card">
        ${cardHead('list', running ? 'Matching titles…' : 'Last run', running ? esc(S.task.label || '') : `${plural(S.listFeed.length, 'title')} checked`, running ? ring(p, 30, 3.5, '', '') .replace('class="ring', 'id="disc-ring" class="ring') : '', '#0A84FF')}
        <div class="counters" id="feed-counts">${feedCounts()}</div>
        <div class="feed" id="feed-list">${S.listFeed.length ? S.listFeed.slice(0, 300).map((d) => feedRow(d)).join('') : `<div class="feed-empty">${ring(null, 22, 2.5)}<span>Fetching charts…</span></div>`}</div>
      </section>`;
    }
    if (S.listSummary && !running) {
      const sm = S.listSummary;
      const nums = [['queued', 'Queued', 'green'], ['duplicate', 'Already queued', 'gray'], ['have', 'Already have', 'blue'], ['region', 'Other region', 'orange'], ['unmatched', 'Not found', 'red'], ['errors', 'Errors', 'red']];
      out += `<section class="card glass summary-card">
        ${cardHead('check-circle', sm.queued ? `${plural(sm.queued, 'new game')} queued` : 'Nothing new to queue', sm.queued ? 'They’re waiting in Downloads.' : 'Everything on these lists is already on your card or in the queue.', '', '#30D158')}
        <div class="summary-nums">${nums.filter(([k]) => k !== 'errors' || sm.errors).map(([k, l, col]) => `<div class="sn c-${col}"><span class="num">${sm[k] || 0}</span><small>${l}</small></div>`).join('')}</div>
        <div class="row gap">${button('Go to Downloads', { kind: 'primary', icon: 'arrow-down-circle', act: 'nav-to', attrs: 'data-page="downloads"' })}${button('Clear', { kind: 'plain', act: 'disc-clear' })}</div>
      </section>`;
    }
    return out;
  };

  /* ----------------------------------------------------------------- Guide */
  // Each section: [icon, tint, title, intro, steps, page to open (optional), button label]
  const GUIDE = [
    ['info', '#0A84FF', 'Before you start',
      'ROM Tools looks after a Nintendo DS or DSi SD card that runs <b>TWiLight Menu++</b>, for every system a DSi can play: DS, GBA, Game Boy (Color), NES, SNES, Genesis, Master System, Game Gear, TurboGrafx-16 and Atari 2600/5200/7800.',
      ['Put your SD card in the PC. ROM Tools finds any card with TWiLight Menu++ on it by itself (the Home page shows it).',
        'Card not found? Pick its folder in <b>Settings → ROM folder</b>.',
        'No card reader? Use the DSi over Wi-Fi instead: see <b>Wireless</b> below.',
        'ROM Tools keeps its own files (download queue, settings, save backups, anything removed from the card) on this PC, so nothing is lost by accident.'],
      'home', 'Open Home'],
    ['sparkles', '#BF5AF2', 'Get games: build a list',
      'Let ROM Tools pick popular games for you.',
      ['Open <b>Discover</b> and choose one or more systems (DS, GBA…).',
        'Choose a source: <b>Wikipedia</b> (all-time best sellers), <b>Vimm</b> (most downloaded this month) or both, plus a region and how many games.',
        'Click <b>Build list</b>. Games you already have are skipped; the rest go to the download queue.'],
      'discover', 'Open Discover'],
    ['magnifier', '#FF9F0A', 'Get games: search by name',
      'Know exactly what you want? Search for it.',
      ['On <b>Discover</b>, in <b>Search lolroms</b>, pick the system and type part of the name (for example <i>mario kart</i>), then press Enter.',
        'Every version is listed with its region, revision and size. Normal releases come first; betas, demos and pirate copies are marked.',
        'Click <b>Add</b> on the one you want, or tick several and click <b>Add to queue</b>. “Have it” means it’s already on your card.'],
      'discover', 'Search now'],
    ['arrow-down-circle', '#30D158', 'Download',
      'Everything you queued waits on the Downloads page.',
      ['Open <b>Downloads</b> and click <b>Download all pending</b>.',
        'Each game is downloaded, unpacked and put in the right folder on the card (for example <code>roms/nds</code>). Your saves are backed up first (over Wi-Fi, once a day).',
        'You can stop at any time; the next run carries on where it left off. Remove entries you don’t want by ticking them.'],
      'downloads', 'Open Downloads'],
    ['square-grid', '#FF375F', 'Your games',
      'See what’s on the card.',
      ['<b>Library</b> shows every game with its box art, save, cheats and how often you played it.',
        'Click a game for details. Removing a game moves it to a folder on the PC, it’s never deleted.'],
      'library', 'Open Library'],
    ['clock-arrow', '#64D2FF', 'Saves',
      'Keep your progress safe.',
      ['On <b>Saves</b>, click <b>Back up now</b>. A backup is only made when something changed.',
        'To go back, open a backup, tick the saves you want and click <b>Restore selected…</b>. A safety backup is made first.'],
      'saves', 'Open Saves'],
    ['sd-card', '#FFD60A', 'SD card care',
      'Make TWiLight Menu++ look and work its best.',
      ['<b>Box art</b>: fills in missing covers for your games.',
        '<b>Cheats</b>: installs the cheat database (<code>usrcheat.dat</code>, or the zip it comes in).',
        '<b>Clean-up</b>: finds leftovers, empty folders and stray files. Anything removed is backed up on the PC.'],
      'sd', 'Open SD Card'],
    ['folder', '#AC8E68', 'Files',
      'A file manager for the card, or for the DSi over Wi-Fi.',
      ['Browse folders, make new ones, rename, delete (deleted items are kept on the PC), and unzip archives.',
        'Drag files or folders from Windows onto the list to copy them in, or onto a folder to put them there. Drag items onto a folder or the path bar to move them.',
        'Use <b>Copy to this PC</b> to get files off the card.'],
      'files', 'Open Files'],
    ['wifi', '#5E5CE6', 'Wireless: no card reader needed',
      'Send games and manage saves on the DSi over your home Wi-Fi.',
      ['Copy <code>scpDS.nds</code> (it comes with ROM Tools) to your SD card once, for example into <code>roms/nds</code>.',
        'On the DSi, open <b>scpDS</b> from TWiLight Menu++ and keep the lid open. It uses the Wi-Fi saved in the DSi’s System Settings.',
        'On <b>Wireless</b>, click <b>Find my DSi</b> (or type the IP shown on the DSi’s top screen).',
        'With no card in the PC, the whole app switches to the DSi by itself: downloads, saves, box art and cheats go over Wi-Fi. It’s slower than a card reader (about a minute and a half for a 64 MB game).'],
      'wireless', 'Open Wireless'],
    ['gear', '#8E8E93', 'Make it yours',
      'Change how ROM Tools looks and behaves.',
      ['<b>Settings</b> has the style (Flat or Glass), light/dark theme, accent colour, download speed and automatic steps (backups, box art, deleting archives after install).'],
      'settings', 'Open Settings'],
    ['warning', '#FF453A', 'If something goes wrong',
      '',
      ['<b>“Not found on lolroms”</b>: the exact title isn’t there. Search for it by name and pick a version yourself.',
        '<b>DSi not found</b>: the PC and the DSi must be on the same Wi-Fi, scpDS must be open and the lid open. Try typing the IP.',
        '<b>Windows warns about the app</b> the first time: click <i>More info</i>, then <i>Run anyway</i> (the app isn’t signed).',
        'Open the <b>Activity log</b> at the bottom of the window to see what happened; its copy button helps when asking for help. Everything is also saved in <code>activity.log</code> in the <code>vimm_queue</code> folder of ROM Tools’ data (Documents\\ROM Tools for the .exe).'],
      '', ''],
  ];
  PAGE_RENDER.guide = () => {
    let out = pageHead('Guide', 'How to use ROM Tools, step by step.');
    out += `<div class="guide">${GUIDE.map(([icon, tint, title, intro, steps, page, label], i) => `
      <section class="card glass guide-card">
        ${cardHead(icon, `<span class="guide-n">${i + 1}</span>${title}`, intro, page ? button(label, { kind: 'plain', size: 'sm', act: 'nav-to', attrs: `data-page="${page}"`, icon: 'chevron' }) : '', tint)}
        <ol class="guide-steps">${steps.map((t) => `<li>${t}</li>`).join('')}</ol>
      </section>`).join('')}
      <p class="hint guide-foot">${I('info')}Only download games you have the right to. ROM Tools never deletes your games or saves: anything it removes is kept on this PC.</p>
    </div>`;
    return out;
  };

  /* ---------------------------------------------------- lolroms search */
  function lsState() {
    if (!S.ls) {
      const sys = ((S.state && S.state.systems) || []).filter((x) => x.lolroms);
      const pref = (S.disc && S.disc.systems[0]) || 'DS';
      S.ls = { system: sys.some((x) => x.code === pref) ? pref : (sys[0] || {}).code || 'DS', q: '', loading: false, results: null, more: false, error: null, lastQ: '', sel: new Set() };
    }
    return S.ls;
  }
  function lsCard() {
    const L = lsState();
    const systems = ((S.state && S.state.systems) || []).filter((x) => x.lolroms);
    return `<section class="card glass ls-card">
      ${cardHead('magnifier', 'Search lolroms', 'Look up any game by name and pick exactly which version to download.', '', '#FF9F0A')}
      <div class="ls-bar">
        <label class="select-pill">${I('square-grid')}<span class="sr-only">System</span><select data-change="ls-system" aria-label="System">${systems.map((x) => `<option value="${esc(x.code)}" ${x.code === L.system ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>${I('chevron-down', 'sel-chev')}</label>
        <label class="search ls-search">${I('magnifier')}<input id="ls-q" type="search" placeholder="Game name, e.g. mario kart" value="${esc(L.q)}" data-input="ls-q" aria-label="Game name" autocomplete="off"></label>
        ${button('Search', { kind: 'primary', icon: 'magnifier', act: 'ls-go', attrs: `id="ls-go" ${L.loading ? 'disabled' : ''}` })}
      </div>
      <div id="ls-results">${lsResults()}</div>
    </section>`;
  }
  function lsRow(r, i) {
    const L = S.ls, sel = L.sel.has(r.file), locked = r.queued || r.installed;
    const sub = [(r.regions || []).join(', '), ...(r.tags || []), r.size].filter(Boolean).map(esc).join(' · ');
    const status = r.installed ? ['Installed', 'green'] : r.queued ? ['Queued', 'accent'] : r.have ? ['Have it', 'blue'] : null;
    return `<div class="qrow ${sel ? 'selected' : ''}" title="${esc(r.file)}">
      <label class="check" title="Select"><input type="checkbox" data-change="ls-sel" data-i="${i}" ${sel ? 'checked' : ''} ${locked ? 'disabled' : ''} aria-label="Select ${esc(r.title)}"><span class="cbox">${I('check')}</span></label>
      ${qCover(r.title)}
      <div class="qmain"><div class="qtitle">${esc(r.title)}</div><div class="qsub">${sub || '&nbsp;'}</div></div>
      <div class="qbadges">${r.unusual ? badge('Beta / demo / pirate', 'ls-odd') : ''}</div>
      <div class="qstatus">${status ? `<span class="pill p-${status[1]}">${status[0]}</span>` : button('Add', { kind: 'glass', size: 'sm', icon: 'plus', act: 'ls-add-one', attrs: `data-i="${i}"`, aria: `Add ${r.title} to the queue` })}</div>
      <div class="qlinks"></div>
    </div>`;
  }
  function lsResults() {
    const L = S.ls;
    if (L.loading) return `<div class="ls-note">${ring(null, 22, 2.5)}<span>Searching lolroms… the first search for a system reads its whole list, so it takes a few seconds.</span></div>`;
    if (L.error) return `<p class="hint ls-err">${I('warning')}${esc(L.error)}</p>`;
    if (!L.results) return `<p class="hint">${I('info')}Every release is listed: pick the region or revision you want. Added games wait in Downloads like the rest of the queue.</p>`;
    if (!L.results.length) return `<p class="hint">${I('info')}Nothing on lolroms matches “${esc(L.lastQ)}”. Try fewer or different words.</p>`;
    const free = L.results.filter((r) => !r.queued && !r.installed);
    const n = L.sel.size;
    return `<div class="ls-head"><label class="check" title="Select all"><input type="checkbox" data-change="ls-selall" ${n && n === free.length ? 'checked' : ''} ${free.length ? '' : 'disabled'} aria-label="Select all results"><span class="cbox">${I('check')}</span></label>
        <span class="muted">${plural(L.results.length, 'result')}${L.more ? ' (showing the best matches; add more words to narrow it down)' : ''}</span>
        <span class="ls-head-r">${button(n ? `Add ${n} to queue` : 'Add selected', { kind: 'primary', size: 'sm', icon: 'plus', act: 'ls-add-sel', disabled: !n })}</span></div>
      <div class="qlist ls-list">${L.results.map(lsRow).join('')}</div>`;
  }
  function lsUpdate() {
    const box = $('#ls-results'); if (box) box.innerHTML = lsResults();
    const go = $('#ls-go'); if (go) go.disabled = !!S.ls.loading;
  }
  async function lsSearch() {
    const L = lsState();
    const q = (($('#ls-q') || {}).value || L.q).trim();
    L.q = q;
    if (q.replace(/[^a-z0-9]/gi, '').length < 2) { toast('Type at least 2 letters of the game’s name', { kind: 'warn', timeout: 2000 }); return; }
    L.loading = true; L.error = null; L.sel = new Set(); lsUpdate();
    try {
      const r = await api(`/api/lolroms/search?system=${encodeURIComponent(L.system)}&q=${encodeURIComponent(q)}`);
      L.results = r.results || []; L.more = !!r.more; L.lastQ = r.query || q;
    } catch (e) {
      L.results = null; L.error = e.message;
    } finally {
      L.loading = false; lsUpdate();
    }
  }
  async function lsAdd(rows) {
    if (!rows.length) return;
    try {
      const r = await api('/api/queue/add', { method: 'POST', body: { items: rows.map((x) => ({ system: x.system, file: x.file, url: x.url })) } });
      rows.forEach((x) => { x.queued = true; S.ls.sel.delete(x.file); });
      lsUpdate();
      const msg = r.added ? `${plural(r.added, 'game')} added to the download queue` : 'Already in the queue';
      toast(msg, { kind: 'ok', icon: 'check-circle', action: r.added ? { label: 'Go to Downloads', run: () => navigate('downloads') } : null });
    } catch (e) {
      toast(e.status === 409 ? 'Wait for the running task to finish, then add them' : e.message, { kind: e.status === 409 ? 'warn' : 'error' });
    }
  }

  /* ------------------------------------------------------------- Downloads */
  const Q_FILTERS = [['pending', 'Pending', (e) => e.status === 'pending'], ['installed', 'Installed', (e) => e.status === 'sorted'], ['notfound', 'Not found', (e) => e.status === 'no-match'], ['dup', 'Duplicates', (e) => e.status === 'duplicate'], ['all', 'All', () => true]];
  const Q_STATUS = { pending: ['Pending', 'accent'], sorted: ['Installed', 'green'], duplicate: ['Duplicate', 'gray'], 'no-match': ['Not found', 'orange'] };
  const LIVE = {
    matching: ['Matching', 'blue', true], downloading: ['Downloading', 'accent', true], installing: ['Installing', 'purple', true],
    done: ['Done', 'green', false, 'check'], owned: ['Already have', 'blue', false, 'check'], missing: ['Not found', 'orange', false, 'warning'],
    failed: ['Failed', 'red', false, 'x'], skipped: ['Dry run', 'gray', false, 'info']
  };
  function livePill(state, detail) {
    const m = LIVE[state] || [state, 'gray'];
    return `<span class="pill p-${m[1]} ${m[2] ? 'live' : ''}" title="${esc(detail || '')}">${m[2] ? '<span class="spinner"></span>' : (m[3] ? I(m[3]) : '')}${m[0]}</span>`;
  }
  function qRow(e) {
    const live = S.dl.states[e.id];
    const st = Q_STATUS[e.status] || [e.status, 'gray'];
    const sel = S.q.sel.has(e.id);
    const sub = [e.list_title && e.list_title !== e.title ? `“${esc(e.list_title)}”` : '', (e.regions || []).map(esc).join(', ')].filter(Boolean).join(' · ');
    return `<div class="qrow ${sel ? 'selected' : ''}" data-id="${esc(e.id)}">
      <label class="check" title="Select"><input type="checkbox" data-change="q-sel" data-id="${esc(e.id)}" ${sel ? 'checked' : ''} aria-label="Select ${esc(e.title)}"><span class="cbox">${I('check')}</span></label>
      ${qCover(e.title)}
      <div class="qmain"><div class="qtitle">${esc(e.title)}</div><div class="qsub">${sub || '&nbsp;'}</div></div>
      <div class="qbadges">${sysBadge(e.system)}${srcBadge(e)}</div>
      <div class="qstatus">${live ? livePill(live.state, live.detail) : `<span class="pill p-${st[1]}">${st[0]}</span>`}</div>
      <div class="qlinks">${e.info_url ? `<a class="icon-btn" href="${esc(e.info_url)}" target="_blank" rel="noopener noreferrer" title="Open article" aria-label="Open article for ${esc(e.title)}">${I('external-link')}</a>` : ''}</div>
    </div>`;
  }
  function qFiltered() {
    const entries = (S.queue && S.queue.entries) || [];
    const f = Q_FILTERS.find((x) => x[0] === S.q.filter) || Q_FILTERS[0];
    const q = S.q.q.trim().toLowerCase();
    return entries.filter((e) => (f[2](e) || (S.q.filter === 'pending' && S.dl.states[e.id])) &&
      (!q || `${e.title} ${e.list_title || ''} ${e.system}`.toLowerCase().includes(q)));
  }
  function renderQList() {
    if (!S.queue) return `<div class="qlist">${[0, 1, 2, 3, 4, 5].map(() => `<div class="qrow skel-row">${skel(20, '20px', 6)}${skel(40, '40px', 10)}<div style="flex:1">${skel(14, '50%', 6)}<div style="height:6px"></div>${skel(10, '30%', 5)}</div>${skel(22, '80px', 11)}</div>`).join('')}</div>`;
    const rows = qFiltered();
    if (!rows.length) {
      const msg = {
        pending: ['Queue is empty', 'Build a list on Discover to find games worth downloading.', button('Find new games', { kind: 'primary', icon: 'sparkles', act: 'nav-to', attrs: 'data-page="discover"' })],
        installed: ['Nothing installed yet', 'Games you download from the queue will be listed here.'],
        notfound: ['No missing titles', 'Every title on your lists matched a download.'],
        dup: ['No duplicates', 'Nothing was queued twice.'], all: ['Queue is empty', 'Build a list on Discover to get started.']
      }[S.q.filter];
      return `<div class="qlist">${S.q.q ? empty('magnifier', 'No matches', `Nothing in this view matches “${esc(S.q.q)}”.`) : empty('arrow-down-circle', msg[0], msg[1], msg[2])}</div>`;
    }
    const allSel = rows.every((e) => S.q.sel.has(e.id));
    return `<div class="qlist">
      <div class="qhead"><label class="check" title="Select all"><input type="checkbox" data-change="q-selall" ${allSel ? 'checked' : ''} aria-label="Select all shown"><span class="cbox">${I('check')}</span></label>
        <span>${plural(rows.length, 'entry', 'entries')}</span><span class="spacer"></span>${S.q.sel.size ? `<span class="muted">${S.q.sel.size} selected</span>` : ''}</div>
      ${rows.map(qRow).join('')}</div>`;
  }
  function dlCard() {
    const p = S.progress, t = S.task;
    if (S.dl.dry) {
      return `<section class="card glass-strong nowdl" id="dlcard">
      <div class="nowdl-head">${ring(overallFrac(), 54, 5, '', 'dl-ring')}
        <div class="nowdl-text"><div class="eyebrow">Dry run · nothing is downloaded</div><div class="nowdl-file">Matching queued titles…</div><div class="nowdl-title" id="dl-title"></div></div>
        ${button('Stop', { kind: 'danger', icon: 'stop', act: 'cancel', size: 'sm' })}</div>
      ${bar(overallFrac() || 0, 'bar-lg', 'dl-bar')}
      <div class="nowdl-stats"><div><small>Checked</small><span class="num" id="dl-overall">${t && t.progress ? `${t.progress.done} of ${t.progress.total}` : '—'}</span></div></div></section>`;
    }
    const f = p && p.total ? p.done / p.total : 0;
    const wifi = !!(t && (/^wifi_/.test(t.name) || FILE_XFER.includes(t.name)));
    return `<section class="card glass-strong nowdl" id="dlcard">
      <div class="nowdl-head">${ring(overallFrac(), 54, 5, '', 'dl-ring')}
        <div class="nowdl-text"><div class="eyebrow xfer-eyebrow" id="dl-eyebrow" data-dir="${esc((p && p.direction) || '')}">${xferEyebrow(p)}</div><div class="nowdl-file" id="dl-file">${esc(p ? p.label : wifi ? 'Connecting to the DSi…' : 'Matching titles…')}</div><div class="nowdl-title" id="dl-title"></div></div>
        ${button('Stop', { kind: 'danger', icon: 'stop', act: 'cancel', size: 'sm' })}</div>
      ${bar(f, 'bar-lg', 'dl-bar')}
      <div class="nowdl-stats">
        <div><small>${xferDoneLabel(p)}</small><span class="num" id="dl-bytes">${p ? `${fmtBytes(p.done)} of ${fmtBytes(p.total)}` : '—'}</span></div>
        <div><small>Speed</small><span class="num" id="dl-speed">${p ? fmtSpeed(p.speed) : '—'}</span></div>
        <div><small>Time left</small><span class="num" id="dl-eta">${p ? fmtEta(p.eta) : '—'}</span></div>
        <div><small>${wifi ? 'Link' : 'Connections'}</small><span class="num" id="dl-conn">${connText(p)}</span></div>
        <div><small>Overall</small><span class="num" id="dl-overall">${t && t.progress ? `${t.progress.done} of ${t.progress.total}` : '—'}</span></div>
      </div></section>`;
  }
  function xferDoneLabel(p) {
    const d = p && p.direction, n = S.task && S.task.name;
    if (d === 'up' || (!d && n && n.startsWith('wifi_') && n !== 'wifi_send')) return 'Sent';
    if (d === 'down') return 'Received';
    if (d === 'local' || (n && FILE_XFER.includes(n))) return 'Copied';
    return 'Downloaded';
  }
  function xferEyebrow(p) {
    const t = S.task, wifi = !!(t && /^wifi_/.test(t.name));
    const d = p && p.direction;
    if (d === 'local') return `<span class="dir">${I('arrow-right-doc')}</span>${t && t.name === 'files_download' ? 'Copying to this PC' : 'Copying to the SD card'}`;
    if (!p && t && FILE_XFER.includes(t.name)) return 'Getting ready…';
    if (d === 'up') return `<span class="dir up">${I('arrow-up')}</span>Sending to the DSi`;
    if (d === 'down') return `<span class="dir down">${I('arrow-down')}</span>Copying from the DSi`;
    return wifi ? 'Downloading on this PC' : 'Now downloading';
  }
  function connText(p) {
    if (p && p.direction === 'local') return 'This PC';
    if (p && p.direction) return 'Wi-Fi';
    if (S.task && FILE_XFER.includes(S.task.name)) return fmState().src === 'dsi' ? 'Wi-Fi' : 'This PC';
    if (p) return String(p.connections ?? '—');
    return S.task && /^wifi_/.test(S.task.name) ? 'Wi-Fi' : String(settings().connections || '—');
  }
  function patchDlCard() {
    const p = S.progress, t = S.task;
    if (!$('#dlcard')) { if (wantsXferCard()) scheduleRender(); return; }
    const eb = $('#dl-eyebrow');
    if (eb && p && eb.dataset.dir !== (p.direction || '')) { eb.dataset.dir = p.direction || ''; eb.innerHTML = xferEyebrow(p); }
    setRing($('#dlcard .dl-ring'), overallFrac());
    const set = (id, v) => { const el = document.getElementById(id); if (el && el.textContent !== v) el.textContent = v; };
    if (p && !S.dl.dry) {
      set('dl-file', p.label || '');
      const dl = $('#dlcard .nowdl-stats small'); if (dl && dl.textContent !== xferDoneLabel(p)) dl.textContent = xferDoneLabel(p);
      set('dl-bytes', `${fmtBytes(p.done)} of ${fmtBytes(p.total)}`);
      set('dl-speed', fmtSpeed(p.speed)); set('dl-eta', fmtEta(p.eta)); set('dl-conn', connText(p));
      const b = $('#dl-bar'); if (b) { b.style.width = `${(clamp(p.total ? p.done / p.total : 0, 0, 1) * 100).toFixed(2)}%`; b.parentElement.setAttribute('aria-valuenow', Math.round(p.total ? (p.done / p.total) * 100 : 0)); }
    }
    if (t && t.progress) set('dl-overall', `${t.progress.done} of ${t.progress.total}`);
    if (S.dl.dry) { const b = $('#dl-bar'); if (b) b.style.width = `${((overallFrac() || 0) * 100).toFixed(2)}%`; }
  }

  PAGE_RENDER.downloads = () => {
    const st = S.state;
    const entries = (S.queue && S.queue.entries) || [];
    const count = (fn) => entries.filter(fn).length;
    const pending = count((e) => e.status === 'pending');
    const conn = settings().connections || 4;
    const running = busy() && S.task.name === 'download';
    let out = pageHead('Downloads', S.queue ? `Queue updated ${esc(fmtWhen(S.queue.updated))} · ${plural(pending, 'game')} pending` : 'Loading queue…',
      `<label class="mini-slider" title="Parallel connections per file"><span>Connections</span><input type="range" min="1" max="8" step="1" value="${conn}" data-input="conn" style="--pct:${((conn - 1) / 7) * 100}%" aria-label="Connections per file"><b class="num" id="conn-val">${conn}</b></label>`);
    out += `<div class="toolbar">
      ${seg('q-filter', Q_FILTERS.map(([k, l, fn]) => [k, `${l}<span class="seg-count">${count(fn)}</span>`]), S.q.filter, 'q-filter', { label: 'Filter queue' })}
      <label class="search">${I('magnifier')}<input id="q-search" type="search" placeholder="Search queue" value="${esc(S.q.q)}" data-input="q-search" aria-label="Search queue"></label>
      <span class="spacer"></span>
      ${S.q.sel.size ? button(`Remove ${S.q.sel.size} from queue`, { kind: 'danger', icon: 'trash', act: 'q-remove' }) : ''}
      ${button('Dry run', { kind: 'glass', icon: 'checklist', act: 'dl-dry', task: 'download', attrs: `data-dry="1" ${pending ? '' : 'data-off'}`, title: 'Match titles without downloading' })}
      ${wifiOn() && !viaWifi() ? button('Send to DSi', { kind: 'glass', icon: 'wifi', act: 'wl-send', task: 'wifi_send', attrs: pending ? '' : 'data-off', title: 'Download pending games and send them to the DSi over Wi-Fi' }) : ''}
      <button type="button" class="btn btn-primary" data-act="dl-start" data-task="download" data-dry="0" ${pending ? '' : 'data-off'}>${I('arrow-down-circle')}<span class="btn-label">${running && !S.dl.dry ? 'Downloading…' : `${viaWifi() ? 'Download & send to DSi' : 'Download all pending'}${pending ? ` (${pending})` : ''}`}</span></button>
    </div>`;
    if (wantsXferCard()) out += dlCard();
    else if (busy()) out += taskBanner();
    if (!running && S.dl.summary) {
      const s = S.dl.summary;
      out += `<div class="result-strip glass">${I('check-circle')}<span><b>Last run${S.dl.dry ? ' (dry run)' : ''}:</b> ${S.dl.dry ? `${s.matched || 0} matched` : `${s.installed || 0} installed`} · ${s.owned || 0} already owned · ${s.missing || 0} not found · ${s.failed || 0} failed</span><button type="button" class="icon-btn" data-act="dl-sum-clear" aria-label="Dismiss">${I('x')}</button></div>`;
    }
    out += `<section class="card glass list-card" id="q-list">${renderQList()}</section>`;
    void st;
    return out;
  };

  /* --------------------------------------------------------------- Library */
  const LIB_FILTERS = [['all', 'All', () => true], ['save', 'Has save', (g) => g.save && g.save.exists], ['noart', 'No box art', (g) => !g.boxart_url && !g.homebrew], ['cheats', 'Cheats', (g) => g.cheats], ['homebrew', 'Homebrew', (g) => g.homebrew]];
  const LIB_SORTS = [['title', 'Title'], ['recent', 'Recently played'], ['played', 'Most played'], ['size', 'Size']];
  function libItems() {
    const L = S.lib, games = S.library || [];
    const f = LIB_FILTERS.find((x) => x[0] === L.filter) || LIB_FILTERS[0];
    const q = L.q.trim().toLowerCase();
    const out = games.filter((g) => f[2](g) && (!q || `${g.title} ${g.banner_title || ''} ${g.code || ''} ${g.file}`.toLowerCase().includes(q)));
    const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    const sorts = {
      title: byTitle,
      recent: (a, b) => ((a.recent_rank ?? 1e9) - (b.recent_rank ?? 1e9)) || (b.played - a.played) || byTitle(a, b),
      played: (a, b) => (b.played - a.played) || byTitle(a, b),
      size: (a, b) => (b.size - a.size) || byTitle(a, b)
    };
    return out.sort(sorts[L.sort] || byTitle);
  }
  function gameBadges(g) {
    return `${g.save && g.save.exists ? `<span class="gb" title="Has a save file">${I('save')}</span>` : ''}${g.cheats ? `<span class="gb" title="Cheats available">${I('bolt')}</span>` : ''}`;
  }
  function gridCard(g, i) {
    const sel = S.lib.sel.has(g.id);
    return `<div class="gcard ${sel ? 'selected' : ''} ${S.lib.selecting ? 'selecting' : ''}" role="button" tabindex="0" data-act="lib-card" data-id="${esc(g.id)}" aria-label="${esc(g.title)}" ${S.lib.selecting ? `aria-pressed="${sel}"` : ''} style="--i:${Math.min(i, 24)}">
      <div class="gcover">${cover(g)}<div class="gbadges">${gameBadges(g)}</div>${g.played ? `<span class="gplayed num">${g.played}×</span>` : ''}${S.lib.selecting ? `<span class="gcheck">${I('check')}</span>` : ''}</div>
      <div class="gtitle">${esc(g.title)}</div>
      <div class="gsub">${g.homebrew ? 'Homebrew' : esc(g.code || '')} · <span class="num">${fmtBytes(g.size)}</span></div></div>`;
  }
  function listRow(g, i) {
    const sel = S.lib.sel.has(g.id);
    return `<div class="lrow ${sel ? 'selected' : ''}" role="button" tabindex="0" data-act="lib-card" data-id="${esc(g.id)}" aria-label="${esc(g.title)}" style="--i:${Math.min(i, 24)}">
      ${S.lib.selecting ? `<span class="lcheck ${sel ? 'on' : ''}">${I('check')}</span>` : ''}
      <div class="lcover">${cover(g)}</div>
      <div class="lmain"><div class="ltitle">${esc(g.title)}</div><div class="lsub">${esc((g.banner_title || '').split('\n').slice(1).join(' ') || g.folder)}</div></div>
      <span class="lcode mono">${g.homebrew ? badge('Homebrew', 'purple') : esc(g.code || '')}</span>
      <span class="lreg">${esc((g.regions || []).join(', ') || '—')}</span>
      <span class="lbadges">${gameBadges(g)}</span>
      <span class="lplayed num">${g.played ? `${g.played}×` : '—'}</span>
      <span class="lsize num">${fmtBytes(g.size)}</span></div>`;
  }
  function renderLibItems() {
    if (S.library == null) return `<div class="lib-grid">${Array.from({ length: 12 }, () => `<div class="gcard skel-card">${skel(0, '100%', 16).replace('height:0px;', 'aspect-ratio:128/115;')}${skel(13, '80%', 6)}${skel(10, '50%', 5)}</div>`).join('')}</div>`;
    const items = libItems();
    if (!S.library.length && viaWifi()) return empty('wifi', 'No games read from the DSi yet', 'Open scpDS on the DSi, then read its games over Wi-Fi.', button('Read the DSi’s games', { kind: 'primary', icon: 'refresh', act: 'wl-scan', task: 'wifi_scan' }));
    if (!S.library.length) return empty('square-grid', S.state && S.state.sd && !S.state.sd.present ? 'SD card not connected' : 'No games yet', 'Games in the DS folders on your card show up here.', button('Find new games', { kind: 'primary', icon: 'sparkles', act: 'nav-to', attrs: 'data-page="discover"' }));
    if (!items.length) return empty('magnifier', 'No matching games', S.lib.q ? `Nothing matches “${esc(S.lib.q)}”.` : 'Try a different filter.', button('Show all', { act: 'lib-reset', kind: 'glass' }));
    if (S.lib.view === 'list') {
      return `<div class="lib-list card glass"><div class="lhead">${S.lib.selecting ? '<span class="lcheck-sp"></span>' : ''}<span class="lcover-sp"></span><span class="lmain">Title</span><span class="lcode">Code</span><span class="lreg">Region</span><span class="lbadges">Extras</span><span class="lplayed">Played</span><span class="lsize">Size</span></div>${items.map(listRow).join('')}</div>`;
    }
    return `<div class="lib-grid">${items.map(gridCard).join('')}</div>`;
  }

  PAGE_RENDER.library = () => {
    const L = S.lib, games = S.library || [];
    const total = games.reduce((a, g) => a + (g.size || 0), 0);
    const counts = Object.fromEntries(LIB_FILTERS.map(([k, , fn]) => [k, games.filter(fn).length]));
    let out = pageHead('Library', S.library ? `${plural(games.length, 'game')} · <span class="num">${fmtBytes(total)}</span> on ${viaWifi() ? 'the DSi (over Wi-Fi)' : 'the card'}` : 'Loading…',
      seg('lib-view', [['grid', I('square-grid'), 'aria-label="Grid view" title="Grid"'], ['list', I('list'), 'aria-label="List view" title="List"']], L.view, 'lib-view', { cls: 'seg-icons', label: 'View' }) +
      (viaWifi() ? button('Read again', { kind: 'glass', icon: 'refresh', act: 'wl-scan', task: 'wifi_scan' })
        : button(L.selecting ? 'Done' : 'Select', { kind: L.selecting ? 'tinted' : 'glass', icon: L.selecting ? 'check' : 'checklist', act: 'lib-select' })));
    out += `<div class="toolbar wrap">
      <label class="search">${I('magnifier')}<input id="lib-search" type="search" placeholder="Search games" value="${esc(L.q)}" data-input="lib-search" aria-label="Search games"></label>
      <div class="chip-row">${LIB_FILTERS.map(([k, l]) => `<button type="button" class="chip-toggle sm ${L.filter === k ? 'on' : ''}" data-act="lib-filter" data-value="${k}" aria-pressed="${L.filter === k}"><span>${l}</span><small class="num">${counts[k]}</small></button>`).join('')}</div>
      <span class="spacer"></span>
      <label class="select-pill">${I('filter')}<span class="sr-only">Sort by</span><select data-change="lib-sort" aria-label="Sort by">${LIB_SORTS.map(([k, l]) => `<option value="${k}" ${L.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${I('chevron-down', 'sel-chev')}</label>
    </div>`;
    out += `<div id="lib-items">${renderLibItems()}</div>`;
    return out;
  };

  function renderSelbar() {
    let bar = $('#selbar');
    const show = S.page === 'library' && S.lib.selecting;
    if (!show) { if (bar) bar.classList.remove('show'); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'selbar'; bar.className = 'selbar glass-strong'; $('#main').appendChild(bar); }
    const n = S.lib.sel.size;
    bar.innerHTML = `<span class="sel-count"><b class="num">${n}</b> selected</span>
      ${button('Select all', { kind: 'plain', size: 'sm', act: 'lib-selall' })}
      ${button(n ? `Remove ${n} from card…` : 'Remove from card…', { kind: 'danger', size: 'sm', icon: 'trash', act: 'lib-bulk-remove', task: 'delete_games', attrs: n ? '' : 'data-off' })}
      ${button('Cancel', { kind: 'glass', size: 'sm', act: 'lib-select' })}`;
    requestAnimationFrame(() => bar.classList.add('show'));
    syncTaskButtons();
  }

  function openGameSheet(id) {
    const g = (S.library || []).find((x) => x.id === id); if (!g) return;
    const base = settings().base_dir || '';
    const [bt1, ...btRest] = (g.banner_title || '').split('\n');
    const info = [
      ['Game code', g.code ? `<span class="mono">${esc(g.code)}</span>` : 'Homebrew'],
      ['Size', `<span class="num">${fmtBytes(g.size)}</span>`],
      ['Save', g.save && g.save.exists ? (g.remote ? 'Yes, on the DSi' : `${fmtBytes(g.save.size)} · ${esc(fmtWhen(g.save.modified))}`) : 'No save yet'],
      ['Cheats', g.remote ? 'Shown with the card in this PC' : g.cheats ? `${I('check', 'inline-ok')} In the cheat database` : 'None'],
      ['Played', g.played ? `${g.played} time${g.played === 1 ? '' : 's'}${g.recent_rank ? ` · #${g.recent_rank} most recent` : ''}` : 'Never'],
      ['Folder', `<span class="mono">${esc(g.folder)}</span>`]
    ];
    openSheet({
      cls: 'sheet-game',
      body: `<div class="game-detail">
        <div class="gd-cover">${g.boxart_url ? `<img class="cover-img" src="${esc(g.boxart_url)}" alt="Box art for ${esc(g.title)}" data-fallback="${esc(g.icon_url || '')}" data-h="${hue(g.title)}">` : iconTile(g)}
          ${g.icon_url && g.boxart_url ? `<div class="gd-icon"><img class="pix" src="${esc(g.icon_url)}" alt="Banner icon"></div>` : ''}</div>
        <div class="gd-info">
          <div class="eyebrow">${g.homebrew ? 'Homebrew' : 'Nintendo DS'}</div>
          <h2 class="gd-title" id="sheet-title">${esc(bt1 || g.title)}</h2>
          ${btRest.length ? `<div class="gd-pub">${esc(btRest.join(' · '))}</div>` : ''}
          ${bt1 && bt1 !== g.title ? `<div class="gd-file-title">${esc(g.title)}</div>` : ''}
          <div class="chips">${(g.regions || []).map((r) => `<span class="chip">${esc(r)}</span>`).join('')}${(g.tags || []).map((t) => `<span class="chip tint">${esc(t)}</span>`).join('')}</div>
          <dl class="info-grid">${info.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
          <div class="path-box mono" title="${esc(g.remote ? g.path : joinPath(base, g.id))}">${esc(g.remote ? `DSi: ${g.path}` : joinPath(base, g.id))}</div>
        </div></div>`,
      actions: g.remote ? [{ spacer: true }, { label: 'Done', kind: 'primary' }] : [
        { label: 'Open folder', icon: 'folder', kind: 'glass', keep: true, run: () => openPath(joinPath(base, g.folder)) },
        { spacer: true },
        { label: 'Remove from card…', icon: 'trash', kind: 'danger', task: 'delete_games', run: () => { setTimeout(() => confirmRemoveGames([g.id]), 260); } },
        { label: 'Done', kind: 'primary' }
      ]
    });
  }

  async function confirmRemoveGames(ids) {
    const games = (S.library || []).filter((g) => ids.includes(g.id));
    if (!games.length) return;
    const withSave = games.filter((g) => g.save && g.save.exists).length;
    const size = games.reduce((a, g) => a + g.size, 0);
    const list = games.slice(0, 6).map((g) => `<li>${esc(g.title)}</li>`).join('') + (games.length > 6 ? `<li class="muted">and ${games.length - 6} more…</li>` : '');
    const el = await confirmSheet({
      title: games.length === 1 ? `Remove “${games[0].title}” from the card?` : `Remove ${games.length} games from the card?`,
      icon: 'trash', tint: '#FF453A',
      message: `The game file${games.length === 1 ? ' is' : 's are'} moved off the card into a dated <b>removed</b> folder on your PC — nothing is deleted, and you can copy ${games.length === 1 ? 'it' : 'them'} back any time. Frees <b class="num">${fmtBytes(size)}</b>.`,
      extra: `<ul class="sheet-list">${list}</ul><div class="sheet-option"><div><b>Keep save files on the card</b><small>${withSave ? `${plural(withSave, 'game')} ${withSave === 1 ? 'has' : 'have'} a save.` : 'None of these games have a save yet.'}</small></div>${toggle('noop', true, 'Keep save files', 'id="keep-saves"')}</div>`,
      confirm: games.length === 1 ? 'Move to PC' : `Move ${games.length} games to PC`, kind: 'danger'
    });
    if (!el) return;
    const keep = $('#keep-saves', el);
    startTask('delete_games', { ids, keep_saves: keep ? keep.checked : true });
  }

  /* ----------------------------------------------------------------- Saves */
  async function loadBackupDetail(name) {
    S.saves.details[name] = S.saves.details[name] && S.saves.details[name].files ? S.saves.details[name] : 'loading';
    scheduleRender();
    try { S.saves.details[name] = await api('/api/backups/' + encodeURIComponent(name)); }
    catch (e) { S.saves.details[name] = { error: e.message }; }
    scheduleRender();
  }
  function backupFiles(name) {
    const d = S.saves.details[name];
    if (!d || d === 'loading') return `<div class="bfiles">${[0, 1, 2, 3].map(() => `<div class="bfile">${skel(18, '18px', 5)}<div style="flex:1">${skel(12, '60%', 6)}</div>${skel(18, '90px', 9)}</div>`).join('')}</div>`;
    if (d.error) return `<div class="bfiles">${empty('warning', 'Couldn’t open this backup', esc(d.error))}</div>`;
    const files = d.files || [];
    if (!files.length) return `<div class="bfiles">${empty('save', 'Empty backup', 'This backup contains no files.')}</div>`;
    const sel = S.saves.sel;
    const changed = files.filter((f) => !f.same_as_card).length;
    const noCard = files.some((f) => f.on_card === null);
    return `<div class="bfiles">
      <div class="bf-head"><label class="check"><input type="checkbox" data-change="bk-selall" ${files.every((f) => sel.has(f.path)) ? 'checked' : ''} aria-label="Select all files"><span class="cbox">${I('check')}</span></label>
        <span>${plural(files.length, 'file')}${noCard ? '' : changed ? ` · ${changed} differ from the card` : ' · all match the card'}</span><span class="spacer"></span>
        ${changed && !noCard ? button('Select changed', { kind: 'plain', size: 'sm', act: 'bk-selchanged' }) : ''}</div>
      ${files.map((f) => {
        const parts = f.path.split('/'); const fname = parts.pop();
        const ind = f.on_card === null ? ['In backup', 'gray', 'save'] : !f.on_card ? ['Not on card', 'gray', 'info'] : f.same_as_card ? ['Same as card', 'green', 'check'] : ['Differs from card', 'orange', 'refresh'];
        return `<label class="bfile ${sel.has(f.path) ? 'selected' : ''}"><span class="check"><input type="checkbox" data-change="bk-sel" data-path="${esc(f.path)}" ${sel.has(f.path) ? 'checked' : ''} aria-label="Select ${esc(fname)}"><span class="cbox">${I('check')}</span></span>
          <span class="bf-name"><b>${esc(fname)}</b><small class="mono">${esc(parts.join('/'))}/</small></span>
          <span class="bf-size num">${fmtBytes(f.size)}</span><span class="pill p-${ind[1]}">${I(ind[2])}${ind[0]}</span></label>`;
      }).join('')}
      <div class="bf-foot"><span class="muted">${sel.size ? `${plural(sel.size, 'file')} selected` : `Choose the saves you want to put back on the ${restoreTarget() === 'wifi' && wifiOn() ? 'DSi' : 'card'}.`}</span><span class="spacer"></span>
        ${wifiOn() && !viaWifi() ? `<span class="muted">Restore to</span>${seg('bk-target', [['card', 'Card reader'], ['wifi', `${I('wifi')}DSi over Wi-Fi`]], S.saves.target, 'bk-target', { label: 'Restore to' })}` : ''}
        ${button(sel.size ? `Restore ${sel.size} selected…` : 'Restore selected…', { kind: 'primary', icon: 'clock-arrow', act: 'bk-restore', task: restoreTarget() === 'wifi' && wifiOn() ? 'wifi_restore' : 'restore', attrs: sel.size ? '' : 'data-off' })}</div>
    </div>`;
  }

  PAGE_RENDER.saves = () => {
    const st = S.state, s = settings(), B = S.backups;
    let out = pageHead('Saves', st ? `${viaWifi() ? `${plural((st.counts || {}).saves || 0, 'game')} with saves on the DSi` : `${plural((st.counts || {}).saves || 0, 'save file')} on the card`} · last backup ${esc(fmtWhen((st.counts || {}).last_backup) || 'never')}` : 'Loading…',
      (wifiOn() && !viaWifi() ? button('Back up over Wi-Fi', { kind: 'glass', icon: 'wifi', act: 'wl-backup', task: 'wifi_backup' }) : '') +
      button(viaWifi() ? 'Back up the DSi now' : 'Back up now', { kind: 'primary', icon: viaWifi() ? 'wifi' : 'clock-arrow', act: 'task-backup', task: 'backup' }));
    out += `<section class="card glass saves-top">
      <div class="st-item"><div class="st-text"><b>Automatic backups</b><small>Back up saves before every download and restore</small></div>${toggle('set-toggle', !!s.auto_backup, 'Automatic backups', 'data-key="auto_backup"')}</div>
      <div class="st-sep"></div>
      <div class="st-item grow"><div class="st-text"><b>Backups folder</b><small class="mono ellipsis" title="${esc(B ? B.folder : '')}">${esc(B ? B.folder : '…')}</small></div>${button('Open', { kind: 'glass', size: 'sm', icon: 'folder', act: 'open-path', attrs: `data-path="${esc(B ? B.folder : '')}"` })}</div>
    </section>`;
    out += taskBanner();
    if (!B) out += `<section class="card glass">${[0, 1, 2].map(() => `<div class="brow">${skel(40, '40px', 12)}<div style="flex:1">${skel(14, '40%', 6)}<div style="height:6px"></div>${skel(10, '25%', 5)}</div></div>`).join('')}</section>`;
    else if (!B.backups.length) out += `<section class="card glass">${empty('clock-arrow', 'No backups yet', 'Back up your saves to keep a copy of your progress on this PC.', button('Back up now', { kind: 'primary', icon: 'clock-arrow', act: 'task-backup', task: 'backup' }))}</section>`;
    else {
      out += `<div class="backups stagger">${B.backups.map((b, i) => {
        const open = S.saves.open === b.name;
        return `<section class="card glass backup ${open ? 'open' : ''}">
          <div class="brow" role="button" tabindex="0" data-act="bk-toggle" data-name="${esc(b.name)}" aria-expanded="${open}">
            <span class="b-icon" style="--tint:${i === 0 ? 'var(--accent)' : '#8E8E93'}">${I('archive')}</span>
            <div class="b-main"><div class="b-title">${esc(fmtWhen(b.created))}${i === 0 ? badge('Latest', 'accent') : ''}</div><div class="b-sub mono">${esc(b.name)}</div></div>
            <span class="b-meta"><span class="num">${plural(b.files, 'file')}</span><span class="num">${fmtBytes(b.size)}</span></span>
            <span class="b-chev">${I('chevron')}</span></div>
          ${open ? backupFiles(b.name) : ''}</section>`;
      }).join('')}</div>`;
    }
    return out;
  };

  /* --------------------------------------------------------------- SD Card */
  const FINDING = {
    placeholder: ['Placeholder', 'info', '#8E8E93'], empty_folder: ['Empty folder', 'folder', '#40C8E0'], orphan_save: ['Orphan save', 'save', '#FF9F0A'],
    stray_archive: ['Stray archive', 'archive', '#BF5AF2'], partial_download: ['Partial download', 'arrow-down-circle', '#FF375F']
  };
  PAGE_RENDER.sd = () => {
    const st = S.state; if (!st) return loadingPage('SD Card');
    const sd = st.sd || {}, c = st.counts || {}, s = st.settings || {};
    if (!sd.present && viaWifi()) {
      // The card is in the DSi: the tools that work over Wi-Fi, run by the same buttons.
      const artTotal = (c.boxart_have || 0) + (c.boxart_missing || 0), artP = artTotal ? c.boxart_have / artTotal : 0;
      const sortPath = S.sortPath ?? s.downloads ?? '';
      let out = pageHead('SD Card', `In your DSi · reached over Wi-Fi at ${esc(st.wifi.host || '')}`) + taskBanner();
      out += `<div class="tool-grid stagger">`;
      out += `<section class="card glass tool">${cardHead('photo', 'Box art', 'Covers shown in TWiLight Menu++', '', '#BF5AF2')}
        <div class="tool-body boxart-body">${ring(artP, 92, 8, `${Math.round(artP * 100)}<small>%</small>`, 'big-ring')}
          <div><div class="big-stat"><span class="num">${c.boxart_have || 0}</span> of <span class="num">${artTotal}</span> games have box art</div>
            <p class="muted">${c.boxart_missing ? `${plural(c.boxart_missing, 'game')} still need${c.boxart_missing === 1 ? 's' : ''} a cover.` : artTotal ? 'Every game has a cover. Nice.' : 'Read the DSi’s games to see which covers are missing.'}</p>
            ${button('Fill missing over Wi-Fi', { kind: 'primary', icon: 'wand', act: 'task-boxart', task: 'boxart' })}</div></div></section>`;
      out += `<section class="card glass tool">${cardHead('bolt', 'Cheats', 'usrcheat.dat used by TWiLight Menu++', '', '#FF9F0A')}
        <div class="tool-body col"><p class="muted">Sends a usrcheat.dat (or a .zip containing one) to the DSi. The 44 MB database takes about a minute over Wi-Fi.</p>
          <div class="row gap">${button('Install from file…', { kind: 'primary', icon: 'folder', act: 'cheats-pick', task: 'cheats_install' })}</div></div></section>`;
      out += `<section class="card glass tool">${cardHead('arrow-right-doc', 'Sort downloads', 'Extract ROM archives you downloaded by hand and send them to the DSi', '', '#0A84FF')}
        <div class="tool-body col">
          <div class="path-field"><input id="sort-path" class="field mono" value="${esc(sortPath)}" data-input="sort-path" aria-label="Downloads folder" spellcheck="false">${button('Browse', { kind: 'glass', size: 'sm', icon: 'folder', act: 'sort-browse' })}</div>
          <div class="row between"><div class="st-text"><b>Dry run</b><small>Show what would happen without moving anything</small></div>${toggle('sort-dry', S.sortDry, 'Dry run')}</div>
          <div class="row gap">${button(S.sortDry ? 'Preview sort' : 'Sort & send to DSi', { kind: 'primary', icon: 'arrow-right-doc', act: 'sort-run', task: 'sort' })}</div></div></section>`;
      out += `<section class="card glass tool">${cardHead('checklist', 'Clean-up, storage and GBA BIOS', 'Need the card in this PC', '', '#8E8E93')}
        <div class="tool-body col"><p class="muted">These look through the whole card, which is too slow over the DSi’s Wi-Fi. Put the SD card in this PC to use them; everything else keeps working over Wi-Fi.</p></div></section>`;
      return out + '</div>';
    }
    if (!sd.present) {
      return pageHead('SD Card', 'Tools for keeping your card in shape') + `<section class="card glass warn-card">${empty('sd-card', 'No SD card connected', `Insert your card or point the ROM folder in Settings at it${s.base_dir ? ` (currently <code>${esc(s.base_dir)}</code>)` : ''}.`, button('Open Settings', { kind: 'primary', icon: 'gear', act: 'nav-to', attrs: 'data-page="settings"' }))}</section>`;
    }
    let out = pageHead('SD Card', [sd.label, sd.fs, `${fmtBytes(sd.free)} free`].filter(Boolean).map(esc).join(' · '));
    out += taskBanner();
    const artTotal = (c.boxart_have || 0) + (c.boxart_missing || 0);
    const artP = artTotal ? c.boxart_have / artTotal : 0;
    const artFeed = S.itemFeed.filter((x) => x.kind === 'boxart').slice(0, 6);
    const ch = sd.cheats || {};
    const cheatP = c.games ? (c.cheats_covered || 0) / c.games : 0;

    out += `<div class="tool-grid stagger">`;
    // Box art
    out += `<section class="card glass tool">${cardHead('photo', 'Box art', 'Covers shown in TWiLight Menu++', '', '#BF5AF2')}
      <div class="tool-body boxart-body">${ring(artP, 92, 8, `${Math.round(artP * 100)}<small>%</small>`, 'big-ring')}
        <div><div class="big-stat"><span class="num">${c.boxart_have || 0}</span> of <span class="num">${artTotal}</span> games have box art</div>
          <p class="muted">${c.boxart_missing ? `${plural(c.boxart_missing, 'game')} still need${c.boxart_missing === 1 ? 's' : ''} a cover. Homebrew is skipped.` : 'Every game has a cover. Nice.'}</p>
          ${button('Fill missing', { kind: 'primary', icon: 'wand', act: 'task-boxart', task: 'boxart' })}</div></div>
      ${artFeed.length ? `<div class="mini-feed">${artFeed.map((d) => `<div class="mf-row"><span class="pill p-${d.state === 'added' ? 'green' : d.state === 'missing' ? 'orange' : 'gray'}">${esc(d.state)}</span><span class="ellipsis">${esc(d.title)}</span><small class="muted ellipsis">${esc(d.detail || '')}</small></div>`).join('')}</div>` : ''}
    </section>`;
    // Cheats
    out += `<section class="card glass tool">${cardHead('bolt', 'Cheats', 'usrcheat.dat used by TWiLight Menu++', '', '#FF9F0A')}
      <div class="tool-body col">${ch.installed ? `<dl class="info-grid compact"><dt>Database</dt><dd>${esc(ch.name || 'Unknown')}</dd><dt>Updated</dt><dd>${esc(ch.date || '—')}</dd><dt>Games in database</dt><dd class="num">${(ch.games || 0).toLocaleString()}</dd><dt>Your games covered</dt><dd><span class="num">${c.cheats_covered || 0}</span> of <span class="num">${c.games || 0}</span> · ${Math.round(cheatP * 100)}%</dd></dl>${bar(cheatP, 'bar-sm')}`
        : empty('bolt', 'No cheat database', 'Install a usrcheat.dat (or a .zip containing one) to use cheats in games.')}
        <div class="row gap top-gap">${button(ch.installed ? 'Install from file…' : 'Install from file…', { kind: ch.installed ? 'glass' : 'primary', icon: 'folder', act: 'cheats-pick', task: 'cheats_install' })}</div></div></section>`;
    // Clean-up (wide)
    const F = S.findings;
    let tidy;
    if (F == null) tidy = `<p class="muted">Looks for TWiLight placeholder files, empty folders, saves without a game, archives left behind and unfinished downloads. Nothing is deleted — chosen items are moved to a dated folder on your PC.</p>${S.tidyResult ? `<div class="result-strip">${I('check-circle')}<span>Moved ${plural(S.tidyResult.moved, 'item')} to <span class="mono">${esc(S.tidyResult.folder)}</span></span>${button('Show', { kind: 'plain', size: 'sm', act: 'open-path', attrs: `data-path="${esc(S.tidyResult.folder)}"` })}</div>` : ''}<div class="row gap">${button('Scan card', { kind: 'primary', icon: 'magnifier', act: 'tidy-scan', task: 'tidy_scan' })}</div>`;
    else if (!F.length) tidy = `${empty('check-circle', 'Your card is tidy', S.tidyResult ? `Moved ${plural(S.tidyResult.moved, 'item')} to <span class="mono">${esc(S.tidyResult.folder)}</span>.` : 'Nothing to clean up right now.', button('Scan again', { kind: 'glass', icon: 'refresh', act: 'tidy-scan', task: 'tidy_scan' }))}`;
    else {
      const selSize = F.filter((f) => S.tidySel.has(f.id)).reduce((a, f) => a + (f.size || 0), 0);
      tidy = `<div class="find-list">${F.map((f) => {
        const k = FINDING[f.kind] || [f.kind, 'info', '#8E8E93'];
        return `<label class="find ${S.tidySel.has(f.id) ? 'selected' : ''}"><span class="check"><input type="checkbox" data-change="tidy-sel" data-id="${esc(f.id)}" ${S.tidySel.has(f.id) ? 'checked' : ''} aria-label="Select ${esc(f.path)}"><span class="cbox">${I('check')}</span></span>
          <span class="f-icon" style="--tint:${k[2]}">${I(k[1])}</span>
          <span class="f-main"><span class="f-path mono">${esc(f.path)}</span><small>${esc(k[0])}${f.detail && f.detail !== k[0] ? ` · ${esc(f.detail)}` : ''}</small></span>
          ${f.recommended ? badge('Recommended', 'green') : badge('Review', 'gray')}<span class="f-size num">${f.size ? fmtBytes(f.size) : ''}</span></label>`;
      }).join('')}</div>
      <div class="row gap top-gap"><span class="muted">${S.tidySel.size} of ${F.length} selected${selSize ? ` · ${fmtBytes(selSize)}` : ''}</span><span class="spacer"></span>
        ${button('Scan again', { kind: 'plain', icon: 'refresh', act: 'tidy-scan', task: 'tidy_scan' })}
        ${button('Move selected off the card', { kind: 'primary', icon: 'arrow-right-doc', act: 'tidy-apply', task: 'tidy_apply', attrs: S.tidySel.size ? '' : 'data-off' })}</div>`;
    }
    out += `<section class="card glass tool wide">${cardHead('checklist', 'Clean-up', F && F.length ? `${plural(F.length, 'item')} found — recommended ones are pre-selected` : 'Find leftovers that clutter the card', '', '#30D158')}<div class="tool-body col">${tidy}</div></section>`;
    // Sort downloads
    const sortPath = S.sortPath ?? s.downloads ?? '';
    const sortFeed = S.itemFeed.filter((x) => x.kind === 'sort').slice(0, 6);
    out += `<section class="card glass tool">${cardHead('arrow-right-doc', 'Sort downloads', 'Extract ROM archives you downloaded by hand', '', '#0A84FF')}
      <div class="tool-body col">
        <div class="path-field"><input id="sort-path" class="field mono" value="${esc(sortPath)}" data-input="sort-path" aria-label="Downloads folder" spellcheck="false">${button('Browse', { kind: 'glass', size: 'sm', icon: 'folder', act: 'sort-browse' })}</div>
        <div class="row between"><div class="st-text"><b>Dry run</b><small>Show what would happen without moving anything</small></div>${toggle('sort-dry', S.sortDry, 'Dry run')}</div>
        <div class="row gap">${button(S.sortDry ? 'Preview sort' : 'Sort downloads', { kind: 'primary', icon: 'arrow-right-doc', act: 'sort-run', task: 'sort' })}</div>
        ${sortFeed.length ? `<div class="mini-feed">${sortFeed.map((d) => `<div class="mf-row"><span class="pill p-${d.state === 'sorted' ? 'green' : d.state === 'failed' ? 'red' : 'gray'}">${esc(d.state)}</span><span class="ellipsis">${esc(d.title)}</span><small class="muted ellipsis">${esc(d.detail || '')}</small></div>`).join('')}</div>` : ''}
      </div></section>`;
    // Storage
    const used = Math.max(0, (sd.total || 0) - (sd.free || 0)), games = Math.min(c.library_size || 0, used), other = Math.max(0, used - games);
    const pc = (v) => (sd.total ? (v / sd.total) * 100 : 0).toFixed(2);
    out += `<section class="card glass tool">${cardHead('sd-card', 'Storage', [`${fmtBytes(sd.total)} ${sd.fs || ''}`.trim(), sd.cluster ? `${fmtBytes(sd.cluster)} clusters` : ''].filter(Boolean).map(esc).join(' · '), '', '#40C8E0')}
      <div class="tool-body col"><div class="capbar lg"><span class="cap-games" style="width:${pc(games)}%"></span><span class="cap-other" style="width:${pc(other)}%"></span></div>
      <div class="storage-rows">
        <div><i class="lg games"></i><span>Games</span><b class="num">${fmtBytes(games)}</b></div>
        <div><i class="lg other"></i><span>System &amp; other files</span><b class="num">${fmtBytes(other)}</b></div>
        <div><i class="lg free"></i><span>Free</span><b class="num">${fmtBytes(sd.free)}</b></div>
        <div class="total"><span></span><span>Capacity</span><b class="num">${fmtBytes(sd.total)}</b></div>
      </div></div></section>`;
    // GBA BIOS
    out += `<section class="card glass tool">${cardHead('cpu', 'GBA BIOS', 'Needed to play Game Boy Advance games', sd.gba_bios ? badge(`${I('check')}Found`, 'green') : badge('Not found', 'orange'), '#5E5CE6')}
      <div class="tool-body col"><p class="muted">${sd.gba_bios ? 'A GBA BIOS file is on the card, so GBA games can start from TWiLight Menu++.' : 'No GBA BIOS (<span class="mono">bios.bin</span>) was found. GBA games on a DSi run through GBARunner, which needs a BIOS dumped from your own Game Boy Advance. Copy it to the card’s <span class="mono">_gba</span> folder.'}</p>
      ${button('Open card', { kind: 'glass', size: 'sm', icon: 'folder', act: 'open-path', attrs: `data-path="${esc(sd.root || '')}"` })}</div></section>`;
    out += `</div>`;
    return out;
  };

  /* -------------------------------------------------------------- Wireless */
  const WIFI_STATES = { sending: ['Sending', 'accent', true], sent: ['Sent', 'green', false, 'check'], failed: ['Failed', 'red', false, 'x'], skipped: ['Skipped', 'gray', false, 'info'] };
  function wifiPill(state, detail) {
    const m = WIFI_STATES[state] || [state, 'gray'];
    return `<span class="pill p-${m[1]} ${m[2] ? 'live' : ''}" title="${esc(detail || '')}">${m[2] ? '<span class="spinner"></span>' : (m[3] ? I(m[3]) : '')}${m[0]}</span>`;
  }
  function wifiFeedRow(d) {
    const m = WIFI_STATES[d.state] || [d.state, 'gray'];
    return `<div class="feed-row" data-key="${esc(d.key)}"><span class="feed-ic c-${m[1]}">${I(d.state === 'failed' ? 'x-circle' : d.state === 'skipped' ? 'info' : 'arrow-up-circle')}</span>
      <div class="feed-main"><div class="feed-title">${esc(d.title)}</div><div class="feed-detail">${esc(d.detail || '')}</div></div>${wifiPill(d.state, d.detail)}</div>`;
  }
  function wifiStatus() {
    const w = S.state && S.state.wifi;
    if (!w || !w.configured) return ['gray', 'Not set up', ''];
    if (w.online === true) return ['green', 'Online', 'ok'];
    if (w.online === false) return ['red', 'Offline', 'bad'];
    return ['gray', 'Not checked', ''];
  }
  const wifiDest = () => S.wl.dest ?? `${settings().wifi_root || '/sd'}/roms/nds`;
  function renderWlList() {
    const L = S.wlib;
    const cfg = !!(S.state && S.state.wifi && S.state.wifi.configured);
    if (!L) return `<div class="qlist">${[0, 1, 2, 3].map(() => `<div class="qrow skel-row">${skel(40, '40px', 10)}<div style="flex:1">${skel(14, '45%', 6)}<div style="height:6px"></div>${skel(10, '30%', 5)}</div>${skel(18, '70px', 9)}</div>`).join('')}</div>`;
    const games = L.games || [];
    if (!games.length) return empty('wifi', L.scanned ? 'No games found on the DSi' : 'Nothing scanned yet', L.scanned ? `The last scan (${esc(fmtWhen(L.scanned))}) found no games in <span class="mono">roms/nds</span>.` : 'Scan your DSi to see the games, saves and covers on its SD card.',
      button('Scan the DSi', { kind: 'primary', icon: 'refresh', act: 'wl-scan', task: 'wifi_scan', attrs: cfg ? '' : 'data-off' }));
    const q = S.wl.q.trim().toLowerCase();
    const rows = games.filter((g) => !q || `${g.title} ${g.file} ${g.folder}`.toLowerCase().includes(q))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    if (!rows.length) return empty('magnifier', 'No matches', `Nothing on the DSi matches “${esc(S.wl.q)}”.`);
    return `<div class="qlist">${rows.map((g) => `<div class="wrow">${qCover(g.title)}
      <div class="qmain"><div class="qtitle">${esc(g.title)}${g.homebrew ? ` ${badge('Homebrew', 'purple')}` : ''}</div><div class="qsub mono" title="${esc(g.path || '')}">${esc(g.file)}</div></div>
      <span class="badge">${esc(g.folder || '')}</span>
      <span class="lbadges">${g.save ? `<span class="gb" title="Has a save file">${I('save')}</span>` : ''}${g.boxart ? `<span class="gb" title="Has box art">${I('photo')}</span>` : (g.homebrew ? '' : `<span class="gb miss" title="No box art">${I('photo')}</span>`)}</span>
      <span class="lsize num">${fmtBytes(g.size)}</span></div>`).join('')}</div>`;
  }

  PAGE_RENDER.wireless = () => {
    const st = S.state; if (!st) return loadingPage('Wireless');
    const s = st.settings || {}, w = st.wifi || {}, c = st.counts || {};
    const cfg = !!w.configured;
    const [stCls, stLabel, stDot] = wifiStatus();
    const isWifiTask = busy() && /^wifi_/.test(S.task.name);
    const off = cfg ? '' : 'data-off';
    let out = pageHead('Wireless', cfg ? `scpDS on <span class="mono">${esc(w.host)}:${esc(w.port ?? 21)}</span>${w.checked ? ` · checked ${esc(fmtWhen(w.checked))}` : ''}` : 'Work on your DSi’s SD card over Wi-Fi — no card reader needed.',
      `<span class="pill p-${stCls} pill-lg" title="${w.checked ? `Last checked ${esc(fmtWhen(w.checked))}` : 'Not checked yet'}"><span class="status-dot ${stDot}"></span>${stLabel}</span>`);
    if (busy() && !isWifiTask) out += taskBanner();
    if (wantsXferCard()) out += dlCard();
    if (w.staged > 0) {
      out += `<section class="card glass warn-card staged-card">${cardHead('arrow-up-circle', `${plural(w.staged, 'file')} (${fmtBytes(w.staged_size)}) downloaded but not sent yet`, 'They’re waiting on this PC and go out with the next send to the DSi.',
        button('Send now', { kind: 'primary', icon: 'wifi', act: 'wl-send', task: 'wifi_send', attrs: off }), '#FF9F0A')}</section>`;
    }
    const found = (S.wl.found || []).filter((f) => f.host !== s.wifi_host);
    out += `<div class="two-col stagger">
      <section class="card glass">${cardHead('wifi', 'Connection', cfg ? (w.online === true ? 'Your DSi answered the last check' : w.online === false ? 'The last attempt couldn’t reach the DSi' : 'Not tested yet') : 'Tell ROM Tools where your DSi is', '', '#30D158')}
        <div class="wl-form">
          <label class="wl-field wl-host"><span>Host</span><input id="wl-host" class="field mono" value="${esc(s.wifi_host || '')}" placeholder="192.168.1.23" data-change="wl-set" data-key="wifi_host" spellcheck="false" autocomplete="off"></label>
          <label class="wl-field wl-port"><span>Port</span><input id="wl-port" class="field mono" inputmode="numeric" value="${esc(s.wifi_port ?? 21)}" data-change="wl-set" data-key="wifi_port" autocomplete="off"></label>
          <label class="wl-field"><span>User</span><input id="wl-user" class="field" value="${esc(s.wifi_user || '')}" placeholder="anonymous" data-change="wl-set" data-key="wifi_user" spellcheck="false" autocomplete="off"></label>
          <label class="wl-field"><span>Password</span><span class="pass-wrap"><input id="wl-pass" class="field" type="${S.wl.showPass ? 'text' : 'password'}" value="${esc(s.wifi_pass || '')}" placeholder="none" data-change="wl-set" data-key="wifi_pass" autocomplete="new-password" spellcheck="false"><button type="button" class="icon-btn pass-eye" data-act="wl-pass" aria-label="${S.wl.showPass ? 'Hide' : 'Show'} password" aria-pressed="${S.wl.showPass}">${I(S.wl.showPass ? 'eye-slash' : 'eye')}</button></span></label>
          <div class="wl-field wl-wide"><span>Folder on the DSi</span>${seg('wl-root', [['/sd', 'DSi SD card'], ['/fat', 'Flashcard']], s.wifi_root || '/sd', 'wl-root', { label: 'Folder on the DSi' })}</div>
        </div>
        ${found.length ? `<div class="found-row"><span class="muted">Found:</span>${found.map((f) => `<button type="button" class="chip-toggle sm" data-act="wl-use-host" data-value="${esc(f.host)}" data-port="${esc(f.port)}">${I('wifi')}<span class="mono">${esc(f.host)}:${esc(f.port)}</span></button>`).join('')}</div>` : ''}
        <div class="row gap top-gap">${button('Find my DSi', { kind: 'glass', icon: 'magnifier', act: 'wl-discover', task: 'wifi_discover' })}${button('Test connection', { kind: 'primary', icon: 'wifi', act: 'wl-check', task: 'wifi_check', attrs: off })}</div>
      </section>
      <section class="card glass howto">${cardHead('info', 'Getting connected', 'scpDS runs on the DSi and shares its SD card over Wi-Fi', '', '#0A84FF')}
        <ol class="steps">
          <li><b>Open scpDS on the DSi.</b> You’ll find it in TWiLight Menu++ under <i>Homebrew</i>.</li>
          <li><b>Keep the lid open</b> while it works — closing it puts the DSi to sleep and drops the connection.</li>
          <li><b>Read the IP address</b> on the top screen and type it in, or press <i>Find my DSi</i>.</li>
          <li><b>Using WPA2 Wi-Fi?</b> DSi-mode software only uses connections 4–6 (System Settings → Internet → Advanced Setup), so set your network up there.</li>
        </ol>
        <div class="speed-note">${I('clock-arrow')}<span>Wi-Fi is slow — about <b>0.7 MB/s</b>. A 64 MB game takes roughly <b>1½ minutes</b>, so a card reader is quicker for big batches.</span></div>
      </section></div>`;

    const pend = c.queue_pending || 0;
    const L = S.wlib;
    const missArt = L ? (L.games || []).filter((g) => !g.boxart && !g.homebrew).length : 0;
    const tile = (act, task, icon, tint, title, sub, extraOff) => `<button type="button" class="card glass tile wtile" data-act="${act}" data-task="${task}" ${!cfg || extraOff ? 'data-off' : ''} style="--tint:${tint}"><span class="tile-icon">${I(icon)}</span><span class="tile-label">${title}</span><span class="tile-sub">${sub}</span></button>`;
    out += `<h4 class="section-title">Over Wi-Fi</h4>${!cfg ? `<p class="hint wl-hint">${I('info')}<span>Enter your DSi’s address above (or press <b>Find my DSi</b>) to turn these on.</span></p>` : ''}
      <div class="wl-actions stagger">
        ${tile('wl-send', 'wifi_send', 'arrow-up-circle', '#0A84FF', 'Send queued games', pend || w.staged ? `${pend ? `${plural(pend, 'game')} pending` : ''}${pend && w.staged ? ' + ' : ''}${w.staged ? `${w.staged} staged` : ''}` : 'The queue is empty', !pend && !w.staged)}
        ${tile('wl-backup', 'wifi_backup', 'clock-arrow', '#30D158', 'Back up saves', 'Copy the DSi’s saves to this PC')}
        ${tile('wl-boxart', 'wifi_boxart', 'photo', '#BF5AF2', 'Fill missing box art', L && L.scanned ? (missArt ? `${plural(missArt, 'game')} need${missArt === 1 ? 's' : ''} a cover` : 'Every game has a cover') : 'Adds covers the DSi is missing')}
        ${tile('wl-cheats', 'wifi_cheats', 'bolt', '#FF9F0A', 'Install cheat database…', 'About 44 MB · roughly a minute')}
      </div>
      <section class="card glass send-files">${cardHead('arrow-up-circle', 'Send files…', 'Copy any files from this PC to a folder on the DSi', '', '#40C8E0')}
        <div class="path-field"><span class="pf-label">To</span><input id="wl-dest" class="field mono" value="${esc(wifiDest())}" data-input="wl-dest" spellcheck="false" aria-label="Destination folder on the DSi">${button('Choose files…', { kind: 'primary', size: 'sm', icon: 'folder', act: 'wl-files', task: 'wifi_upload', attrs: off })}</div>
      </section>`;
    if (S.wifiFeed.length) {
      out += `<section class="card glass">${cardHead('arrow-up-circle', isWifiTask ? 'Transfers' : 'Last transfers', plural(S.wifiFeed.length, 'item'), isWifiTask ? '' : button('Clear', { kind: 'plain', size: 'sm', act: 'wl-feed-clear' }), '#0A84FF')}
        <div class="feed" id="wifi-feed">${S.wifiFeed.map(wifiFeedRow).join('')}</div></section>`;
    }
    out += `<section class="card glass dsi-lib">${cardHead('gamepad', 'On the DSi', L && L.scanned ? `${plural((L.games || []).length, 'game')} · scanned ${esc(fmtWhen(L.scanned))}` : 'Not scanned yet', button('Scan', { kind: 'glass', size: 'sm', icon: 'refresh', act: 'wl-scan', task: 'wifi_scan', attrs: off }), '#FF375F')}
      ${L && (L.games || []).length ? `<div class="toolbar wl-tools"><label class="search">${I('magnifier')}<input id="wl-search" type="search" placeholder="Search the DSi" value="${esc(S.wl.q)}" data-input="wl-search" aria-label="Search games on the DSi"></label><span class="spacer"></span><span class="muted num">${fmtBytes((L.games || []).reduce((a, g) => a + (g.size || 0), 0))} in games</span></div>` : ''}
      <div id="wl-list">${renderWlList()}</div></section>`;
    return out;
  };

  /* -------------------------------------------------------------- Settings */
  PAGE_RENDER.settings = () => {
    const st = S.state; if (!st) return loadingPage('Settings');
    const s = st.settings || {};
    const row = (label, sub, control, cls) => `<div class="set-row ${cls || ''}"><div class="set-text"><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</div><div class="set-ctl">${control}</div></div>`;
    const pathCtl = (key, title) => `<div class="path-field"><input id="set-${key}" class="field mono" value="${esc(s[key] || '')}" data-change="set-path" data-key="${key}" aria-label="${esc(title)}" spellcheck="false">${button('Browse', { kind: 'glass', size: 'sm', icon: 'folder', act: 'set-browse', attrs: `data-key="${key}" data-title="${esc(title)}"` })}</div>`;
    const conn = s.connections || 4;
    let out = pageHead('Settings', 'Changes are saved as you make them.');
    out += `<div class="settings stagger">
      <h4 class="group-title">Folders</h4>
      <section class="card glass group">
        ${row('ROM folder', s.base_dir_auto ? 'Found automatically on your SD card (Browse to pick another)' : 'The roms folder on your SD card (found automatically when empty)', pathCtl('base_dir', 'Choose the ROM folder on your SD card'), 'stack')}
        ${row('Downloads folder', 'Where you save archives downloaded by hand (used by Sort)', pathCtl('downloads', 'Choose your downloads folder'), 'stack')}
      </section>
      <h4 class="group-title">Appearance</h4>
      <section class="card glass group">
        ${row('Style', s.style === 'glass' ? 'Glass: translucent panels over a colourful background' : 'Flat: solid panels and thin borders (default)', seg('set-style', [['flat', 'Flat'], ['glass', 'Glass']], s.style === 'glass' ? 'glass' : 'flat', 'set-style', { label: 'Style' }))}
        ${row('Theme', 'Auto follows your system setting', seg('set-theme', [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], s.theme || 'auto', 'set-theme', { label: 'Theme' }))}
        ${row('Accent color', '', `<div class="swatches" role="radiogroup" aria-label="Accent color"><button type="button" class="swatch ${s.accent ? '' : 'on'}" style="--c:${STYLE_ACCENT[s.style === 'glass' ? 'glass' : 'flat']}" data-act="set-accent" data-value="" role="radio" aria-checked="${!s.accent}" aria-label="Default" title="Default"></button>${ACCENTS.map(([n, c]) => `<button type="button" class="swatch ${String(s.accent || '').toUpperCase() === c ? 'on' : ''}" style="--c:${c}" data-act="set-accent" data-value="${c}" role="radio" aria-checked="${String(s.accent || '').toUpperCase() === c}" aria-label="${n}" title="${n}"></button>`).join('')}</div>`)}
      </section>
      <h4 class="group-title">Downloads</h4>
      <section class="card glass group">
        ${row('Connections per file', 'More connections can be faster on slow servers', `<div class="slider-wrap"><input type="range" class="slider" min="1" max="8" step="1" value="${conn}" data-input="conn" style="--pct:${((conn - 1) / 7) * 100}%" aria-label="Connections per file"><b class="num slider-val" id="conn-val2">${conn}</b></div>`)}
        ${row('Delete archives after install', 'Remove the .7z/.zip once the game is extracted', toggle('set-toggle', !!s.delete_archives, 'Delete archives after install', 'data-key="delete_archives"'))}
        ${row('Box art after download', 'Fetch covers for new games automatically', toggle('set-toggle', !!s.boxart_after_download, 'Box art after download', 'data-key="boxart_after_download"'))}
      </section>
      <h4 class="group-title">Saves</h4>
      <section class="card glass group">
        ${row('Automatic backups', 'Back up saves before downloads and restores', toggle('set-toggle', !!s.auto_backup, 'Automatic backups', 'data-key="auto_backup"'))}
      </section>
      <h4 class="group-title">List defaults</h4>
      <section class="card glass group">
        ${row('Source', 'Where Discover looks for popular games', seg('set-source', SOURCES, s.source || 'both', 'set-source', { label: 'Default source' }))}
        ${row('Region', '', seg('set-region', REGIONS, s.region || 'ALL', 'set-region', { label: 'Default region' }))}
        ${row('Max per list', '', `<div class="row gap">${stepper('set-max', s.max === 'all' ? '∞' : (s.max || '30'), 'set-max', s.max === 'all')}<button type="button" class="chip-toggle ${s.max === 'all' ? 'on' : ''}" data-act="set-max-all" aria-pressed="${s.max === 'all'}">${s.max === 'all' ? I('check') : ''}<span>All</span></button></div>`)}
      </section>
      <h4 class="group-title">About</h4>
      <section class="card glass group">
        ${row(esc((st.app && st.app.name) || 'ROM Tools'), `Version ${esc((st.app && st.app.version) || '')}`, MOCK ? badge('Demo data', 'orange') : badge(S.conn === 'live' ? 'Connected' : 'Reconnecting', S.conn === 'live' ? 'green' : 'orange'))}
      </section>
    </div>`;
    return out;
  };

  /* ================================================================ sheets */
  let sheetSeq = 0;
  function openSheet(o) {
    const root = $('#sheet-root');
    const id = ++sheetSeq;
    const prevFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    const actions = o.actions || [];
    wrap.innerHTML = `<div class="sheet-backdrop" data-sheet-close></div>
      <div class="sheet glass-strong ${o.cls || ''}" role="dialog" aria-modal="true" ${o.title ? `aria-labelledby="sheet-t-${id}"` : 'aria-labelledby="sheet-title"'}>
        <button type="button" class="icon-btn sheet-x" data-sheet-close aria-label="Close">${I('x')}</button>
        ${o.title ? `<div class="sheet-head">${o.icon ? `<span class="sheet-icon" style="--tint:${o.tint || 'var(--accent)'}">${I(o.icon)}</span>` : ''}<h2 id="sheet-t-${id}">${esc(o.title)}</h2></div>` : ''}
        <div class="sheet-body">${o.body || ''}</div>
        ${actions.length ? `<div class="sheet-actions">${actions.map((a, i) => a.spacer ? '<span class="spacer"></span>' : `<button type="button" class="btn btn-${a.kind || 'glass'}" data-sheet-action="${i}" ${a.task ? `data-task="${a.task}"` : ''}>${a.icon ? I(a.icon) : ''}<span class="btn-label">${esc(a.label)}</span></button>`).join('')}</div>` : ''}
      </div>`;
    root.appendChild(wrap);
    document.body.classList.add('has-sheet');
    let closed = false;
    const api_ = {
      el: wrap,
      close() {
        if (closed) return; closed = true;
        wrap.classList.add('closing');
        setTimeout(() => { wrap.remove(); if (!$('.sheet-wrap', root)) document.body.classList.remove('has-sheet'); }, 260);
        if (prevFocus && prevFocus.focus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true });
        if (o.onClose) o.onClose();
      }
    };
    wrap.addEventListener('click', (e) => {
      if (e.target.closest('[data-sheet-close]')) { api_.close(); return; }
      const b = e.target.closest('[data-sheet-action]');
      if (b) {
        const a = actions[+b.dataset.sheetAction];
        const r = a && a.run ? a.run(api_) : undefined;
        if (!a.keep && r !== false) api_.close();
      }
    });
    wrap._close = api_.close;
    requestAnimationFrame(() => {
      wrap.classList.add('open');
      const f = $('.sheet-actions .btn-primary, .sheet-actions .btn-danger, .sheet-actions .btn', wrap) || $('.sheet-x', wrap);
      if (f) f.focus({ preventScroll: true });
    });
    syncTaskButtons();
    return api_;
  }
  function confirmSheet(o) {
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      openSheet({
        title: o.title, icon: o.icon || 'warning', tint: o.tint, cls: 'sheet-confirm',
        body: `<p class="sheet-msg">${o.message || ''}</p>${o.extra || ''}`,
        actions: [{ label: o.cancel || 'Cancel', kind: 'glass', run: () => fin(null) }, { label: o.confirm || 'Confirm', kind: o.kind || 'primary', run: (s) => fin(s.el) }],
        onClose: () => setTimeout(() => fin(null), 0)
      });
    });
  }

  /* ================================================================ toasts */
  function toast(msg, o = {}) {
    const box = $('#toasts'); if (!box) return;
    const el = document.createElement('div');
    el.className = `toast glass-strong t-${o.kind || 'info'}`;
    el.setAttribute('role', o.kind === 'error' ? 'alert' : 'status');
    const icon = o.icon || (o.kind === 'error' ? 'warning' : o.kind === 'ok' ? 'check-circle' : o.kind === 'warn' ? 'warning' : 'info');
    el.innerHTML = `<span class="t-icon">${I(icon)}</span><span class="t-text">${o.title ? `<b>${esc(o.title)}</b>` : ''}<span>${esc(msg)}</span></span>${o.action ? `<button type="button" class="t-action">${esc(o.action.label)}</button>` : ''}<button type="button" class="t-x" aria-label="Dismiss">${I('x')}</button>`;
    const kill = () => { if (el._dead) return; el._dead = true; el.classList.add('out'); setTimeout(() => el.remove(), 300); };
    el.querySelector('.t-x').addEventListener('click', kill);
    if (o.action) el.querySelector('.t-action').addEventListener('click', () => { kill(); o.action.run(); });
    box.appendChild(el);
    while (box.children.length > 4) box.firstElementChild.remove();
    requestAnimationFrame(() => el.classList.add('in'));
    let timer = setTimeout(kill, o.timeout || 4200);
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => { timer = setTimeout(kill, 1800); });
  }

  /* ================================================================= theme */
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function hexToRgb(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').trim()); if (!m) return [10, 132, 255];
    const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function applyTheme() {
    const s = settings();
    const t = s.theme || 'auto';
    const dark = t === 'dark' || (t === 'auto' && mq && mq.matches);
    const html = document.documentElement;
    html.dataset.theme = dark ? 'dark' : 'light';
    const style = s.style === 'glass' ? 'glass' : 'flat';
    html.dataset.style = style;
    const [r, g, b] = hexToRgb(s.accent || STYLE_ACCENT[style]);
    html.style.setProperty('--accent', `rgb(${r} ${g} ${b})`);
    html.style.setProperty('--accent-rgb', `${r} ${g} ${b}`);
    // a slightly shifted second stop for gradients
    const r2 = Math.round(r * 0.75 + 30), g2 = Math.round(g * 0.6), b2 = Math.round(Math.min(255, b * 0.85 + 60));
    html.style.setProperty('--accent-2', `rgb(${r2} ${g2} ${b2})`);
    // readable text on accent: dark text for very light accents
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    html.style.setProperty('--on-accent', lum > 0.72 ? '#111' : '#fff');
    const tc = $('meta[name="theme-color"]'); if (tc) tc.setAttribute('content', style === 'flat' ? (dark ? '#18191d' : '#f6f6f7') : (dark ? '#0b0d14' : '#eef1f8'));
  }
  if (mq) { const f = () => { applyTheme(); }; if (mq.addEventListener) mq.addEventListener('change', f); else if (mq.addListener) mq.addListener(f); }

  /* ============================================================ navigation */
  function navigate(page, push = true) {
    if (!PAGES.some((p) => p.id === page)) page = 'home';
    const changed = S.page !== page;
    S.page = page;
    store.set('page', page);
    if (push && location.hash !== `#/${page}`) history.replaceState(null, '', `#/${page}`);
    renderNav();
    renderPage(true);
    if (changed) { const sc = $('#scroll'); if (sc) sc.scrollTop = 0; }
  }
  window.addEventListener('hashchange', () => { const h = location.hash.replace(/^#\/?/, ''); if (h && h !== S.page) navigate(h, false); });

  /* =============================================================== actions */
  let connTimer = null;
  const ACT = {
    'nav': (el, e) => { e.preventDefault(); navigate(el.dataset.page); },
    'nav-to': (el) => navigate(el.dataset.page),
    'refresh': () => { refetch(); toast('Refreshed', { icon: 'refresh', timeout: 1200 }); },
    'retry-load': () => { S.loadError = null; scheduleRender(); refetch(); },
    'cancel': () => cancelTask(),
    'open-path': (el) => openPath(el.dataset.path),
    'task-check': () => startTask('check_updates', {}),
    'task-backup': () => startTask('backup', { force: false }),
    'task-boxart': () => startTask('boxart', {}),
    'log-toggle': () => setLogOpen(!S.logOpen),
    'log-copy': async () => {
      const text = S.logs.map((l) => `${l.t} [${l.level}] ${l.line}`).join('\n');
      try { await navigator.clipboard.writeText(text); toast('Log copied', { icon: 'copy', timeout: 1400 }); }
      catch (e) {
        const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); toast('Log copied', { icon: 'copy', timeout: 1400 }); } catch (x) { toast('Couldn’t copy the log', { kind: 'error' }); }
        ta.remove();
      }
    },
    'log-clear': () => { S.logs = []; renderLogBody(); const c = $('#log-count'); if (c) c.textContent = '0'; const l = $('#log-last'); if (l) l.textContent = ''; },

    // Discover
    'disc-sys': (el) => {
      const v = el.dataset.value, D = S.disc;
      if (D.systems.includes(v)) { if (D.systems.length > 1) D.systems = D.systems.filter((x) => x !== v); else toast('Pick at least one system', { kind: 'warn', timeout: 1800 }); }
      else D.systems.push(v);
      renderPage();
    },
    'disc-source': (el) => { S.disc.source = el.dataset.value; renderPage(); },
    'disc-region': (el) => { S.disc.region = el.dataset.value; renderPage(); },
    'disc-max-inc': () => { S.disc.max = stepMax(S.disc.max, 1); renderPage(); },
    'disc-max-dec': () => { S.disc.max = stepMax(S.disc.max, -1); renderPage(); },
    'disc-all': () => { S.disc.max = S.disc.max === 'all' ? String(settings().max && settings().max !== 'all' ? settings().max : '30') : 'all'; renderPage(); },
    'disc-build': () => { const D = S.disc; startTask('list', { systems: D.systems.slice(), source: D.source, region: D.region, max: String(D.max) }); },
    'disc-clear': () => { S.listSummary = null; S.listFeed = []; renderPage(); },
    'ls-go': () => lsSearch(),
    'ls-add-one': (el) => { const r = S.ls.results && S.ls.results[+el.dataset.i]; if (r) lsAdd([r]); },
    'ls-add-sel': () => lsAdd((S.ls.results || []).filter((r) => S.ls.sel.has(r.file))),

    // Downloads
    'q-filter': (el) => { S.q.filter = el.dataset.value; renderPage(); },
    'dl-start': () => { S.dl.dry = false; startTask('download', { systems: null, max: 0, dry_run: false }); },
    'dl-dry': () => { S.dl.dry = true; startTask('download', { systems: null, max: 0, dry_run: true }); },
    'dl-sum-clear': () => { S.dl.summary = null; renderPage(); },
    'q-remove': async () => {
      const ids = Array.from(S.q.sel);
      if (!ids.length) return;
      try {
        const r = await api('/api/queue/remove', { method: 'POST', body: { ids } });
        S.q.sel = new Set();
        toast(`Removed ${plural(r.removed ?? ids.length, 'entry', 'entries')} from the queue`, { kind: 'ok', icon: 'trash' });
        await refetch(['queue', 'state']);
      } catch (e) { toast(e.message, { kind: 'error' }); }
    },

    // Library
    'lib-filter': (el) => { S.lib.filter = el.dataset.value; renderPage(); },
    'lib-view': (el) => { S.lib.view = el.dataset.value; store.set('libView', S.lib.view); renderPage(); },
    'lib-reset': () => { S.lib.q = ''; S.lib.filter = 'all'; renderPage(); },
    'lib-select': () => { S.lib.selecting = !S.lib.selecting; if (!S.lib.selecting) S.lib.sel = new Set(); renderPage(); },
    'lib-selall': () => { const items = libItems(); const all = items.every((g) => S.lib.sel.has(g.id)); S.lib.sel = all ? new Set() : new Set(items.map((g) => g.id)); renderPage(); },
    'lib-card': (el) => {
      const id = el.dataset.id;
      if (S.lib.selecting) { if (S.lib.sel.has(id)) S.lib.sel.delete(id); else S.lib.sel.add(id); renderPage(); }
      else openGameSheet(id);
    },
    'lib-open': (el) => openGameSheet(el.dataset.id),
    'lib-bulk-remove': () => confirmRemoveGames(Array.from(S.lib.sel)),

    // Saves
    'bk-toggle': (el) => {
      const n = el.dataset.name;
      if (S.saves.open === n) { S.saves.open = null; renderPage(); return; }
      S.saves.open = n; S.saves.sel = new Set();
      if (!S.saves.details[n] || S.saves.details[n].error) loadBackupDetail(n); else renderPage();
    },
    'bk-selchanged': () => { const d = S.saves.details[S.saves.open]; if (d && d.files) S.saves.sel = new Set(d.files.filter((f) => !f.same_as_card).map((f) => f.path)); renderPage(); },
    'bk-restore': async () => {
      const name = S.saves.open, files = Array.from(S.saves.sel);
      if (!name || !files.length) return;
      const d = S.saves.details[name] || {};
      const overwriting = (d.files || []).filter((f) => S.saves.sel.has(f.path) && f.on_card && !f.same_as_card).length;
      if (restoreTarget() === 'wifi' && wifiOn()) {
        const host = S.state.wifi.host;
        const ok = await confirmSheet({
          title: `Restore ${plural(files.length, 'save')} to the DSi over Wi-Fi?`, icon: 'wifi', tint: 'var(--accent)',
          message: `The selected save${files.length === 1 ? '' : 's'} from <b>${esc(fmtWhen(d.created || ''))}</b> will be sent to your DSi at <b class="mono">${esc(host)}</b>. Keep scpDS open and the lid up until it finishes.`,
          extra: `<div class="sheet-note">${I('shield')}<span>A safety backup of the saves currently on the DSi is copied to this PC first, so you can undo this.</span></div><ul class="sheet-list">${files.slice(0, 6).map((p) => `<li>${esc(p.split('/').pop())}</li>`).join('')}${files.length > 6 ? `<li class="muted">and ${files.length - 6} more…</li>` : ''}</ul>`,
          confirm: 'Restore over Wi-Fi', kind: 'primary'
        });
        if (ok) startTask('wifi_restore', { backup: name, files });
        return;
      }
      const el = await confirmSheet({
        title: `Restore ${plural(files.length, 'save')}?`, icon: 'clock-arrow', tint: 'var(--accent)',
        message: `The selected save${files.length === 1 ? '' : 's'} from <b>${esc(fmtWhen(d.created || ''))}</b> will be copied back to the card${overwriting ? `, replacing ${plural(overwriting, 'save')} that ${overwriting === 1 ? 'differs' : 'differ'} from this backup` : ''}.`,
        extra: `<div class="sheet-note">${I('shield')}<span>A safety backup of the saves currently on the card is made first, so you can undo this.</span></div><ul class="sheet-list">${files.slice(0, 6).map((p) => `<li>${esc(p.split('/').pop())}</li>`).join('')}${files.length > 6 ? `<li class="muted">and ${files.length - 6} more…</li>` : ''}</ul>`,
        confirm: 'Restore', kind: 'primary'
      });
      if (el) startTask('restore', { backup: name, files });
    },

    // SD
    'tidy-scan': () => startTask('tidy_scan', {}),
    'tidy-apply': async () => {
      const ids = Array.from(S.tidySel); if (!ids.length) return;
      const F = (S.findings || []).filter((f) => S.tidySel.has(f.id));
      const el = await confirmSheet({
        title: `Move ${plural(ids.length, 'item')} off the card?`, icon: 'checklist', tint: '#30D158',
        message: 'They’re moved into a dated backup folder on your PC, not deleted.',
        extra: `<ul class="sheet-list mono-list">${F.slice(0, 8).map((f) => `<li>${esc(f.path)}</li>`).join('')}${F.length > 8 ? `<li class="muted">and ${F.length - 8} more…</li>` : ''}</ul>`,
        confirm: 'Move off the card'
      });
      if (el) startTask('tidy_apply', { ids });
    },
    'cheats-pick': async () => {
      if (busy()) return;
      const path = await pick('file', 'Choose a cheat database', [['Cheat database', '*.dat *.zip'], ['All files', '*.*']]);
      if (path) startTask('cheats_install', { path });
    },
    'sort-browse': async () => {
      const p = await pick('folder', 'Choose your downloads folder');
      if (p) { S.sortPath = p; renderPage(); }
    },
    'sort-run': () => {
      const p = (S.sortPath ?? settings().downloads ?? '').trim();
      if (!p) { toast('Choose a downloads folder first', { kind: 'warn' }); return; }
      startTask('sort', { downloads: p, dry_run: !!S.sortDry });
    },

    // Wireless
    'bk-target': (el) => { S.saves.target = el.dataset.value; renderPage(); },
    'wl-pass': (el) => {
      S.wl.showPass = !S.wl.showPass;
      const inp = $('#wl-pass'); if (inp) inp.type = S.wl.showPass ? 'text' : 'password';
      el.innerHTML = I(S.wl.showPass ? 'eye-slash' : 'eye');
      el.setAttribute('aria-pressed', String(S.wl.showPass)); el.setAttribute('aria-label', `${S.wl.showPass ? 'Hide' : 'Show'} password`);
    },
    'wl-root': (el) => { saveSettings({ wifi_root: el.dataset.value }); renderPage(); },
    'wl-discover': () => startTask('wifi_discover', {}),
    'wl-check': () => startTask('wifi_check', {}),
    'wl-scan': () => startTask('wifi_scan', {}),
    'wl-send': () => startTask('wifi_send', { systems: null, max: 0 }),
    'wl-backup': () => startTask('wifi_backup', { force: false }),
    'wl-boxart': () => startTask('wifi_boxart', {}),
    'wl-cheats': async () => {
      if (busy()) return;
      const path = await pick('file', 'Choose a cheat database', [['Cheat database', '*.dat *.zip'], ['All files', '*.*']]);
      if (path) startTask('wifi_cheats', { path });
    },
    'wl-files': async () => {
      if (busy()) return;
      const dest = (wifiDest() || '').trim();
      if (!dest) { toast('Enter a folder on the DSi first', { kind: 'warn' }); return; }
      let paths = [];
      try {
        const r = await api('/api/pick', { method: 'POST', body: { kind: 'file', title: 'Choose files to send to the DSi', multiple: true } });
        paths = (r && (r.paths || (r.path ? [r.path] : []))) || [];
      } catch (e) { toast(e.message, { kind: 'error' }); return; }
      if (paths.length) startTask('wifi_upload', { paths, dest });
    },
    'wl-use-host': (el) => { S.wl.found = null; saveSettings({ wifi_host: el.dataset.value, wifi_port: parseInt(el.dataset.port, 10) || 21 }).then(() => refetch(['state'])); },
    'wl-feed-clear': () => { S.wifiFeed = []; renderPage(); },

    // Settings
    'set-browse': async (el) => {
      const key = el.dataset.key;
      const p = await pick('folder', el.dataset.title || 'Choose a folder');
      if (p) { await saveSettings({ [key]: p }); if (key === 'base_dir') refetch(); else renderPage(); }
    },
    'set-theme': (el) => { saveSettings({ theme: el.dataset.value }); renderPage(); },
    'set-style': (el) => { saveSettings({ style: el.dataset.value }); renderPage(); },
    'set-accent': (el) => { saveSettings({ accent: el.dataset.value }); renderPage(); },
    'set-source': (el) => { saveSettings({ source: el.dataset.value }); renderPage(); },
    'set-region': (el) => { saveSettings({ region: el.dataset.value }); renderPage(); },
    'set-max-inc': () => { saveSettings({ max: stepMax(settings().max, 1) }); renderPage(); },
    'set-max-dec': () => { saveSettings({ max: stepMax(settings().max, -1) }); renderPage(); },
    'set-max-all': () => { saveSettings({ max: settings().max === 'all' ? '30' : 'all' }); renderPage(); }
  };

  const CHANGE = {
    'q-sel': (el) => { const id = el.dataset.id; if (el.checked) S.q.sel.add(id); else S.q.sel.delete(id); renderPage(); },
    'q-selall': (el) => { const rows = qFiltered(); rows.forEach((e) => (el.checked ? S.q.sel.add(e.id) : S.q.sel.delete(e.id))); renderPage(); },
    'lib-sort': (el) => { S.lib.sort = el.value; renderPage(); },
    'ls-system': (el) => { const L = lsState(); L.system = el.value; if (L.q) lsSearch(); },
    'ls-sel': (el) => { const r = S.ls.results[+el.dataset.i]; if (!r) return; if (el.checked) S.ls.sel.add(r.file); else S.ls.sel.delete(r.file); lsUpdate(); },
    'ls-selall': (el) => { const L = S.ls; L.sel = el.checked ? new Set(L.results.filter((r) => !r.queued && !r.installed).map((r) => r.file)) : new Set(); lsUpdate(); },
    'bk-sel': (el) => { const p = el.dataset.path; if (el.checked) S.saves.sel.add(p); else S.saves.sel.delete(p); renderPage(); },
    'bk-selall': (el) => { const d = S.saves.details[S.saves.open]; S.saves.sel = el.checked && d && d.files ? new Set(d.files.map((f) => f.path)) : new Set(); renderPage(); },
    'tidy-sel': (el) => { const id = el.dataset.id; if (el.checked) S.tidySel.add(id); else S.tidySel.delete(id); renderPage(); },
    'sort-dry': (el) => { S.sortDry = el.checked; renderPage(); },
    'set-toggle': (el) => { saveSettings({ [el.dataset.key]: el.checked }); },
    'set-path': (el) => { const v = el.value.trim(); if (v !== (settings()[el.dataset.key] || '')) saveSettings({ [el.dataset.key]: v }).then(() => { if (el.dataset.key === 'base_dir') refetch(); }); },
    'disc-max': (el) => { const n = parseInt(el.value, 10); S.disc.max = n > 0 ? String(n) : S.disc.max; renderPage(); },
    'set-max': (el) => { const n = parseInt(el.value, 10); if (n > 0) saveSettings({ max: String(n) }); renderPage(); },
    'wl-set': (el) => {
      const k = el.dataset.key; let v = el.value.trim();
      if (k === 'wifi_port') { v = parseInt(v, 10); if (!(v > 0 && v < 65536)) { toast('Port must be a number like 21', { kind: 'warn' }); el.value = settings().wifi_port ?? 21; return; } }
      if (v === (settings()[k] ?? '')) return;
      saveSettings({ [k]: v }).then(() => { if (k === 'wifi_host' || k === 'wifi_port') refetch(['state']); });
    },
    'noop': () => {}
  };

  const INPUT = {
    'ls-q': (el) => { lsState().q = el.value; },
    'q-search': (el) => { S.q.q = el.value; const box = $('#q-list'); if (box) { box.innerHTML = renderQList(); } },
    'lib-search': (el) => { S.lib.q = el.value; const box = $('#lib-items'); if (box) box.innerHTML = renderLibItems(); },
    'sort-path': (el) => { S.sortPath = el.value; },
    'wl-dest': (el) => { S.wl.dest = el.value; },
    'wl-search': (el) => { S.wl.q = el.value; const box = $('#wl-list'); if (box) { box.innerHTML = renderWlList(); syncTaskButtons(); } },
    'conn': (el) => {
      const v = clamp(parseInt(el.value, 10) || 4, 1, 8);
      el.style.setProperty('--pct', `${((v - 1) / 7) * 100}%`);
      ['conn-val', 'conn-val2'].forEach((id) => { const b = document.getElementById(id); if (b) b.textContent = v; });
      if (S.state) S.state.settings.connections = v;
      clearTimeout(connTimer);
      connTimer = setTimeout(() => saveSettings({ connections: v }), 450);
    }
  };

  /* ================================================================ Files */
  // A file manager for the SD card (in this PC) or the DSi (over Wi-Fi, scpDS).
  const FM_PLACES = [['', 'Card root'], ['roms/nds', 'DS games'], ['roms/nds/saves', 'Saves'], ['_nds/TWiLightMenu/boxart', 'Box art'], ['_nds/TWiLightMenu/extras', 'Cheats & extras']];
  const fmState = () => S.fm || (S.fm = { src: null, path: '', list: null, root: '', error: null, loading: false, sel: new Set(), q: '', seq: 0 });
  const fmJoin = (dir, name) => [dir, name].filter(Boolean).join('/');
  const fmParent = (p) => p.split('/').slice(0, -1).join('/');
  function fmDefaultSrc() {
    const st = S.state || {};
    return st.sd && st.sd.present ? 'card' : wifiOn() ? 'dsi' : 'card';
  }
  async function fmLoad() {
    const F = fmState();
    const seq = ++F.seq;
    F.loading = true; F.error = null; scheduleRender();
    try {
      const r = await api(`/api/files?src=${encodeURIComponent(F.src)}&path=${encodeURIComponent(F.path)}`);
      if (seq !== F.seq) return;
      F.list = r.entries || []; F.root = r.root || '';
      const names = new Set(F.list.map((e) => e.name));
      F.sel = new Set([...F.sel].filter((n) => names.has(n)));
    } catch (e) {
      if (seq !== F.seq) return;
      if (e.status !== 409) F.list = null;
      F.error = e.message;
    }
    F.loading = false; scheduleRender();
  }
  function fmGo(path) { const F = fmState(); F.path = path; F.sel = new Set(); F.q = ''; F.list = null; fmLoad(); }
  function fmIcon(e) {
    if (e.type === 'dir') return ['folder', '#40C8E0'];
    const ext = (e.name.split('.').pop() || '').toLowerCase();
    if (['nds', 'dsi', 'srl', 'gba', 'gb', 'gbc', 'nes', 'sfc', 'smc', 'gen', 'md', 'sms', 'gg', 'pce', 'a26', 'a52', 'a78'].includes(ext)) return ['gamepad', '#BF5AF2'];
    if (['sav', 'dsv', 'srm', 'eep', 'fla', 'sra', 'sav1'].includes(ext)) return ['save', '#30D158'];
    if (['zip', '7z', 'rar'].includes(ext)) return ['archive', '#FF9F0A'];
    if (['png', 'jpg', 'jpeg', 'bmp', 'gif'].includes(ext)) return ['photo', '#FF375F'];
    if (['ini', 'txt', 'cfg', 'json', 'dat', 'ver'].includes(ext)) return ['doc', '#8E8E93'];
    return ['doc', '#8E8E93'];
  }
  const fmArchive = (name) => /\.(zip|7z)$/i.test(name);
  function fmItems() {
    const F = fmState(), q = F.q.trim().toLowerCase();
    return (F.list || []).filter((e) => !q || e.name.toLowerCase().includes(q));
  }
  function fmRows() {
    const F = fmState();
    if (F.list == null && F.loading) return `<div class="lib-list card glass fm-list">${[0, 1, 2, 3, 4, 5].map(() => `<div class="lrow">${skel(16, '16px', 4)}<div style="flex:1">${skel(12, '40%', 6)}</div>${skel(12, '70px', 6)}</div>`).join('')}</div>`;
    if (F.list == null) return `<section class="card glass warn-card">${empty('warning', 'Couldn’t open this folder', esc(F.error || ''), button('Try again', { kind: 'primary', icon: 'refresh', act: 'fm-refresh' }) + (F.path ? button('Back to the card root', { kind: 'glass', act: 'fm-cd', attrs: 'data-path=""' }) : ''))}</section>`;
    const items = fmItems();
    if (!F.list.length) return `<div class="card glass">${empty('folder', 'This folder is empty', F.src === 'dsi' ? 'Send files here from this PC with “Upload”.' : 'Copy files here from this PC with “Upload”.')}</div>`;
    if (!items.length) return `<div class="card glass">${empty('magnifier', 'Nothing matches', `No names here contain “${esc(F.q)}”.`)}</div>`;
    const allSel = items.every((e) => F.sel.has(e.name));
    return `<div class="lib-list card glass fm-list">
      <div class="lhead fm-row"><label class="check"><input type="checkbox" data-change="fm-selall" ${allSel ? 'checked' : ''} aria-label="Select all"><span class="cbox">${I('check')}</span></label>
        <span class="fm-name">Name</span><span class="fm-size">Size</span><span class="fm-date">Modified</span><span class="fm-acts"></span></div>
      ${items.map((e) => {
        const [ic, tint] = fmIcon(e), sel = F.sel.has(e.name), n = esc(e.name);
        const acts = [
          fmArchive(e.name) && (F.src === 'card' || /\.zip$/i.test(e.name)) ? `<button type="button" class="icon-btn" data-act="fm-extract" data-name="${n}" title="Extract" aria-label="Extract ${n}" data-task="files_extract">${I('archive')}</button>` : '',
          `<button type="button" class="icon-btn" data-act="fm-download" data-name="${n}" title="Copy to this PC" aria-label="Copy ${n} to this PC" data-task="files_download">${I('arrow-down')}</button>`,
          `<button type="button" class="icon-btn" data-act="fm-rename" data-name="${n}" title="Rename" aria-label="Rename ${n}" data-task="files_rename">${I('pencil')}</button>`,
          `<button type="button" class="icon-btn danger" data-act="fm-delete" data-name="${n}" title="Delete" aria-label="Delete ${n}" data-task="files_delete">${I('trash')}</button>`
        ].join('');
        return `<div class="lrow fm-row ${sel ? 'selected' : ''}" draggable="true" data-drag-name="${n}" ${e.type === 'dir' ? `data-drop-dir="${esc(fmJoin(F.path, e.name))}"` : ''}>
          <label class="check"><input type="checkbox" data-change="fm-sel" data-name="${n}" ${sel ? 'checked' : ''} aria-label="Select ${n}"><span class="cbox">${I('check')}</span></label>
          <span class="fm-name">${e.type === 'dir'
            ? `<button type="button" class="fm-link" data-act="fm-open" data-name="${n}"><span class="fm-ic" style="--tint:${tint}">${I(ic)}</span><span class="ellipsis">${n}</span></button>`
            : `<span class="fm-file" title="${n}"><span class="fm-ic" style="--tint:${tint}">${I(ic)}</span><span class="ellipsis">${n}</span></span>`}</span>
          <span class="fm-size num">${e.type === 'dir' ? '—' : fmtBytes(e.size)}</span>
          <span class="fm-date num">${esc(e.modified || '—')}</span>
          <span class="fm-acts">${acts}</span></div>`;
      }).join('')}</div>`;
  }
  function fmSelbar() {
    const F = fmState(), n = F.sel.size;
    if (!n) return '';
    return `<div class="fm-selbar card glass"><span><b class="num">${n}</b> selected</span><span class="spacer"></span>
      ${button('Copy to this PC', { kind: 'glass', size: 'sm', icon: 'arrow-down', act: 'fm-download', task: 'files_download' })}
      ${button('Delete…', { kind: 'danger', size: 'sm', icon: 'trash', act: 'fm-delete', task: 'files_delete' })}
      ${button('Clear', { kind: 'plain', size: 'sm', act: 'fm-clear' })}</div>`;
  }

  PAGE_RENDER.files = () => {
    const st = S.state; if (!st) return loadingPage('Files');
    const F = fmState();
    if (!F.src) { F.src = fmDefaultSrc(); setTimeout(fmLoad, 0); }
    const sd = st.sd || {}, w = st.wifi || {};
    const srcs = [['card', `${I('sd-card')}SD card`]];
    if (wifiOn()) srcs.push(['dsi', `${I('wifi')}DSi over Wi-Fi`]);
    const where = F.src === 'dsi' ? `On your DSi at ${esc(w.host || '')} · ${F.root === '/fat' ? 'flashcard' : 'SD card'}` : sd.present ? `On the SD card at ${esc(sd.root || '')}` : 'SD card';
    let out = pageHead('Files', where, srcs.length > 1 ? seg('fm-src', srcs, F.src, 'fm-src', { label: 'Where' }) : '');
    if (F.src === 'card' && !sd.present) {
      return out + `<section class="card glass warn-card">${empty('sd-card', 'The SD card isn’t in this PC', wifiOn() ? 'Browse the card inside your DSi over Wi-Fi instead, or insert it here.' : 'Insert the card, or set up your DSi on the Wireless page to browse it over Wi-Fi.',
        wifiOn() ? button('Browse the DSi', { kind: 'primary', icon: 'wifi', act: 'fm-src', attrs: 'data-value="dsi"' }) : button('Wireless page', { kind: 'primary', icon: 'wifi', act: 'nav-to', attrs: 'data-page="wireless"' }))}</section>`;
    }
    const parts = F.path ? F.path.split('/') : [];
    const crumbs = [`<button type="button" class="crumb" data-act="fm-cd" data-path="" data-drop-dir="">${I(F.src === 'dsi' ? 'wifi' : 'sd-card')}${F.src === 'dsi' ? 'DSi' : 'SD card'}</button>`]
      .concat(parts.map((p, i) => `<span class="crumb-sep">${I('chevron')}</span><button type="button" class="crumb" data-act="fm-cd" data-path="${esc(parts.slice(0, i + 1).join('/'))}" data-drop-dir="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`)).join('');
    out += `<div class="toolbar wrap fm-toolbar">
      <button type="button" class="icon-btn" data-act="fm-up" title="Up one folder" aria-label="Up one folder" ${F.path ? '' : 'disabled'}>${I('arrow-up')}</button>
      <nav class="crumbs" aria-label="Folder">${crumbs}</nav><span class="spacer"></span>
      <label class="search">${I('magnifier')}<input id="fm-search" type="search" placeholder="Filter this folder" value="${esc(F.q)}" data-input="fm-search" aria-label="Filter this folder"></label>
      ${button('', { kind: 'glass', icon: 'refresh', act: 'fm-refresh', attrs: 'title="Refresh" aria-label="Refresh"' })}
    </div>
    <div class="toolbar wrap">
      <div class="chip-row">${FM_PLACES.map(([p, l]) => `<button type="button" class="chip-toggle sm ${F.path === p ? 'on' : ''}" data-act="fm-cd" data-path="${esc(p)}">${esc(l)}</button>`).join('')}</div>
      <span class="spacer"></span>
      ${button('New folder', { kind: 'glass', size: 'sm', icon: 'plus', act: 'fm-mkdir', task: 'files_mkdir' })}
      ${button('Upload files…', { kind: 'glass', size: 'sm', icon: 'arrow-up', act: 'fm-upload', task: 'files_upload' })}
      ${button('Upload folder…', { kind: 'glass', size: 'sm', icon: 'folder', act: 'fm-upload-dir', task: 'files_upload' })}
    </div>`;
    if (wantsXferCard()) out += dlCard();
    if (F.error && F.list) out += `<div class="busy-note">${I('info')}<span>${esc(F.error)}</span></div>`;
    out += `<p class="hint fm-hint">${I('info')}Drag files or folders here from your PC to upload them; drag items onto a folder or the path above to move them.${F.src === 'dsi' ? ' Over Wi-Fi: about 0.7 MB/s to the DSi and 0.2 MB/s back; keep scpDS open with the lid up.' : ''}</p>`;
    out += taskBanner();
    out += fmDropbar();
    out += `<div id="fm-items" data-drop-label="${esc(`Drop to upload to /${F.path}${F.src === 'dsi' ? ' on the DSi' : ''}`)}">${fmRows()}</div>${fmSelbar()}`;
    return out;
  };

  function fmTargets(el) {
    const F = fmState();
    return el && el.dataset.name ? [el.dataset.name] : [...F.sel];
  }
  function promptSheet(o) {
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      const sheet = openSheet({
        title: o.title, icon: o.icon || 'folder', cls: 'sheet-confirm',
        body: `${o.message ? `<p class="sheet-msg">${o.message}</p>` : ''}<input id="prompt-in" class="field prompt-in" value="${esc(o.value || '')}" spellcheck="false" autocomplete="off" aria-label="${esc(o.label || o.title)}">`,
        actions: [{ label: 'Cancel', kind: 'glass', run: () => fin(null) }, { label: o.confirm || 'OK', kind: 'primary', run: (s) => { const v = $('#prompt-in', s.el).value.trim(); if (!v) return false; fin(v); return undefined; } }],
        onClose: () => setTimeout(() => fin(null), 0)
      });
      const input = $('#prompt-in', sheet.el);
      setTimeout(() => { input.focus(); const dot = o.selectStem ? input.value.lastIndexOf('.') : -1; input.setSelectionRange(0, dot > 0 ? dot : input.value.length); }, 60);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.sheet-actions .btn-primary', sheet.el).click(); } });
    });
  }

  Object.assign(ACT, {
    'fm-src': (el) => { const F = fmState(); if (F.src === el.dataset.value) return; F.src = el.dataset.value; F.list = null; F.sel = new Set(); fmLoad(); },
    'fm-cd': (el) => fmGo(el.dataset.path || ''),
    'fm-open': (el) => fmGo(fmJoin(fmState().path, el.dataset.name)),
    'fm-up': () => fmGo(fmParent(fmState().path)),
    'fm-refresh': () => fmLoad(),
    'fm-clear': () => { fmState().sel = new Set(); renderPage(); },
    'fm-mkdir': async () => {
      const F = fmState();
      const name = await promptSheet({ title: 'New folder', icon: 'folder', value: 'New folder', confirm: 'Create', label: 'Folder name' });
      if (name) startTask('files_mkdir', { src: F.src, path: F.path, name });
    },
    'fm-rename': async (el) => {
      const F = fmState(), old = el.dataset.name;
      const name = await promptSheet({ title: `Rename “${old}”`, icon: 'pencil', value: old, confirm: 'Rename', label: 'New name', selectStem: true });
      if (name && name !== old) startTask('files_rename', { src: F.src, path: fmJoin(F.path, old), name });
    },
    'fm-delete': async (el) => {
      const F = fmState(), names = fmTargets(el);
      if (!names.length) return;
      const entries = (F.list || []).filter((e) => names.includes(e.name));
      const size = entries.reduce((a, e) => a + (e.size || 0), 0), folders = entries.filter((e) => e.type === 'dir').length;
      const list = names.slice(0, 6).map((n) => `<li>${esc(n)}</li>`).join('') + (names.length > 6 ? `<li class="muted">and ${names.length - 6} more…</li>` : '');
      const dsi = F.src === 'dsi';
      const res = await confirmSheet({
        title: names.length === 1 ? `Delete “${names[0]}”?` : `Delete ${names.length} items?`, icon: 'trash', tint: '#FF453A', kind: 'danger',
        message: dsi ? `They’ll be deleted from the DSi${folders ? ', including everything inside the folders' : ''}.`
          : `They’ll be moved off the card into a dated <b>removed</b> folder on this PC, so nothing is lost${folders ? ' (folders with everything inside)' : ''}.`,
        extra: `<ul class="sheet-list">${list}</ul>${dsi ? `<div class="sheet-option"><div><b>Keep a copy on this PC</b><small>Copied to the <b>removed</b> folder first${size ? ` · about ${Math.max(1, Math.round(size / 200000))} s for ${fmtBytes(size)}` : ''}${folders ? ' plus the folders’ contents' : ''}.</small></div>${toggle('noop', true, 'Keep a copy', 'id="fm-keep"')}</div>` : ''}`,
        confirm: dsi ? 'Delete' : 'Move off the card'
      });
      if (!res) return;
      const keep = $('#fm-keep', res);
      startTask('files_delete', { src: F.src, paths: names.map((n) => fmJoin(F.path, n)), keep_copy: keep ? keep.checked : true });
    },
    'fm-download': async (el) => {
      const F = fmState(), names = fmTargets(el);
      if (!names.length) return;
      const to = await pick('folder', 'Copy to which folder on this PC?');
      if (to) startTask('files_download', { src: F.src, paths: names.map((n) => fmJoin(F.path, n)), to });
    },
    'fm-upload': async () => {
      const F = fmState();
      try {
        const r = await api('/api/pick', { method: 'POST', body: { kind: 'file', title: `Choose files to put in /${F.path}`, multiple: true } });
        const paths = (r && r.paths) || [];
        if (paths.length) startTask('files_upload', { src: F.src, dest: F.path, paths });
      } catch (e) { toast(e.message, { kind: 'error' }); }
    },
    'fm-upload-dir': async () => {
      const F = fmState();
      const dir = await pick('folder', `Choose a folder to put in /${F.path}`);
      if (dir) startTask('files_upload', { src: F.src, dest: F.path, paths: [dir] });
    },
    'fm-extract': (el) => {
      const F = fmState(), name = el.dataset.name, stem = name.replace(/\.[^.]+$/, '');
      openSheet({
        title: `Extract “${name}”`, icon: 'archive', cls: 'sheet-confirm',
        body: `<p class="sheet-msg">${F.src === 'dsi' ? 'The DSi unzips it itself, which is much faster than sending the files over Wi-Fi.' : 'Files that already exist are left as they are.'}</p>`,
        actions: [
          { label: 'Cancel', kind: 'glass' }, { spacer: true },
          { label: 'Extract here', kind: 'glass', task: 'files_extract', run: () => { startTask('files_extract', { src: F.src, path: fmJoin(F.path, name), into_folder: false }); } },
          { label: `Into “${stem}”`, kind: 'primary', task: 'files_extract', run: () => { startTask('files_extract', { src: F.src, path: fmJoin(F.path, name), into_folder: true }); } }
        ]
      });
    }
  });
  /* ---- drag and drop: files from the PC (upload) and rows onto folders (move) */
  const FM_DRAG = 'application/x-romtools-files';
  const dragHasFiles = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'));
  const dragIsRows = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes(FM_DRAG));
  let fmOver = null;
  function fmMark(el) {
    if (fmOver === el) return;
    if (fmOver) fmOver.classList.remove('fm-drop-over');
    fmOver = el;
    if (el) el.classList.add('fm-drop-over');
  }
  function fmDropEnd() { fmMark(null); const box = $('#fm-items'); if (box) box.classList.remove('fm-dropping'); }
  function fmDropbar() {
    const D = fmState().drop;
    if (!D) return '';
    const p = D.total ? D.done / D.total : 0;
    return `<div class="fm-dropbar card glass" id="fm-dropbar"><span class="fm-ic" style="--tint:var(--accent)">${I('arrow-up')}</span>
      <div class="fm-db-main"><div class="ellipsis" id="fm-db-text">Getting ${D.index} of ${D.count} ready · ${esc(D.name)}</div>${bar(p, 'bar-sm')}</div>
      <span class="num muted" id="fm-db-num">${fmtBytes(D.done)} / ${fmtBytes(D.total)}</span></div>`;
  }
  function fmPatchDropbar() {
    const el = $('#fm-dropbar'); if (!el) { scheduleRender(); return; }
    const D = fmState().drop; if (!D) return;
    el.outerHTML = fmDropbar();
  }
  function readAllEntries(reader) {
    return new Promise((resolve, reject) => {
      const out = [];
      const next = () => reader.readEntries((batch) => { if (!batch.length) resolve(out); else { out.push(...batch); next(); } }, reject);
      next();
    });
  }
  async function walkEntry(entry, prefix, out) {
    if (entry.isFile) out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), rel: prefix + entry.name });
    else if (entry.isDirectory) for (const k of await readAllEntries(entry.createReader())) await walkEntry(k, `${prefix}${entry.name}/`, out);
  }
  function stageFile(batch, rel, file, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `/api/files/stage?batch=${batch}&path=${encodeURIComponent(rel)}`);
      x.setRequestHeader('X-Token', TOKEN);
      x.upload.onprogress = (ev) => onProgress(ev.loaded);
      x.onload = () => {
        if (x.status >= 200 && x.status < 300) return resolve();
        let msg = `Upload failed (${x.status})`; try { msg = JSON.parse(x.responseText).error || msg; } catch (e) { /* keep */ }
        reject(new Error(msg));
      };
      x.onerror = () => reject(new Error('Can’t reach the ROM Tools server.'));
      x.send(file);
    });
  }
  async function fmDropUpload(entries, files, dest) {
    const F = fmState(), src = F.src;
    if (MOCK) { toast('Drag and drop needs the real app (not the demo).', { kind: 'warn' }); return; }
    if (busy()) { toast(`Please wait — ${S.task.label || TASK_NAMES[S.task.name]} is still running`, { kind: 'warn', icon: 'clock-arrow' }); return; }
    let list = [];
    try {
      if (entries.length) for (const en of entries) await walkEntry(en, '', list);
      else list = files.map((f) => ({ file: f, rel: f.name }));
    } catch (e) { toast(`Couldn’t read what you dropped: ${e.message}`, { kind: 'error' }); return; }
    if (!list.length) { toast('Nothing to upload there (empty folders are skipped).', { kind: 'warn' }); return; }
    const batch = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    const total = list.reduce((a, x) => a + x.file.size, 0);
    F.drop = { done: 0, total, count: list.length, index: 0, name: '' };
    renderPage();
    let done = 0;
    try {
      for (const [i, it] of list.entries()) {
        F.drop.index = i + 1; F.drop.name = it.rel;
        await stageFile(batch, it.rel, it.file, (loaded) => { F.drop.done = done + loaded; fmPatchDropbar(); });
        done += it.file.size; F.drop.done = done; fmPatchDropbar();
      }
    } catch (e) {
      F.drop = null; renderPage();
      toast(e.message, { kind: 'error', title: 'Upload failed' });
      return;
    }
    F.drop = null; renderPage();
    startTask('files_upload', { src, dest, batch });
  }

  document.addEventListener('dragstart', (e) => {
    const row = e.target.closest && e.target.closest('.fm-row[data-drag-name]');
    if (!row || S.page !== 'files') return;
    const F = fmState(), name = row.dataset.dragName;
    const names = F.sel.has(name) ? [...F.sel] : [name];
    e.dataTransfer.setData(FM_DRAG, JSON.stringify({ src: F.src, paths: names.map((n) => fmJoin(F.path, n)) }));
    e.dataTransfer.setData('text/plain', names.join('\n'));
    e.dataTransfer.effectAllowed = 'move';
    F.dragging = names.map((n) => fmJoin(F.path, n));
  });
  document.addEventListener('dragend', () => { fmState().dragging = null; fmDropEnd(); });
  document.addEventListener('dragover', (e) => {
    const files = dragHasFiles(e), rows = dragIsRows(e);
    if (!files && !rows) return;
    e.preventDefault();  // never let a dropped file replace the app window
    if (S.page !== 'files' || busy() || (fmState().drop)) { e.dataTransfer.dropEffect = 'none'; fmDropEnd(); return; }
    const F = fmState();
    let target = e.target.closest && e.target.closest('[data-drop-dir]');
    if (target && rows) {
      const dir = target.dataset.dropDir;
      const bad = (F.dragging || []).some((p) => dir === p || dir.startsWith(`${p}/`) || fmParent(p) === dir);
      if (bad) target = null;
    }
    if (rows && !target) { e.dataTransfer.dropEffect = 'none'; fmDropEnd(); return; }
    e.dataTransfer.dropEffect = rows ? 'move' : 'copy';
    fmMark(target);
    const box = $('#fm-items'); if (box) box.classList.toggle('fm-dropping', files && !target);
  });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) fmDropEnd(); });
  document.addEventListener('drop', (e) => {
    const files = dragHasFiles(e), rows = dragIsRows(e);
    if (!files && !rows) return;
    e.preventDefault();
    const target = e.target.closest && e.target.closest('[data-drop-dir]');
    fmDropEnd();
    if (S.page !== 'files') { if (files) toast('Open the Files page to upload by dragging.', { icon: 'folder' }); return; }
    const F = fmState();
    if (rows) {
      let data = null; try { data = JSON.parse(e.dataTransfer.getData(FM_DRAG)); } catch (err) { /* ignore */ }
      if (!data || !target || data.src !== F.src) return;
      const dest = target.dataset.dropDir;
      const paths = data.paths.filter((p) => fmParent(p) !== dest && dest !== p && !dest.startsWith(`${p}/`));
      if (paths.length) startTask('files_move', { src: F.src, paths, dest });
      return;
    }
    // Entries must be read now: the browser forgets them once this handler returns.
    const entries = [...(e.dataTransfer.items || [])].map((it) => (it.kind === 'file' && it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
    const plain = [...(e.dataTransfer.files || [])];
    fmDropUpload(entries, plain, target ? target.dataset.dropDir : F.path);
  });

  Object.assign(CHANGE, {
    'fm-sel': (el) => { const F = fmState(); if (el.checked) F.sel.add(el.dataset.name); else F.sel.delete(el.dataset.name); renderPage(); },
    'fm-selall': (el) => { const F = fmState(); F.sel = el.checked ? new Set(fmItems().map((e) => e.name)) : new Set(); renderPage(); }
  });
  Object.assign(INPUT, {
    'fm-search': (el) => { fmState().q = el.value; const box = $('#fm-items'); if (box) { box.innerHTML = fmRows(); syncTaskButtons(); } }
  });

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return;
    const fn = ACT[el.dataset.act];
    if (fn) { if (el.tagName === 'A') e.preventDefault(); fn(el, e); }
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]');
    if (el && CHANGE[el.dataset.change]) CHANGE[el.dataset.change](el, e);
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-input]');
    if (el && INPUT[el.dataset.input]) INPUT[el.dataset.input](el, e);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const w = $$('#sheet-root .sheet-wrap:not(.closing)').pop();
      if (w && w._close) { w._close(); e.preventDefault(); return; }
      if (S.page === 'library' && S.lib.selecting) { ACT['lib-select'](); return; }
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"][data-act]:not(button)')) {
      e.preventDefault(); e.target.click();
    }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('input[data-change]')) e.target.blur();
    if (e.key === 'Enter' && e.target.id === 'ls-q') { e.preventDefault(); lsSearch(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && (S.page === 'library' || S.page === 'downloads')) {
      const s = $('#lib-search') || $('#q-search'); if (s) { e.preventDefault(); s.focus(); s.select(); }
    }
  });
  // Box art that fails to load falls back to the banner icon.
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('cover-img')) return;
    const fb = img.dataset.fallback;
    const tile = document.createElement('div');
    tile.className = 'icon-tile'; tile.style.setProperty('--h', img.dataset.h || '210');
    tile.innerHTML = fb ? `<img class="pix" src="${esc(fb)}" alt="">` : '';
    img.replaceWith(tile);
  }, true);
  let resizeT = null;
  window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => layoutSegs(document), 80); });

  /* ============================================================ log drawer */
  function setLogOpen(open) {
    S.logOpen = open;
    const d = $('#log');
    d.classList.toggle('open', open);
    $('#log-head').setAttribute('aria-expanded', String(open));
    if (open) renderLogBody();
  }

  /* ================================================================== boot */
  async function boot() {
    document.documentElement.classList.toggle('is-mock', MOCK);
    applyTheme();
    renderNav(); renderActivity();
    navigate(S.page, true);
    $('#log-head').innerHTML = `<span class="log-ic">${I('terminal')}</span><b>Activity log</b><span class="log-last" id="log-last"></span><span class="log-count num" id="log-count">0</span>
      <span class="log-tools"><button type="button" class="icon-btn" data-act="log-copy" title="Copy log" aria-label="Copy log">${I('copy')}</button><button type="button" class="icon-btn" data-act="log-clear" title="Clear log" aria-label="Clear log">${I('trash')}</button></span>
      <span class="log-chev">${I('chevron-down')}</span>`;
    connectEvents();
    try {
      await Promise.all([loadState(), loadLibrary().catch(() => { S.library = []; }), loadQueue().catch(() => {}), loadBackups().catch(() => {}), loadWifi().catch(() => { S.wlib = { scanned: null, host: null, games: [] }; })]);
      S.loadError = null;
      if (S.state && S.state.task && S.state.task.status === 'running') { S.task = S.state.task; S.startedId = S.task.id; }
    } catch (e) {
      S.loadError = e.message;
      setTimeout(() => { if (!S.state) refetch(); }, 4000);
    }
    renderNav(); renderActivity(); renderPage(true);
  }
  boot();
})();
