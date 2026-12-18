/* ROM Tools — inline SVG icon set.
 * SF-Symbols-inspired line icons on a 24×24 grid, 1.75px stroke, round caps/joins.
 * Usage: Icons.svg('home') → '<svg …>…</svg>' string. */
(function () {
  'use strict';

  // Gear outline generated from geometry (8 teeth) so it stays crisp and symmetric.
  function gearPath() {
    var teeth = 8, ro = 9.4, ri = 7.1, cx = 12, cy = 12, tw = (Math.PI * 2) / teeth;
    var pt = function (r, a) { return (cx + r * Math.cos(a)).toFixed(2) + ' ' + (cy + r * Math.sin(a)).toFixed(2); };
    var d = '';
    for (var i = 0; i < teeth; i++) {
      var a = i * tw - Math.PI / 2;
      d += (i === 0 ? 'M' : 'L') + pt(ri, a - 0.3 * tw);
      d += 'L' + pt(ro, a - 0.16 * tw);
      d += 'A' + ro + ' ' + ro + ' 0 0 1 ' + pt(ro, a + 0.16 * tw);
      d += 'L' + pt(ri, a + 0.3 * tw);
      d += 'A' + ri + ' ' + ri + ' 0 0 1 ' + pt(ri, a + 0.7 * tw);
    }
    return '<path d="' + d + 'Z"/><circle cx="12" cy="12" r="3"/>';
  }

  var P = {
    'home': '<path d="M3.5 11 12 3.8l8.5 7.2"/><path d="M5.8 9.4v9.6a1.5 1.5 0 0 0 1.5 1.5h2.9v-5.2a1 1 0 0 1 1-1h1.6a1 1 0 0 1 1 1v5.2h2.9a1.5 1.5 0 0 0 1.5-1.5V9.4"/>',
    'sparkles': '<path d="M10 3.8l1.45 4.1a2.2 2.2 0 0 0 1.35 1.35L16.9 10.7l-4.1 1.45a2.2 2.2 0 0 0-1.35 1.35L10 17.6l-1.45-4.1a2.2 2.2 0 0 0-1.35-1.35L3.1 10.7l4.1-1.45A2.2 2.2 0 0 0 8.55 7.9z"/><path d="M18.2 14.6l.62 1.68 1.68.62-1.68.62-.62 1.68-.62-1.68-1.68-.62 1.68-.62z"/><path d="M17.6 3.2v3.2M16 4.8h3.2"/>',
    'arrow-down-circle': '<circle cx="12" cy="12" r="8.75"/><path d="M12 7.4v9.2M8.1 12.8 12 16.7l3.9-3.9"/>',
    'square-grid': '<rect x="3.75" y="3.75" width="7" height="7" rx="2"/><rect x="13.25" y="3.75" width="7" height="7" rx="2"/><rect x="3.75" y="13.25" width="7" height="7" rx="2"/><rect x="13.25" y="13.25" width="7" height="7" rx="2"/>',
    'clock-arrow': '<path d="M4.2 13.2A8 8 0 1 0 6.4 6.3"/><path d="M3.6 4v4.4H8"/><path d="M12 7.8V12l2.9 1.9"/>',
    'sd-card': '<path d="M8.2 2.8h7.6l4 4v12.7a1.7 1.7 0 0 1-1.7 1.7H8.2a1.7 1.7 0 0 1-1.7-1.7V4.5a1.7 1.7 0 0 1 1.7-1.7z"/><path d="M9.6 6.2v2.6M12.2 6.2v2.6M14.8 6.2v2.6"/>',
    'gear': gearPath(),
    'magnifier': '<circle cx="10.6" cy="10.6" r="6.4"/><path d="M15.4 15.4l4.8 4.8"/>',
    'play': '<path fill="currentColor" d="M7.5 5.3v13.4a1 1 0 0 0 1.53.85l10.6-6.7a1 1 0 0 0 0-1.7L9.03 4.45A1 1 0 0 0 7.5 5.3z"/>',
    'stop': '<rect x="6" y="6" width="12" height="12" rx="2.6" fill="currentColor"/>',
    'pencil': '<path d="M15.2 5.2l3.6 3.6"/><path d="M4.4 19.6l1-4.2L16.3 4.5a1.6 1.6 0 0 1 2.3 0l.9.9a1.6 1.6 0 0 1 0 2.3L8.6 18.6z"/>',
    'doc': '<path d="M7 3.6h6.6l4.6 4.6v11a1.4 1.4 0 0 1-1.4 1.4H7a1.4 1.4 0 0 1-1.4-1.4V5A1.4 1.4 0 0 1 7 3.6z"/><path d="M13.4 3.8v4.6h4.6"/><path d="M9 13h6M9 16.4h4"/>',
    'trash': '<path d="M4.2 6.6h15.6"/><path d="M9.3 6.6V4.9a1.1 1.1 0 0 1 1.1-1.1h3.2a1.1 1.1 0 0 1 1.1 1.1v1.7"/><path d="M6.2 6.6l.85 12.4a1.6 1.6 0 0 0 1.6 1.5h6.7a1.6 1.6 0 0 0 1.6-1.5l.85-12.4"/><path d="M10.2 10.4v6.2M13.8 10.4v6.2"/>',
    'folder': '<path d="M3.4 7.2a2 2 0 0 1 2-2h3.7a1.6 1.6 0 0 1 1.2.55L11.7 7.4h6.9a2 2 0 0 1 2 2v8.4a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2z"/><path d="M3.4 10.2h17.2"/>',
    'refresh': '<path d="M19.6 12.4A7.6 7.6 0 1 1 17.3 6.6"/><path d="M19.6 4.2v4.6H15"/>',
    'check': '<path d="M5.2 12.6l4.4 4.4 9.2-9.6"/>',
    'check-circle': '<circle cx="12" cy="12" r="8.75"/><path d="M8.2 12.3l2.6 2.6 5-5.2"/>',
    'x-circle': '<circle cx="12" cy="12" r="8.75"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"/>',
    'warning': '<path d="M10.4 4.4a1.85 1.85 0 0 1 3.2 0l7.3 12.7a1.85 1.85 0 0 1-1.6 2.8H4.7a1.85 1.85 0 0 1-1.6-2.8z"/><path d="M12 9.6v4.2"/><path d="M12 16.9v.05"/>',
    'info': '<circle cx="12" cy="12" r="8.75"/><path d="M12 11v5.4"/><path d="M12 7.9v.05"/>',
    'chevron': '<path d="M9.4 5.6 15.8 12l-6.4 6.4"/>',
    'chevron-down': '<path d="M5.6 9.4 12 15.8l6.4-6.4"/>',
    'chevron-left': '<path d="M14.6 5.6 8.2 12l6.4 6.4"/>',
    'photo': '<rect x="3.4" y="4.8" width="17.2" height="14.4" rx="3"/><circle cx="8.6" cy="9.6" r="1.6"/><path d="M20.6 15.4l-4.3-4.2a1.2 1.2 0 0 0-1.7 0L7.4 19.2"/>',
    'wand': '<path d="M4.4 19.6 14.6 9.4"/><path d="M13.2 8l2.8 2.8"/><path d="M18.4 3.4v2.8M17 4.8h2.8"/><path d="M19.6 10.6v2M18.6 11.6h2"/><path d="M10.4 3.6v2M9.4 4.6h2"/>',
    'shield': '<path d="M12 3.2 5 5.9v5.4c0 4.4 2.9 8 7 9.5 4.1-1.5 7-5.1 7-9.5V5.9z"/><path d="M9.1 12.1l2.1 2.1 3.8-4"/>',
    'cloud': '<path d="M7.2 18.6a4.3 4.3 0 0 1-.55-8.57 5.8 5.8 0 0 1 11.2 1.2 3.7 3.7 0 0 1-.55 7.37z"/>',
    'x': '<path d="M6.4 6.4l11.2 11.2M17.6 6.4 6.4 17.6"/>',
    'book': '<path d="M4.4 5.4c2.7-1.1 5.3-.9 7.6.9v13.1c-2.3-1.8-4.9-2-7.6-.9z"/><path d="M19.6 5.4c-2.7-1.1-5.3-.9-7.6.9v13.1c2.3-1.8 4.9-2 7.6-.9z"/>',
    'plus': '<path d="M12 5.2v13.6M5.2 12h13.6"/>',
    'minus': '<path d="M5.2 12h13.6"/>',
    'filter': '<path d="M4.4 6.8h15.2"/><path d="M7.2 12h9.6"/><path d="M10 17.2h4"/>',
    'external-link': '<path d="M13.6 4.4h6v6"/><path d="M19.6 4.4 11 13"/><path d="M17.6 13.8v4.4a1.6 1.6 0 0 1-1.6 1.6H5.8a1.6 1.6 0 0 1-1.6-1.6V8a1.6 1.6 0 0 1 1.6-1.6h4.4"/>',
    'list': '<path d="M9 6.6h11M9 12h11M9 17.4h11"/><path d="M4.6 6.6h.05M4.6 12h.05M4.6 17.4h.05"/>',
    'save': '<path d="M5.6 3.8h10.2l3.6 3.6v11.2a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 18.6V5.4a1.6 1.6 0 0 1 1.6-1.6z"/><path d="M8 3.8v4.4h6.6V3.8"/><path d="M7.6 20.2v-5.4a1 1 0 0 1 1-1h6.8a1 1 0 0 1 1 1v5.4"/>',
    'bolt': '<path d="M13.2 3.2 5.6 13.4h5.6l-.8 7.4 7.6-10.2h-5.6z"/>',
    'copy': '<rect x="8.4" y="8.4" width="11.6" height="11.6" rx="2.4"/><path d="M15.6 8.4V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.6a2 2 0 0 0 2 2h2.4"/>',
    'terminal': '<rect x="3.4" y="4.6" width="17.2" height="14.8" rx="3"/><path d="M7.4 9.4l2.8 2.6-2.8 2.6"/><path d="M12.6 15h4"/>',
    'gamepad': '<path d="M7.4 7.6h9.2a4.4 4.4 0 0 1 4.3 3.5l.8 4.1a2.5 2.5 0 0 1-4.3 2.2l-1.9-2H8.5l-1.9 2a2.5 2.5 0 0 1-4.3-2.2l.8-4.1a4.4 4.4 0 0 1 4.3-3.5z"/><path d="M8 10.4v3M6.5 11.9h3"/><path d="M15.6 11h.05M17.4 12.8h.05"/>',
    'checklist': '<path d="M4.4 6.6l1.4 1.4 2.4-2.6"/><path d="M4.4 12.6l1.4 1.4 2.4-2.6"/><path d="M4.4 18.4h3.6"/><path d="M11.2 6.8h8.4M11.2 12.6h8.4M11.2 18.4h8.4"/>',
    'archive': '<rect x="3.6" y="4.4" width="16.8" height="4.4" rx="1.4"/><path d="M5.2 8.8v9.2a1.6 1.6 0 0 0 1.6 1.6h10.4a1.6 1.6 0 0 0 1.6-1.6V8.8"/><path d="M10 12.4h4"/>',
    'arrow-right-doc': '<path d="M13.8 3.6H7.4a1.8 1.8 0 0 0-1.8 1.8v13.2a1.8 1.8 0 0 0 1.8 1.8h9.2a1.8 1.8 0 0 0 1.8-1.8V8.2z"/><path d="M13.8 3.6v4.6h4.6"/><path d="M9 14h6M12.6 11.6 15 14l-2.4 2.4"/>',
    'cpu': '<rect x="6" y="6" width="12" height="12" rx="2.2"/><rect x="9.4" y="9.4" width="5.2" height="5.2" rx="1"/><path d="M9.4 3.4V6M14.6 3.4V6M9.4 18v2.6M14.6 18v2.6M3.4 9.4H6M3.4 14.6H6M18 9.4h2.6M18 14.6h2.6"/>',
    'sun': '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v1.8M12 19.4v1.8M2.8 12h1.8M19.4 12h1.8M5.5 5.5l1.3 1.3M17.2 17.2l1.3 1.3M5.5 18.5l1.3-1.3M17.2 6.8l1.3-1.3"/>',
    'wifi': '<path d="M2.9 9.3a13 13 0 0 1 18.2 0"/><path d="M5.9 12.6a8.6 8.6 0 0 1 12.2 0"/><path d="M8.9 15.9a4.4 4.4 0 0 1 6.2 0"/><circle cx="12" cy="19.2" r="1.15" fill="currentColor" stroke="none"/>',
    'arrow-up': '<path d="M12 19.2V5.4M6.6 10.8 12 5.4l5.4 5.4"/>',
    'arrow-down': '<path d="M12 4.8v13.8M6.6 13.2 12 18.6l5.4-5.4"/>',
    'arrow-up-circle': '<circle cx="12" cy="12" r="8.75"/><path d="M12 16.6V7.4M8.1 11.2 12 7.3l3.9 3.9"/>',
    'eye': '<path d="M2.6 12s3.4-6.3 9.4-6.3 9.4 6.3 9.4 6.3-3.4 6.3-9.4 6.3S2.6 12 2.6 12z"/><circle cx="12" cy="12" r="2.8"/>',
    'eye-slash': '<path d="M2.6 12s3.4-6.3 9.4-6.3 9.4 6.3 9.4 6.3-3.4 6.3-9.4 6.3S2.6 12 2.6 12z"/><circle cx="12" cy="12" r="2.8"/><path d="M4.4 4.4l15.2 15.2"/>',
    'dot': '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>'
  };

  // Friendly aliases
  var A = {
    'discover': 'sparkles', 'downloads': 'arrow-down-circle', 'download': 'arrow-down-circle',
    'library': 'square-grid', 'grid': 'square-grid', 'saves': 'clock-arrow', 'sd': 'sd-card',
    'settings': 'gear', 'search': 'magnifier', 'close': 'x', 'link': 'external-link'
  };

  function svg(name, cls) {
    var body = P[name] || P[A[name]] || P.info;
    return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
  }

  window.Icons = { svg: svg, names: Object.keys(P).concat(Object.keys(A)) };
})();
