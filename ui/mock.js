/* ROM Tools — mock backend.
 * Active when the api-token meta still holds the template placeholder (page opened as a
 * plain file / without the server) or when the URL contains ?mock=1.
 * Implements every endpoint of docs/API.md in memory and emits SSE-equivalent events. */
(function () {
  'use strict';

  var meta = document.querySelector('meta[name="api-token"]');
  var tok = meta ? (meta.getAttribute('content') || '') : '';
  var PLACEHOLDER = '{{' + 'TOKEN' + '}}';
  var enabled = !tok || tok === PLACEHOLDER || /[?&]mock=1(&|$)/.test(location.search);
  if (!enabled) { window.RomMock = { enabled: false }; return; }

  /* ---------------------------------------------------------------- helpers */
  var MB = 1048576;
  var seed = 20261205;
  function rnd() { // mulberry32 — deterministic sample data
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  function between(a, b) { return a + Math.random() * (b - a); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function stamp(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function hms(d) { d = d || new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function fileStamp(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()); }
  function hash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function slug(s) { return s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''); }
  function xml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function daysAgo(n, h, m) { var d = new Date(); d.setDate(d.getDate() - n); d.setHours(h, m, 0, 0); return d; }

  /* ------------------------------------------------------- generated images */
  function initials(title) {
    var words = title.replace(/[^A-Za-z0-9&' ]+/g, ' ').split(/\s+/).filter(function (w) {
      return w && /^[A-Za-z0-9]/.test(w) && !/^(the|of|and|a|in|to|with|ds|version)$/i.test(w);
    });
    return (words.slice(0, 2).map(function (w) { return w[0]; }).join('') || '?').toUpperCase();
  }
  function coverUrl(title, code) {
    var h1 = hash(title) % 360, h2 = (h1 + 35 + hash(code || title) % 70) % 360;
    var main = title.split(' - ')[0].replace(/, The$/, '');
    var sub = title.indexOf(' - ') > 0 ? title.split(' - ').slice(1).join(' - ') : '';
    if (sub.length > 30) sub = sub.slice(0, 29) + '…';
    var mainLine = main.length > 22 ? main.slice(0, 21) + '…' : main;
    var cx = 40 + hash(title + 'x') % 180, cy = 60 + hash(title + 'y') % 120;
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 230" width="256" height="230">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(' + h1 + ',72%,62%)"/><stop offset="1" stop-color="hsl(' + h2 + ',68%,34%)"/></linearGradient>' +
      '<radialGradient id="r" cx=".22" cy=".18" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>' +
      '<rect width="256" height="230" fill="url(#g)"/>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="92" fill="#fff" opacity=".10"/>' +
      '<circle cx="' + (256 - cx) + '" cy="' + (230 - cy / 2) + '" r="60" fill="#000" opacity=".10"/>' +
      '<rect width="256" height="230" fill="url(#r)"/>' +
      '<rect width="256" height="24" fill="#000" opacity=".28"/>' +
      '<text x="12" y="16.5" font-family="Segoe UI,Arial,sans-serif" font-size="11" font-weight="700" letter-spacing="1.5" fill="#fff" opacity=".92">NINTENDO DS</text>' +
      '<text x="128" y="128" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="74" font-weight="800" fill="#fff" opacity=".96">' + xml(initials(title)) + '</text>' +
      '<text x="128" y="176" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="17" font-weight="700" fill="#fff">' + xml(mainLine) + '</text>' +
      (sub ? '<text x="128" y="198" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="13" fill="#fff" opacity=".82">' + xml(sub) + '</text>' : '') +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  var iconCache = {};
  function iconUrl(key) {
    if (iconCache[key]) return iconCache[key];
    var c = document.createElement('canvas'); c.width = c.height = 32;
    var x = c.getContext('2d'); var h = hash(key);
    var hue = h % 360;
    x.fillStyle = 'hsl(' + hue + ',55%,22%)'; x.fillRect(2, 2, 28, 28);
    x.fillStyle = 'hsl(' + hue + ',65%,38%)'; x.fillRect(3, 3, 26, 26);
    var bits = hash(key + 'bits');
    for (var yy = 0; yy < 6; yy++) for (var xx = 0; xx < 3; xx++) {
      if ((bits >>> (yy * 3 + xx)) & 1) {
        x.fillStyle = 'hsl(' + ((hue + 30 * ((yy + xx) % 3)) % 360) + ',90%,' + (62 + 6 * (xx % 2)) + '%)';
        x.fillRect(4 + xx * 4, 4 + yy * 4, 4, 4); x.fillRect(4 + (5 - xx) * 4, 4 + yy * 4, 4, 4);
      }
    }
    x.fillStyle = 'rgba(255,255,255,.55)'; x.fillRect(3, 3, 26, 1);
    var url; try { url = c.toDataURL('image/png'); } catch (e) { url = coverUrl(key, ''); }
    return (iconCache[key] = url);
  }

  /* ------------------------------------------------------------ sample data */
  var PUB = [[/^Pokemon -/, 'GAME FREAK inc.'], [/^Pokemon Mystery/, 'Nintendo'], [/Castlevania|Elite Beat/, 'Konami'],
    [/Chrono|Dragon Quest|Final Fantasy|World Ends/, 'Square Enix'], [/Phoenix|Ghost Trick|Okamiden/, 'CAPCOM'],
    [/Layton/, 'LEVEL-5'], [/Sonic/, 'SEGA'], [/Radiant/, 'ATLUS'], [/Scribblenauts/, 'Warner Bros.']];
  function prettyTitle(t) {
    var m = /^(.*), The$/.exec(t); if (m) t = 'The ' + m[1];
    return t.replace(/^Pokemon/, 'Pokémon').replace(/ - /, ': ');
  }
  function banner(t) {
    var pub = 'Nintendo';
    for (var i = 0; i < PUB.length; i++) if (PUB[i][0].test(t)) pub = PUB[i][1];
    return prettyTitle(t) + '\n' + pub;
  }

  // [title, code, regions, tags, sizeMB, extra]
  var G = [
    ['Pokemon - Black Version 2', 'IREO', ['USA', 'Europe'], ['NDSi Enhanced'], 512, { save: 512, played: 11, rank: 1 }],
    ['Pokemon - White Version 2', 'IRDO', ['USA', 'Europe'], ['NDSi Enhanced'], 512, { cheats: false }],
    ['Pokemon - HeartGold Version', 'IPKE', ['USA'], [], 128, { save: 512, played: 24, rank: 3 }],
    ['Pokemon - SoulSilver Version', 'IPGE', ['USA'], [], 128, {}],
    ['Pokemon - Platinum Version', 'CPUE', ['USA'], [], 128, { save: 512, played: 7, rank: 6 }],
    ['Pokemon Mystery Dungeon - Explorers of Sky', 'C2SE', ['USA'], [], 64, { played: 1 }],
    ['New Super Mario Bros.', 'A2DE', ['USA'], [], 32, { save: 8, played: 9, rank: 2 }],
    ['Mario Kart DS', 'AMCE', ['USA', 'Australia'], [], 32, { save: 8, played: 31, rank: 4 }],
    ['Super Mario 64 DS', 'ASME', ['USA'], ['Rev 1'], 16, { played: 3 }],
    ["Mario & Luigi - Bowser's Inside Story", 'CLJE', ['USA'], [], 64, { save: 64, played: 5, rank: 7 }],
    ['Mario Party DS', 'AMPE', ['USA'], [], 32, {}],
    ["Yoshi's Island DS", 'AYWE', ['USA'], [], 32, {}],
    ['Animal Crossing - Wild World', 'ADME', ['USA', 'Australia'], [], 32, { save: 256, played: 18, rank: 5 }],
    ['Legend of Zelda, The - Phantom Hourglass', 'AZEE', ['USA'], [], 64, { save: 8, played: 4 }],
    ['Legend of Zelda, The - Spirit Tracks', 'BKIE', ['USA'], [], 128, {}],
    ['Professor Layton and the Curious Village', 'A5FE', ['USA'], [], 64, { save: 8, played: 2 }],
    ['Professor Layton and the Diabolical Box', 'YLTE', ['USA'], [], 128, {}],
    ['Phoenix Wright - Ace Attorney', 'AGYE', ['USA'], [], 64, { save: 8, played: 6, rank: 8 }],
    ['Ghost Trick - Phantom Detective', 'BGTE', ['USA'], [], 128, { noBoxart: true }],
    ['Kirby - Super Star Ultra', 'YKWE', ['USA'], [], 64, { played: 2 }],
    ['Kirby - Canvas Curse', 'ATKE', ['USA'], [], 32, {}],
    ['Castlevania - Dawn of Sorrow', 'ACVE', ['USA'], [], 64, { save: 8, played: 3 }],
    ['Castlevania - Order of Ecclesia', 'YR9E', ['USA'], [], 64, {}],
    ['Chrono Trigger', 'YQUE', ['USA'], [], 64, { save: 8, played: 8 }],
    ['Dragon Quest IX - Sentinels of the Starry Skies', 'YDQE', ['USA'], [], 256, {}],
    ['Dragon Quest V - Hand of the Heavenly Bride', 'YVHE', ['USA'], [], 128, {}],
    ['World Ends with You, The', 'AWLE', ['USA'], [], 128, { played: 1 }],
    ['Metroid Prime Hunters', 'AMHE', ['USA'], ['Rev 1'], 64, {}],
    ['Advance Wars - Dual Strike', 'AWRE', ['USA', 'Australia'], [], 32, {}],
    ['Brain Age - Train Your Brain in Minutes a Day!', 'ANDE', ['USA'], [], 32, { played: 1 }],
    ['Tetris DS', 'ATRE', ['USA', 'Australia'], [], 16, { save: 8, played: 14 }],
    ['Picross DS', 'APRE', ['USA'], [], 16, {}],
    ['Elite Beat Agents', 'AOSE', ['USA'], [], 64, {}],
    ['Hotel Dusk - Room 215', 'AHDE', ['USA'], [], 128, {}],
    ['Radiant Historia', 'BRHE', ['USA'], [], 128, { noBoxart: true, cheats: false }],
    ['Final Fantasy III', 'AFFE', ['USA'], [], 64, {}],
    ['Sonic Rush', 'ASCE', ['USA', 'Europe'], [], 32, {}],
    ['Okamiden', 'BOKE', ['USA'], [], 256, {}],
    ['Scribblenauts', 'CSNE', ['USA'], [], 32, {}],
    ['WarioWare - Touched!', 'AWIE', ['USA', 'Australia'], [], 32, {}],
    ['Nintendogs - Dachshund & Friends', 'ADGE', ['USA'], [], 16, { cheats: false }]
  ];
  var HB = [
    ['nesDS', 'nesDS.nds', 'nesDS\nNES emulator for DS', 2.1, 4],
    ['GameYob', 'GameYob.nds', 'GameYob\nGame Boy emulator', 1.4, 2],
    ['DSiDL', 'DSiDL.nds', 'DSiDL\nDownload over Wi-Fi', 0.6, 0],
    ['Dumpling', 'dumpling.nds', 'GodMode9i\nfile manager', 0.9, 0],
    ['Tuna-viDS', 'tuna-vids.nds', '', 0.7, 1]
  ];

  function fileName(t, regions, tags) {
    return t + ' (' + regions.join(', ') + ')' + tags.map(function (x) { return ' (' + x + ')'; }).join('') + '.nds';
  }

  var library = [];
  function makeGame(t, code, regions, tags, sizeMB, ex) {
    var file = fileName(t, regions, tags);
    var id = 'nds/' + file;
    var g = {
      id: id, file: file, folder: 'nds', title: t, banner_title: banner(t), code: code,
      regions: regions, tags: tags, size: Math.round(sizeMB * MB), homebrew: false,
      boxart_url: ex.noBoxart ? null : coverUrl(t, code),
      icon_url: iconUrl(code),
      save: ex.save ? { exists: true, size: ex.save * 1024, modified: stamp(daysAgo(Math.floor(rnd() * 20), 8 + Math.floor(rnd() * 14), Math.floor(rnd() * 60))) } : { exists: false },
      cheats: ex.cheats !== false, played: ex.played || 0, recent_rank: ex.rank || null
    };
    return g;
  }
  G.forEach(function (r) { library.push(makeGame(r[0], r[1], r[2], r[3], r[4], r[5])); });
  HB.forEach(function (r) {
    library.push({
      id: 'nds/Homebrew/' + r[1], file: r[1], folder: 'nds/Homebrew', title: r[0], banner_title: r[2], code: null,
      regions: [], tags: [], size: Math.round(r[3] * MB), homebrew: true, boxart_url: null, icon_url: iconUrl(r[1]),
      save: { exists: false }, cheats: false, played: r[4], recent_rank: null
    });
  });
  library[0].save.modified = stamp(daysAgo(0, 16, 20));

  /* queue */
  var queue = { updated: stamp(daysAgo(0, 17, 23)), entries: [] };
  function qEntry(t, system, status, src, rank, regions, listTitle, extra) {
    var id = (src === 'vimm' ? 'vimm:' : src === 'wikipedia' ? 'wiki:' : 'q:') + system + ':' + slug(t);
    var e = {
      id: id, system: system, title: t, status: status, list_source: src, rank: rank, regions: regions || ['USA'],
      url: 'https://vimm.net/vault/' + (17000 + hash(t) % 9000),
      info_url: src === 'wikipedia' ? 'https://en.wikipedia.org/wiki/' + encodeURIComponent((listTitle || t).replace(/ /g, '_')) : null,
      list_title: listTitle || null
    };
    Object.defineProperty(e, '_mock', { value: extra || {}, enumerable: false, writable: true });
    return e;
  }
  G.slice(0, 34).forEach(function (r, i) {
    var src = i % 3 === 0 ? 'vimm' : (i % 7 === 5 ? null : 'wikipedia');
    queue.entries.push(qEntry(r[0], 'DS', 'sorted', src, src ? 1 + (hash(r[0]) % 60) : null, r[2], src === 'wikipedia' ? prettyTitle(r[0]) : null));
  });
  [
    ['Golden Sun - Dark Dawn', 'wikipedia', 41, 'Golden Sun: Dark Dawn', {}],
    ['Rhythm Heaven', 'vimm', 3, null, {}],
    ['Mario & Luigi - Partners in Time', 'wikipedia', 28, 'Mario & Luigi: Partners in Time', {}],
    ['999 - Nine Hours, Nine Persons, Nine Doors', 'vimm', 7, null, {}],
    ['Pokemon Ranger - Guardian Signs', 'wikipedia', 33, 'Pokémon Ranger: Guardian Signs', {}],
    ['Kirby Mass Attack', 'vimm', 12, null, {}],
    ['Etrian Odyssey III - The Drowned City', 'vimm', 19, null, { outcome: 'missing' }],
    ['Contra 4', 'wikipedia', 57, 'Contra 4', { outcome: 'failed' }]
  ].forEach(function (r) { queue.entries.push(qEntry(r[0], 'DS', 'pending', r[1], r[2], ['USA'], r[3], r[4])); });
  queue.entries.push(qEntry('Metroid - Zero Mission', 'GBA', 'pending', 'wikipedia', 9, ['USA'], 'Metroid: Zero Mission', { gba: true }));
  queue.entries.push(qEntry('Pokemon - Emerald Version', 'GBA', 'sorted', 'wikipedia', 2, ['USA', 'Europe'], 'Pokémon Emerald'));
  queue.entries.push(qEntry('Mother 3', 'GBA', 'no-match', 'vimm', 14, ['Japan'], null));
  queue.entries.push(qEntry('Pokemon - Black Version 2', 'DS', 'duplicate', 'wikipedia', 12, ['USA', 'Europe'], 'Pokémon Black 2 and White 2'));
  queue.entries.push(qEntry('Mario Kart DS', 'DS', 'duplicate', 'vimm', 1, ['USA', 'Australia'], null));
  queue.entries.push(qEntry('New Super Mario Bros.', 'DS', 'duplicate', 'vimm', 2, ['USA'], null));
  queue.entries.push(qEntry('Nintendogs - Lab & Friends', 'DS', 'duplicate', 'wikipedia', 1, ['USA'], 'Nintendogs'));
  queue.entries.push(qEntry('Final Fantasy Tactics A2 - Grimoire of the Rift', 'DS', 'no-match', 'wikipedia', 48, ['USA'], 'Final Fantasy Tactics A2: Grimoire of the Rift'));
  queue.entries.push(qEntry('Jump Ultimate Stars', 'DS', 'no-match', 'vimm', 16, ['Japan'], null));

  /* backups */
  var backups = [];
  function savePath(g) { return 'roms/nds/saves/' + g.file.replace(/\.nds$/, '.sav'); }
  function makeBackup(d, sameRatio, extraOld) {
    var files = library.filter(function (g) { return g.save.exists; }).map(function (g, i) {
      return { path: savePath(g), size: g.save.size, on_card: true, same_as_card: rnd() < sameRatio || i === 0 && sameRatio > .9 };
    });
    (extraOld || []).forEach(function (t) { files.push({ path: 'roms/nds/saves/' + t + '.sav', size: 8192 * (1 + Math.floor(rnd() * 8)), on_card: false, same_as_card: false }); });
    return { name: 'saves-' + fileStamp(d) + '.zip', created: stamp(d), size: files.reduce(function (a, f) { return a + Math.round(f.size * 0.18); }, 0), files: files };
  }
  backups.push(makeBackup(daysAgo(0, 18, 7), 0.92, ['Kirby - Squeak Squad (USA)', 'Pokemon - Diamond Version (USA)', 'Sonic Colors (USA)', 'Picross 3D (USA)', 'Star Fox Command (USA)', 'Custom Robo Arena (USA)']));
  backups.push(makeBackup(daysAgo(7, 21, 15), 0.5, ['Kirby - Squeak Squad (USA)', 'Pokemon - Diamond Version (USA)', 'Sonic Colors (USA)', 'Star Fox Command (USA)']));
  backups.push(makeBackup(daysAgo(21, 9, 30), 0.2, ['Pokemon - Diamond Version (USA)']));
  backups.forEach(function (b) { b.files.sort(function (a, c) { return a.path.localeCompare(c.path); }); });

  var settings = {
    base_dir: 'F:\\roms', downloads: 'C:\\Users\\Player\\Downloads', connections: 4, delete_archives: true,
    region: 'ALL', source: 'both', max: '30', systems: ['DS'], theme: 'auto', style: 'flat', accent: '',
    auto_backup: true, boxart_after_download: true,
    wifi_host: /[?&]wifihost=0/.test(location.search) ? '' : '192.168.1.23', wifi_port: 21, wifi_user: '', wifi_pass: '', wifi_root: '/sd'
  };
  var SYSTEMS = [
    { code: 'DS', name: 'Nintendo DS', folder: 'nds', wikipedia: true, lolroms: true },
    { code: 'GBA', name: 'Game Boy Advance', folder: 'gba', wikipedia: true, lolroms: true },
    { code: 'GBC', name: 'Game Boy Color', folder: 'gb', wikipedia: true, lolroms: true },
    { code: 'GB', name: 'Game Boy', folder: 'gb', wikipedia: true, lolroms: true },
    { code: 'NES', name: 'Nintendo Entertainment System', folder: 'nes', wikipedia: true, lolroms: true },
    { code: 'SNES', name: 'Super Nintendo', folder: 'snes', wikipedia: true, lolroms: true },
    { code: 'GEN', name: 'Sega Genesis', folder: 'gen', wikipedia: false, lolroms: true }
  ];
  var sd = {
    present: true, root: 'F:\\', label: 'NDSXL', fs: 'FAT32', cluster: 32768, total: 255768657920, free: 0,
    twilight: { installed: 'v27.25.1', latest: 'v27.25.1', update: false },
    bootstrap: { installed: 'v2.17.0', latest: null, update: false },
    cheats: { installed: true, name: "DeadSkullzJr's NDS(i) Cheat Database", date: '2026-10-31', games: 4320 },
    gba_bios: false
  };
  var OTHER_USED = 1.62 * 1024 * MB;
  var findingsPool = [
    { id: 'f1', kind: 'placeholder', path: 'roms/gba/Place GBA ROMs here', detail: 'TWiLight placeholder file', size: 0, recommended: true },
    { id: 'f2', kind: 'placeholder', path: 'roms/snes/Place SNES ROMs here', detail: 'TWiLight placeholder file', size: 0, recommended: true },
    { id: 'f3', kind: 'empty_folder', path: 'roms/nds/New folder', detail: 'Empty folder', size: 0, recommended: true },
    { id: 'f4', kind: 'orphan_save', path: 'roms/nds/saves/Kirby - Squeak Squad (USA).sav', detail: 'Save file without a matching game', size: 8192, recommended: false },
    { id: 'f5', kind: 'stray_archive', path: 'roms/nds/Contra 4 (USA).7z', detail: 'Archive left on the card after extracting', size: 18874368, recommended: true },
    { id: 'f6', kind: 'partial_download', path: 'roms/nds/Rhythm Heaven (USA).nds.part', detail: 'Unfinished download', size: 12582912, recommended: true },
    { id: 'f7', kind: 'empty_folder', path: 'roms/gb/saves', detail: 'Empty folder', size: 0, recommended: false }
  ];
  var lastFindings = [];

  /* wireless (scpDS) */
  var NOWIFI = /[?&]nowifi=1/.test(location.search);
  var DEMO = 20; // Wi-Fi transfers report real ~0.7 MB/s speeds but run 20x faster in the demo
  var wifiState = { online: NOWIFI ? false : true, checked: stamp(daysAgo(0, 19, 2)), last_scan: stamp(daysAgo(0, 19, 3)) };
  var wifiBackupFresh = false;
  var wifiLib = library.filter(function (g, i) { return i !== 5 && i !== 12 && i !== 30; }).map(function (g) {
    return { path: '/sd/roms/' + g.id, file: g.file, folder: g.folder, title: g.title, size: g.size, homebrew: g.homebrew, save: !!g.save.exists, boxart: !!g.boxart_url };
  });
  function addWifiGame(title, file, size) {
    wifiLib = wifiLib.filter(function (g) { return g.file !== file; });
    wifiLib.push({ path: settings.wifi_root + '/roms/nds/' + file, file: file, folder: 'nds', title: title, size: size, homebrew: false, save: false, boxart: true });
  }
  var wifiStaged = [
    { title: 'Picross 3D', file: 'Picross 3D (USA).nds', size: 64 * MB },
    { title: 'Kirby - Squeak Squad', file: 'Kirby - Squeak Squad (USA).nds', size: 64 * MB }
  ];
  function fmtMB(b) { return (b / MB).toFixed(b < 10 * MB ? 1 : 0) + ' MB'; }
  async function reach() {
    if (!settings.wifi_host) throw new Error('Set your DSi’s address on the Wireless page first.');
    log('Connecting to scpDS at ' + settings.wifi_host + ':' + settings.wifi_port + '…');
    await wait(NOWIFI ? 1800 : 450);
    wifiState.checked = stamp();
    if (NOWIFI) { wifiState.online = false; changed(['state']); throw new Error('Can’t reach scpDS at ' + settings.wifi_host + ':' + settings.wifi_port + '. Is scpDS open on the DSi and on the same Wi-Fi?'); }
    if (wifiState.online !== true) { wifiState.online = true; changed(['state']); }
  }
  async function upload(label, size, dir, failMidway) {
    var done = 0, sp = between(0.6, 0.78) * MB;
    if (dir === 'down') sp *= 0.85;
    while (done < size) {
      await wait(200);
      var s = sp * (0.85 + Math.random() * 0.3);
      done = Math.min(size, done + s * 0.2 * DEMO);
      if (failMidway && done > size * 0.45) return false;
      emit('progress', { label: label, done: Math.round(done), total: size, speed: Math.round(s), eta: Math.round((size - done) / s), connections: 1, direction: dir });
    }
    return true;
  }
  var codeSeq = 0;

  function buildState() {
    var games = library.filter(function (g) { return !g.homebrew; });
    var libSize = library.reduce(function (a, g) { return a + g.size; }, 0);
    var s = clone(sd);
    if (s.present) s.free = Math.max(0, s.total - libSize - OTHER_USED);
    var counts = sd.present ? {
      games: games.length, homebrew: library.length - games.length,
      saves: library.filter(function (g) { return g.save.exists; }).length,
      boxart_have: games.filter(function (g) { return g.boxart_url; }).length,
      boxart_missing: games.filter(function (g) { return !g.boxart_url; }).length,
      cheats_covered: games.filter(function (g) { return g.cheats; }).length,
      queue_pending: queue.entries.filter(function (e) { return e.status === 'pending'; }).length,
      queue_installed: queue.entries.filter(function (e) { return e.status === 'sorted'; }).length,
      queue_unmatched: queue.entries.filter(function (e) { return e.status === 'no-match'; }).length,
      backups: backups.length, last_backup: backups[0] ? backups[0].created : null, library_size: libSize
    } : { games: 0, homebrew: 0, saves: 0, boxart_have: 0, boxart_missing: 0, cheats_covered: 0, queue_pending: 0, queue_installed: 0, queue_unmatched: 0, backups: backups.length, last_backup: backups[0] ? backups[0].created : null, library_size: 0 };
    if (!sd.present) s = { present: false, root: null, label: null, fs: null, cluster: null, total: null, free: null, twilight: null, bootstrap: null, cheats: null, gba_bios: null };
    return {
      app: { name: 'ROM Tools', version: '1.0.0' }, settings: clone(settings), sd: s, counts: counts,
      wifi: {
        configured: !!settings.wifi_host, host: settings.wifi_host || null, port: settings.wifi_port,
        online: settings.wifi_host ? wifiState.online : null, checked: settings.wifi_host ? wifiState.checked : null,
        staged: wifiStaged.length, staged_size: wifiStaged.reduce(function (a, f) { return a + f.size; }, 0), last_scan: wifiState.last_scan
      },
      task: current ? clone(current) : null, systems: clone(SYSTEMS), region_choices: ['ALL', 'USA'], source_choices: ['vimm', 'wikipedia', 'both']
    };
  }
  if (/[?&]nosd=1/.test(location.search)) sd.present = false;

  /* ------------------------------------------------------------ event bus */
  var listeners = [];
  function emit(type, data) {
    var payload = clone(data);
    listeners.forEach(function (fn) { setTimeout(function () { fn(type, clone(payload)); }, 0); });
  }
  function log(line, level) { emit('log', { line: line, level: level || 'info' }); }
  function changed(what) { emit('state_changed', { what: what }); }

  /* --------------------------------------------------------------- tasks */
  var current = null, cancelFlag = false, tid = 6;
  var CANCEL = { cancelled: true };
  function check() { if (cancelFlag) throw CANCEL; }
  async function wait(ms) { var end = Date.now() + ms; while (Date.now() < end) { check(); await sleep(Math.min(100, end - Date.now())); } check(); }
  function setProgress(t, done, total) { t.progress = { done: done, total: total }; emit('task_progress', { done: done, total: total }); }

  function makeBackupNow() {
    var files = library.filter(function (g) { return g.save.exists; }).map(function (g) { return { path: savePath(g), size: g.save.size, on_card: true, same_as_card: true }; });
    var b = { name: 'saves-' + fileStamp() + '.zip', created: stamp(), size: files.reduce(function (a, f) { return a + Math.round(f.size * 0.18); }, 0), files: files };
    backups.forEach(function (ob) { ob.files.forEach(function (f) { if (f.on_card) f.same_as_card = false; }); });
    backups.unshift(b);
    return b;
  }

  var TASKS = {
    download: async function (p, t) {
      var dry = !!p.dry_run;
      var pend = queue.entries.filter(function (e) { return e.status === 'pending' && (!p.systems || p.systems.indexOf(e.system) >= 0); });
      if (p.max && +p.max > 0) pend = pend.slice(0, +p.max);
      t.label = (dry ? 'Dry run · ' : 'Downloading ') + pend.length + ' game' + (pend.length === 1 ? '' : 's');
      emit('task_start', t);
      var sum = { installed: 0, owned: 0, missing: 0, failed: 0, matched: 0 };
      if (!pend.length) { log('Nothing pending in the queue.', 'warn'); return sum; }
      if (settings.auto_backup && !dry) { log('Backing up saves before downloading…'); await wait(500); makeBackupNow(); log('Saves backed up.', 'ok'); changed(['backups', 'state']); }
      setProgress(t, 0, pend.length);
      for (var i = 0; i < pend.length; i++) {
        var e = pend[i], ex = e._mock || {};
        var base = { kind: 'download', key: e.id, title: e.title, system: e.system };
        emit('item', Object.assign({}, base, { state: 'matching', detail: 'Searching Vimm\u2019s Lair…' }));
        log('Matching ' + e.title + ' (' + e.system + ')…');
        await wait(between(350, 700));
        if (ex.outcome === 'missing') {
          sum.missing++; emit('item', Object.assign({}, base, { state: 'missing', detail: 'No matching file on Vimm\u2019s Lair' }));
          log('✕ ' + e.title + ': no match found', 'warn'); setProgress(t, i + 1, pend.length); continue;
        }
        sum.matched++;
        var label = e.title + ' (' + e.regions.join(', ') + ').' + (e.system === 'GBA' ? 'zip' : '7z');
        if (dry) {
          emit('item', Object.assign({}, base, { state: 'skipped', detail: 'Dry run — would download ' + label }));
          log('Would download ' + label, 'info'); setProgress(t, i + 1, pend.length); await wait(150); continue;
        }
        var total = Math.round(between(9, 46) * MB), done = 0, baseSpeed = between(5.5, 11) * MB;
        emit('item', Object.assign({}, base, { state: 'downloading', detail: label }));
        log('Downloading ' + label + ' (' + (total / MB).toFixed(1) + ' MB) with ' + settings.connections + ' connection' + (settings.connections > 1 ? 's' : ''));
        var failAt = ex.outcome === 'failed' ? total * 0.42 : Infinity;
        while (done < total) {
          await wait(200);
          var speed = baseSpeed * (0.75 + Math.random() * 0.5) * (0.7 + settings.connections * 0.08);
          done = Math.min(total, done + speed * 0.2);
          if (done > failAt) break;
          emit('progress', { label: label, done: Math.round(done), total: total, speed: Math.round(speed), eta: Math.max(0, Math.round((total - done) / speed)), connections: settings.connections });
        }
        if (done > failAt) {
          sum.failed++; emit('item', Object.assign({}, base, { state: 'failed', detail: 'Connection reset by peer (3 retries)' }));
          log('✕ ' + label + ': connection reset by peer after 3 retries', 'error'); setProgress(t, i + 1, pend.length); continue;
        }
        emit('item', Object.assign({}, base, { state: 'installing', detail: 'Extracting to ' + settings.base_dir + '\\' + (e.system === 'GBA' ? 'gba' : 'nds') }));
        await wait(between(500, 900));
        if (e.system === 'DS') {
          var code = ['Y', 'B', 'C', 'A'][codeSeq % 4] + String.fromCharCode(65 + (hash(e.title) % 26)) + String.fromCharCode(65 + (hash(e.title + '2') % 26)) + 'E'; codeSeq++;
          var g = makeGame(e.title, code, e.regions, [], Math.round(total / MB * 2.2), {});
          g.boxart_url = settings.boxart_after_download ? coverUrl(e.title, code) : null;
          library = library.filter(function (x) { return x.id !== g.id; });
          library.push(g);
        }
        e.status = 'sorted'; sum.installed++;
        emit('item', Object.assign({}, base, { state: 'done', detail: 'Installed' }));
        log('✓ Installed ' + e.title, 'ok');
        setProgress(t, i + 1, pend.length);
        changed(['library', 'queue', 'state']);
      }
      if (settings.boxart_after_download && sum.installed) { log('Fetching box art for new games…'); await wait(600); log('Box art up to date.', 'ok'); }
      queue.updated = stamp();
      changed(['library', 'queue', 'state']);
      return sum;
    },

    list: async function (p, t) {
      var systems = (p.systems && p.systems.length) ? p.systems : ['DS'];
      var source = p.source || 'both', region = p.region || 'ALL';
      var pool = [
        ['Pokemon Conquest', ['USA'], 'Pokémon Conquest'], ['Kirby - Squeak Squad', ['USA'], 'Kirby: Squeak Squad'],
        ['Mario Kart DS', ['USA', 'Australia'], 'Mario Kart DS'], ['Shin Megami Tensei - Devil Survivor', ['USA'], 'Shin Megami Tensei: Devil Survivor'],
        ['Golden Sun - Dark Dawn', ['USA'], 'Golden Sun: Dark Dawn'], ['Sonic Colors', ['USA'], 'Sonic Colors'],
        ['Jump Ultimate Stars', ['Japan'], 'Jump Ultimate Stars'], ['New Super Mario Bros.', ['USA'], 'New Super Mario Bros.'],
        ["Lock's Quest", ['USA'], "Lock's Quest"], ['Dementium - The Ward', ['USA'], 'Dementium: The Ward'],
        ['Rhythm Heaven', ['USA'], 'Rhythm Heaven'], ['Yu-Gi-Oh! 5D\'s World Championship 2011', ['USA'], "Yu-Gi-Oh! 5D's World Championship 2011"],
        ['Infinite Space', ['USA'], 'Infinite Space'], ['Taiko no Tatsujin DS - Dororon! Yokai Daikessen!!', ['Japan'], 'Taiko no Tatsujin DS'],
        ['Chrono Trigger', ['USA'], 'Chrono Trigger'], ['Glory of Heracles', ['USA'], 'Glory of Heracles'],
        ['Inazuma Eleven', ['Europe'], 'Inazuma Eleven'], ['Picross 3D', ['USA'], 'Picross 3D'],
        ['Star Fox Command', ['USA'], 'Star Fox Command'], ['Pokemon - Diamond Version', ['USA'], 'Pokémon Diamond and Pearl'],
        ['Custom Robo Arena', ['USA'], 'Custom Robo Arena'], ['Big Brain Academy', ['USA'], 'Big Brain Academy'],
        ['Cooking Mama', ['USA'], 'Cooking Mama'], ['Pokemon - Pearl Version', ['USA'], 'Pokémon Diamond and Pearl']
      ];
      var gbaPool = [['Metroid - Zero Mission', ['USA'], 'Metroid: Zero Mission'], ['Advance Wars', ['USA'], 'Advance Wars'], ['Golden Sun', ['USA'], 'Golden Sun'], ['Fire Emblem', ['USA'], 'Fire Emblem'], ['Mother 3', ['Japan'], 'Mother 3']];
      var jobs = [];
      systems.forEach(function (sys) {
        var src = sys === 'DS' ? pool : sys === 'GBA' ? gbaPool : pool.slice(0, 5).map(function (r) { return [r[0] + ' (' + sys + ' edition)', r[1], r[2]]; });
        var n = p.max === 'all' ? src.length : Math.min(src.length, Math.max(1, parseInt(p.max, 10) || 30));
        src.slice(0, n).forEach(function (r, i) { jobs.push({ sys: sys, r: r, i: i }); });
      });
      t.label = 'Building list · ' + systems.join(', ');
      emit('task_start', t);
      var sum = { queued: 0, duplicate: 0, have: 0, region: 0, unmatched: 0, errors: 0 };
      var srcs = source === 'both' ? ['vimm', 'wikipedia'] : [source];
      srcs.forEach(function (s) { log(s === 'vimm' ? 'Fetching Vimm\u2019s Lair monthly top downloads for ' + systems.join(', ') + '…' : 'Fetching Wikipedia best-selling lists for ' + systems.join(', ') + '…'); });
      await wait(900);
      log('Got ' + jobs.length + ' candidates. Matching against your card and queue…', 'ok');
      setProgress(t, 0, jobs.length);
      for (var k = 0; k < jobs.length; k++) {
        var j = jobs[k], title = j.r[0], regions = j.r[1];
        var s2 = srcs[k % srcs.length], rank = j.i + 1;
        var id = (s2 === 'vimm' ? 'vimm:' : 'wiki:') + j.sys + ':' + slug(title);
        var srcName = s2 === 'vimm' ? 'Vimm #' + rank : 'Wikipedia #' + rank;
        var state, detail;
        var owned = library.some(function (g) { return g.title === title; });
        var inQueue = queue.entries.some(function (e) { return slug(e.title) === slug(title) && e.system === j.sys; });
        if (/Yu-Gi-Oh|Custom Robo/.test(title)) { state = 'unmatched'; detail = srcName + ' · no matching file on Vimm\u2019s Lair'; sum.unmatched++; }
        else if (owned) { state = 'owned'; detail = srcName + ' · already on your card'; sum.have++; }
        else if (inQueue) { state = 'duplicate'; detail = srcName + ' · already in the queue'; sum.duplicate++; }
        else if (regions.indexOf('USA') < 0 && (region === 'USA' || regions.indexOf('Japan') >= 0)) { state = 'region'; detail = srcName + ' · only released in ' + regions.join(', '); sum.region++; }
        else {
          state = 'queued'; detail = srcName + ' · matched ' + title + ' (' + regions.join(', ') + ')'; sum.queued++;
          queue.entries.push(qEntry(title, j.sys, 'pending', s2, rank, regions, s2 === 'wikipedia' ? j.r[2] : null));
        }
        if (state === 'unmatched') queue.entries.push(qEntry(title, j.sys, 'no-match', s2, rank, regions, null));
        emit('item', { kind: 'list', key: id, title: title, system: j.sys, state: state, detail: detail });
        setProgress(t, k + 1, jobs.length);
        await wait(between(160, 380));
      }
      queue.updated = stamp();
      log('Queue updated: ' + sum.queued + ' new, ' + sum.duplicate + ' already queued, ' + sum.have + ' already owned.', 'ok');
      changed(['queue', 'state']);
      return sum;
    },

    boxart: async function (p, t) {
      var missing = library.filter(function (g) { return !g.boxart_url; });
      var sum = { added: 0, had: library.length - missing.length, missing: 0, skipped: 0 };
      log('Checking box art for ' + library.length + ' games…');
      setProgress(t, 0, missing.length);
      for (var i = 0; i < missing.length; i++) {
        var g = missing[i];
        await wait(between(400, 800));
        if (g.homebrew) { sum.skipped++; emit('item', { kind: 'boxart', key: g.file, title: g.title, system: 'DS', state: 'skipped', detail: 'Homebrew — no game code' }); }
        else { g.boxart_url = coverUrl(g.title, g.code); sum.added++; emit('item', { kind: 'boxart', key: g.file, title: g.title, system: 'DS', state: 'added', detail: g.code + '.png from GameTDB' }); log('✓ Cover for ' + g.title, 'ok'); }
        setProgress(t, i + 1, missing.length);
      }
      changed(['library', 'state']);
      return sum;
    },

    backup: async function (p, t) {
      log('Collecting save files from ' + sd.root + 'roms\\…');
      await wait(700);
      if (!p.force && backups[0] && backups[0].files.every(function (f) { return !f.on_card || f.same_as_card; }) && backups[0].files.filter(function (f) { return f.on_card; }).length === library.filter(function (g) { return g.save.exists; }).length) {
        log('Saves unchanged since ' + backups[0].created + ' — skipped.', 'warn');
        return { file: backups[0].name, skipped_unchanged: true, files: backups[0].files.length };
      }
      setProgress(t, 0, 3); await wait(500); setProgress(t, 2, 3); await wait(400);
      var b = makeBackupNow(); setProgress(t, 3, 3);
      log('✓ Wrote ' + b.name + ' (' + b.files.length + ' files)', 'ok');
      changed(['backups', 'state']);
      return { file: b.name, skipped_unchanged: false, files: b.files.length };
    },

    restore: async function (p, t) {
      var b = backups.find(function (x) { return x.name === p.backup; });
      if (!b) throw new Error('Backup not found: ' + p.backup);
      log('Making a safety backup of current saves first…');
      await wait(700);
      var safety = makeBackupNow();
      log('Safety backup ' + safety.name, 'ok');
      var files = p.files || [];
      setProgress(t, 0, files.length);
      for (var i = 0; i < files.length; i++) {
        await wait(350);
        log('Restored ' + files[i].split('/').pop(), 'ok');
        setProgress(t, i + 1, files.length);
      }
      changed(['backups', 'state', 'library']);
      return { restored: files.length, safety_backup: safety.name };
    },

    sort: async function (p, t) {
      var items = [['Rhythm Heaven (USA).7z', 'sorted', '→ roms\\nds'], ['Golden Sun (USA, Europe).zip', 'sorted', '→ roms\\gba'], ['setup_driver.exe', 'skipped', 'Not a ROM archive']];
      log('Scanning ' + (p.downloads || settings.downloads) + '…');
      await wait(600);
      var sum = { sorted: 0, skipped: 0, failed: 0 };
      setProgress(t, 0, items.length);
      for (var i = 0; i < items.length; i++) {
        await wait(600);
        var st = items[i][1];
        if (p.dry_run && st === 'sorted') emit('item', { kind: 'sort', key: items[i][0], title: items[i][0], system: 'DS', state: 'sorted', detail: 'Dry run — would move ' + items[i][2] });
        else emit('item', { kind: 'sort', key: items[i][0], title: items[i][0], system: 'DS', state: st, detail: items[i][2] });
        sum[st]++;
        setProgress(t, i + 1, items.length);
      }
      if (!p.dry_run) changed(['library', 'state']);
      return sum;
    },

    cheats_install: async function (p, t) {
      if (!p.path) throw new Error('No file chosen.');
      log('Validating ' + p.path + '…'); await wait(900);
      log('Found usrcheat.dat (R4 format), 4402 games.', 'ok'); await wait(600);
      sd.cheats = { installed: true, name: "DeadSkullzJr's NDS(i) Cheat Database", date: '2026-11-30', games: 4402 };
      library.forEach(function (g) { if (!g.homebrew) g.cheats = g.code !== 'BRHE'; });
      log('Installed to _nds\\TWiLightMenu\\extras\\usrcheat.dat', 'ok');
      changed(['state', 'library']);
      return { name: sd.cheats.name, date: sd.cheats.date, games: 4402, covered: library.filter(function (g) { return g.cheats; }).length };
    },

    check_updates: async function () {
      log('Asking GitHub for the latest TWiLight Menu++ release…'); await wait(800);
      sd.twilight.latest = 'v27.25.1'; sd.twilight.update = false;
      log('TWiLight Menu++ v27.25.1 — up to date', 'ok');
      log('Asking GitHub for the latest nds-bootstrap release…'); await wait(700);
      sd.bootstrap.latest = 'v2.18.0'; sd.bootstrap.update = true;
      log('nds-bootstrap v2.18.0 is available (installed v2.17.0)', 'warn');
      changed(['state']);
      return { twilight: 'v27.25.1', bootstrap: 'v2.18.0' };
    },

    tidy_scan: async function (p, t) {
      log('Scanning ' + sd.root + ' for clutter…');
      setProgress(t, 0, 4);
      for (var i = 1; i <= 4; i++) { await wait(450); setProgress(t, i, 4); }
      lastFindings = clone(findingsPool);
      log('Found ' + lastFindings.length + ' items.', lastFindings.length ? 'warn' : 'ok');
      return { findings: lastFindings };
    },

    tidy_apply: async function (p, t) {
      var ids = p.ids || [];
      setProgress(t, 0, ids.length);
      for (var i = 0; i < ids.length; i++) {
        await wait(300);
        var f = findingsPool.find(function (x) { return x.id === ids[i]; });
        if (f) log('Moved ' + f.path, 'ok');
        setProgress(t, i + 1, ids.length);
      }
      findingsPool = findingsPool.filter(function (x) { return ids.indexOf(x.id) < 0; });
      changed(['state']);
      return { moved: ids.length, folder: 'D:\\Projects\\rom-tools\\sd-cleanup-backup\\' + stamp().slice(0, 10) };
    },

    delete_games: async function (p, t) {
      var ids = p.ids || [];
      setProgress(t, 0, ids.length);
      var moved = 0;
      for (var i = 0; i < ids.length; i++) {
        await wait(400);
        var g = library.find(function (x) { return x.id === ids[i]; });
        if (g) { library = library.filter(function (x) { return x !== g; }); moved++; log('Moved ' + g.file + (p.keep_saves && g.save.exists ? ' (save kept on card)' : ''), 'ok'); }
        setProgress(t, i + 1, ids.length);
      }
      changed(['library', 'state']);
      return { moved: moved, folder: 'D:\\Projects\\rom-tools\\removed\\' + stamp().slice(0, 10) };
    },

    /* ------------------------------------------------ Wireless (scpDS) */
    wifi_discover: async function (p, t) {
      log('Looking for scpDS on 192.168.1.0/24…');
      setProgress(t, 0, 254);
      for (var i = 1; i <= 10; i++) { await wait(200); setProgress(t, Math.round(i * 25.4), 254); }
      wifiState.checked = stamp();
      if (NOWIFI) { wifiState.online = false; changed(['state']); log('No scpDS server answered. Is scpDS open on the DSi?', 'warn'); return { found: [] }; }
      settings.wifi_host = '192.168.1.23'; settings.wifi_port = 21;
      wifiState.online = true;
      log('Found scpDS at 192.168.1.23:21 — saved.', 'ok');
      changed(['state']);
      return { found: [{ host: '192.168.1.23', port: 21 }] };
    },
    wifi_check: async function () {
      await reach();
      var ms = 28 + Math.round(Math.random() * 40);
      log('Logged in to scpDS at ' + settings.wifi_host + ':' + settings.wifi_port + ' (' + ms + ' ms)', 'ok');
      return { online: true, latency_ms: ms };
    },
    wifi_scan: async function (p, t) {
      await reach();
      var folders = ['/roms/nds', '/roms/nds/Homebrew', '/roms/nds/saves', '/_nds/TWiLightMenu/boxart'];
      setProgress(t, 0, folders.length);
      for (var i = 0; i < folders.length; i++) { log('Listing ' + settings.wifi_root + folders[i] + '…'); await wait(450); setProgress(t, i + 1, folders.length); }
      wifiState.last_scan = stamp();
      var s = { games: wifiLib.length, saves: wifiLib.filter(function (g) { return g.save; }).length, missing_boxart: wifiLib.filter(function (g) { return !g.boxart && !g.homebrew; }).length };
      log('Found ' + s.games + ' games, ' + s.saves + ' saves on the DSi.', 'ok');
      changed(['state', 'wifi']);
      return s;
    },
    wifi_send: async function (p, t) {
      var pend = queue.entries.filter(function (e) { return e.status === 'pending' && (!p.systems || p.systems.indexOf(e.system) >= 0); });
      if (p.max && +p.max > 0) pend = pend.slice(0, +p.max);
      var n = wifiStaged.length + pend.length;
      t.label = 'Sending ' + n + ' game' + (n === 1 ? '' : 's') + ' to the DSi';
      emit('task_start', t);
      await reach();
      var sum = { sent: 0, bytes: 0, owned: 0, missing: 0, failed: 0, staged_left: 0 };
      if (!n) { log('Nothing to send — the queue is empty.', 'warn'); return sum; }
      setProgress(t, 0, n);
      var k = 0;
      var staged = wifiStaged.slice();
      for (var i = 0; i < staged.length; i++) {
        var f = staged[i];
        emit('item', { kind: 'wifi', key: f.file, title: f.title, system: 'DS', state: 'sending', detail: 'Retrying staged file' });
        await upload(f.file, f.size, 'up');
        wifiStaged = wifiStaged.filter(function (x) { return x !== f; });
        addWifiGame(f.title, f.file, f.size);
        sum.sent++; sum.bytes += f.size;
        emit('item', { kind: 'wifi', key: f.file, title: f.title, system: 'DS', state: 'sent', detail: fmtMB(f.size) + ' → ' + settings.wifi_root + '/roms/nds' });
        log('✓ Sent ' + f.file, 'ok');
        setProgress(t, ++k, n); changed(['state']);
      }
      for (var j = 0; j < pend.length; j++) {
        var e = pend[j], ex = e._mock || {};
        var base = { kind: 'download', key: e.id, title: e.title, system: e.system };
        emit('item', Object.assign({}, base, { state: 'matching', detail: 'Searching Vimm\u2019s Lair…' }));
        await wait(400);
        if (ex.outcome === 'missing') { sum.missing++; emit('item', Object.assign({}, base, { state: 'missing', detail: 'No matching file' })); log('✕ ' + e.title + ': no match found', 'warn'); setProgress(t, ++k, n); continue; }
        var arch = e.title + ' (' + e.regions.join(', ') + ').7z', asz = Math.round(between(9, 30) * MB);
        emit('item', Object.assign({}, base, { state: 'downloading', detail: arch }));
        var d = 0, sp = between(6, 10) * MB;
        while (d < asz) { await wait(200); d = Math.min(asz, d + sp * 0.2); emit('progress', { label: arch, done: Math.round(d), total: asz, speed: Math.round(sp), eta: Math.round((asz - d) / sp), connections: settings.connections }); }
        emit('item', Object.assign({}, base, { state: 'done', detail: 'Downloaded on the PC' }));
        var file = e.title + ' (' + e.regions.join(', ') + ').nds', size = Math.round(asz * 2.1);
        emit('item', { kind: 'wifi', key: file, title: e.title, system: e.system, state: 'sending', detail: fmtMB(size) + ' over Wi-Fi' });
        var okSend = await upload(file, size, 'up', ex.outcome === 'failed');
        if (!okSend) {
          sum.failed++; wifiStaged.push({ title: e.title, file: file, size: size });
          emit('item', { kind: 'wifi', key: file, title: e.title, system: e.system, state: 'failed', detail: 'Connection lost — kept for the next send' });
          log('✕ ' + file + ': connection lost; staged for the next run', 'error');
        } else {
          sum.sent++; sum.bytes += size; addWifiGame(e.title, file, size);
          emit('item', { kind: 'wifi', key: file, title: e.title, system: e.system, state: 'sent', detail: fmtMB(size) + ' → ' + settings.wifi_root + '/roms/nds' });
          log('✓ Sent ' + file, 'ok');
        }
        e.status = 'sorted';
        setProgress(t, ++k, n); changed(['queue', 'state']);
      }
      sum.staged_left = wifiStaged.length;
      wifiBackupFresh = false;
      changed(['queue', 'state', 'wifi']);
      return sum;
    },
    wifi_upload: async function (p, t) {
      var paths = p.paths || [];
      if (!paths.length) throw new Error('No files chosen.');
      await reach();
      var sum = { sent: 0, bytes: 0 };
      setProgress(t, 0, paths.length);
      for (var i = 0; i < paths.length; i++) {
        var file = paths[i].split(/[\\/]/).pop(), size = Math.round(between(2, 40) * MB);
        emit('item', { kind: 'wifi', key: file, title: file, system: 'DS', state: 'sending', detail: '→ ' + (p.dest || '') });
        await upload(file, size, 'up');
        sum.sent++; sum.bytes += size;
        if (/\.nds$/i.test(file) && /roms\/nds/.test(p.dest || '')) addWifiGame(file.replace(/\s*\(.*$/, '').replace(/\.nds$/i, ''), file, size);
        emit('item', { kind: 'wifi', key: file, title: file, system: 'DS', state: 'sent', detail: fmtMB(size) + ' → ' + (p.dest || '') });
        log('✓ Sent ' + file + ' to ' + p.dest, 'ok');
        setProgress(t, i + 1, paths.length);
      }
      changed(['state', 'wifi']);
      return sum;
    },
    wifi_backup: async function (p, t) {
      await reach();
      var saves = wifiLib.filter(function (g) { return g.save; });
      if (!p.force && wifiBackupFresh && backups[0]) {
        log('Saves on the DSi are unchanged since ' + backups[0].created + ' — skipped.', 'warn');
        return { file: backups[0].name, skipped_unchanged: true, files: backups[0].files.length };
      }
      setProgress(t, 0, saves.length);
      for (var i = 0; i < saves.length; i++) {
        var sv = saves[i].file.replace(/\.nds$/, '.sav');
        await upload(sv, 8192 * (1 + (hash(sv) % 64)), 'down');
        emit('item', { kind: 'wifi', key: sv, title: sv, system: 'DS', state: 'sent', detail: 'Copied to the PC' });
        setProgress(t, i + 1, saves.length);
      }
      var b = makeBackupNow(); wifiBackupFresh = true;
      log('✓ Wrote ' + b.name + ' (' + b.files.length + ' files) from the DSi', 'ok');
      changed(['backups', 'state']);
      return { file: b.name, skipped_unchanged: false, files: b.files.length };
    },
    wifi_restore: async function (p, t) {
      var b = backups.find(function (x) { return x.name === p.backup; });
      if (!b) throw new Error('Backup not found: ' + p.backup);
      await reach();
      log('Making a safety backup of the DSi\u2019s saves first…');
      await wait(900);
      var safety = makeBackupNow();
      log('Safety backup ' + safety.name, 'ok');
      var files = p.files || [];
      setProgress(t, 0, files.length);
      for (var i = 0; i < files.length; i++) {
        var fn = files[i].split('/').pop();
        emit('item', { kind: 'wifi', key: fn, title: fn, system: 'DS', state: 'sending', detail: 'Restoring over Wi-Fi' });
        await upload(fn, 8192 * (1 + (hash(fn) % 64)), 'up');
        emit('item', { kind: 'wifi', key: fn, title: fn, system: 'DS', state: 'sent', detail: 'Restored on the DSi' });
        setProgress(t, i + 1, files.length);
      }
      wifiBackupFresh = false;
      changed(['backups', 'state']);
      return { restored: files.length, safety_backup: safety.name };
    },
    wifi_boxart: async function (p, t) {
      await reach();
      var miss = wifiLib.filter(function (g) { return !g.boxart; });
      var sum = { added: 0, had: wifiLib.length - miss.length, missing: 0, skipped: 0 };
      setProgress(t, 0, miss.length);
      for (var i = 0; i < miss.length; i++) {
        var g = miss[i];
        if (g.homebrew) { sum.skipped++; emit('item', { kind: 'wifi', key: g.file, title: g.title, system: 'DS', state: 'skipped', detail: 'Homebrew — no game code' }); }
        else {
          emit('item', { kind: 'wifi', key: g.file, title: g.title, system: 'DS', state: 'sending', detail: 'Reading game code…' });
          await wait(500); await upload(g.title + '.png', 30000 + hash(g.file) % 20000, 'up');
          g.boxart = true; sum.added++;
          emit('item', { kind: 'wifi', key: g.file, title: g.title, system: 'DS', state: 'sent', detail: 'Cover added' });
        }
        setProgress(t, i + 1, miss.length);
      }
      changed(['state', 'wifi']);
      return sum;
    },
    wifi_cheats: async function (p, t) {
      if (!p.path) throw new Error('No file chosen.');
      await reach();
      log('Validating ' + p.path + '…'); await wait(700);
      emit('item', { kind: 'wifi', key: 'usrcheat.dat', title: 'usrcheat.dat', system: 'DS', state: 'sending', detail: '→ _nds/TWiLightMenu/extras' });
      await upload('usrcheat.dat', Math.round(44 * MB), 'up');
      emit('item', { kind: 'wifi', key: 'usrcheat.dat', title: 'usrcheat.dat', system: 'DS', state: 'sent', detail: 'Installed on the DSi' });
      log('✓ Cheat database installed on the DSi', 'ok');
      return { name: "DeadSkullzJr's NDS(i) Cheat Database", date: '2026-11-30', games: 4402 };
    }
  };
  var LABELS = {
    list: 'Building download list', download: 'Downloading', boxart: 'Filling missing box art', backup: 'Backing up saves',
    restore: 'Restoring saves', sort: 'Sorting downloads', cheats_install: 'Installing cheat database',
    check_updates: 'Checking for updates', tidy_scan: 'Scanning for clutter', tidy_apply: 'Moving clutter off the card',
    delete_games: 'Removing games from the card', wifi_discover: 'Looking for your DSi', wifi_check: 'Testing the Wi-Fi connection',
    wifi_scan: 'Scanning the DSi', wifi_send: 'Sending games to the DSi', wifi_upload: 'Sending files to the DSi',
    wifi_backup: 'Backing up saves over Wi-Fi', wifi_restore: 'Restoring saves over Wi-Fi', wifi_boxart: 'Adding box art over Wi-Fi',
    wifi_cheats: 'Sending cheat database to the DSi'
  };

  async function runTask(t, params) {
    var summary = null, error = null;
    try {
      summary = await TASKS[t.name](params || {}, t);
      t.status = 'done';
    } catch (e) {
      if (e === CANCEL) { t.status = 'cancelled'; log('Cancelled by user.', 'warn'); }
      else { t.status = 'error'; error = e && e.message || String(e); log(error, 'error'); }
    }
    current = null; cancelFlag = false;
    emit('task_end', { task: t, summary: summary, error: error });
  }

  /* --------------------------------------------------------------- router */
  function ok(data, status) { return { status: status || 200, data: data }; }
  function err(status, msg, extra) { return { status: status, data: Object.assign({ error: msg }, extra || {}) }; }

  function route(method, path, q, body) {
    var m;
    if (path === '/api/state' && method === 'GET') return ok(buildState());
    if (path === '/api/library' && method === 'GET') return ok({ games: sd.present ? library : [] });
    if (path === '/api/queue' && method === 'GET') return ok(queue);
    if (path === '/api/queue/remove' && method === 'POST') {
      var ids = (body && body.ids) || []; var before = queue.entries.length;
      queue.entries = queue.entries.filter(function (e) { return ids.indexOf(e.id) < 0; });
      var removed = before - queue.entries.length;
      if (removed) changed(['queue', 'state']);
      return ok({ removed: removed });
    }
    if (path === '/api/backups' && method === 'GET') {
      return ok({ folder: 'D:\\Projects\\rom-tools\\save_backups', backups: backups.map(function (b) { return { name: b.name, created: b.created, size: b.size, files: b.files.length }; }) });
    }
    if ((m = /^\/api\/backups\/(.+)$/.exec(path)) && method === 'GET') {
      var name = decodeURIComponent(m[1]);
      var b = backups.find(function (x) { return x.name === name; });
      if (!b) return err(404, 'No such backup: ' + name);
      return ok({ name: b.name, created: b.created, files: b.files });
    }
    if (path === '/api/settings') {
      if (method === 'POST') {
        Object.keys(body || {}).forEach(function (k) { if (k in settings) settings[k] = body[k]; });
        if (body && 'wifi_host' in body) { wifiState.online = null; wifiState.checked = null; }
        if (body && 'wifi_port' in body) settings.wifi_port = parseInt(body.wifi_port, 10) || 21;
        if (body && 'connections' in body) settings.connections = Math.max(1, Math.min(8, parseInt(body.connections, 10) || 4));
      }
      return ok({ settings: settings });
    }
    if (path === '/api/wifi/library' && method === 'GET') return ok({ scanned: wifiState.last_scan, host: settings.wifi_host || null, games: wifiLib });
    if (path === '/api/pick' && method === 'POST') {
      if (body && body.kind === 'file' && body.multiple) return ok({ paths: ['C:\\Users\\Player\\Downloads\\Picross 3D (USA).nds', 'C:\\Users\\Player\\Downloads\\nesDS.nds'] });
      if (body && body.kind === 'file') return ok({ path: 'C:\\Users\\Player\\Downloads\\Cheat Databases.zip' });
      return ok({ path: /download/i.test((body && body.title) || '') ? 'C:\\Users\\Player\\Downloads' : 'F:\\roms' });
    }
    if (path === '/api/open' && method === 'POST') {
      if (!body || !body.path) return err(400, 'No path given');
      log('Opened ' + body.path + ' in Explorer (mock)');
      return ok({ ok: true });
    }
    if (path === '/api/tasks/current' && method === 'GET') return ok({ task: current ? clone(current) : null });
    if (path === '/api/tasks/cancel' && method === 'POST') { if (current) cancelFlag = true; return ok({ ok: true }); }
    if ((m = /^\/api\/tasks\/([a-z_]+)$/.exec(path)) && method === 'POST') {
      var tname = m[1];
      if (!TASKS[tname]) return err(404, 'Unknown task: ' + tname);
      if (current) return err(409, 'Another task is already running: ' + current.label, { task: clone(current) });
      if (!sd.present && tname !== 'check_updates' && tname !== 'sort' && !/^wifi_/.test(tname)) return err(400, 'The SD card is not connected.');
      if (/restore$/.test(tname) && !(body && body.backup)) return err(400, 'No backup chosen');
      var t = { id: 't' + (++tid), name: tname, label: LABELS[tname], started: hms(), status: 'running', progress: null };
      current = t; cancelFlag = false;
      if (tname !== 'download' && tname !== 'list' && tname !== 'wifi_send') emit('task_start', t);
      setTimeout(function () { runTask(t, body); }, 30);
      return ok({ task: clone(t) }, 202);
    }
    if (/^\/api\/(boxart|icon)/.test(path)) return err(404, 'Mock images are data URLs');
    return err(404, 'Not found: ' + method + ' ' + path);
  }

  async function request(method, path, body) {
    await sleep(40 + Math.random() * 120);
    var u = new URL(path, 'http://mock.local');
    var r;
    try { r = route(method.toUpperCase(), u.pathname, u.searchParams, body ? clone(body) : null); }
    catch (e) { r = err(500, String(e && e.message || e)); }
    return { status: r.status, data: clone(r.data) };
  }

  function connect(fn) {
    listeners.push(fn);
    setTimeout(function () { fn('hello', { task: current ? clone(current) : null }); }, 50);
    setTimeout(function () { log('ROM Tools mock backend ready — sample data, nothing touches your card.', 'info'); }, 120);
    return { close: function () { listeners = listeners.filter(function (x) { return x !== fn; }); } };
  }

  window.RomMock = { enabled: true, request: request, connect: connect };
})();
