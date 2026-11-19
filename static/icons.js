/* ============================================================
   SubHub SVG 图标系统：动态图标 / 国旗（静态 sprite 在 index.html）
   ============================================================ */
'use strict';

/* 动态插入的 UI 图标（Tabler 图标集，via xicons；sprite 在 index.html） */
window.TABLER_ALIAS = {
  grid: 'layout-dashboard', layers: 'stack-2', download: 'download',
  upload: 'upload', link: 'link', sliders: 'adjustments-horizontal',
  activity: 'activity', compass: 'compass', bar: 'chart-bar',
  package: 'package', key: 'key', shield: 'shield-lock', zap: 'bolt', refresh: 'refresh',
  copy: 'copy', trash: 'trash', plus: 'plus', edit: 'pencil',
  logout: 'logout', save: 'device-floppy', database: 'database',
  info: 'info-circle', check: 'check', 'check-circle': 'circle-check',
  alert: 'alert-triangle', x: 'x', tag: 'tag', phone: 'device-mobile', clock: 'clock',
  globe: 'world', book: 'book-2',
  folder: 'folder', moon: 'moon', sun: 'sun', lock: 'lock',
  unlock: 'lock-open', inbox: 'inbox', star: 'star', wifi: 'wifi',
  crosshair: 'focus-2', eye: 'eye', 'eye-off': 'eye-off',
};

window.iconHTML = function (name, cls) {
  const t = window.TABLER_ALIAS[name] || name;
  return '<svg class="ic ' + (cls || '') + '" aria-hidden="true"><use href="#t-' + t + '"></use></svg>';
};

/* 26 面 + 其他：简化国旗（viewBox 0 0 24 16） */
window.FLAGS_SVG = {
  HK: '<rect width="24" height="16" fill="#DE2910"/>' +
      '<g fill="#fff"><circle cx="12" cy="8" r="1.5"/>' +
      '<ellipse cx="12" cy="5.6" rx="1" ry="1.8"/>' +
      '<ellipse cx="12" cy="5.6" rx="1" ry="1.8" transform="rotate(72 12 8)"/>' +
      '<ellipse cx="12" cy="5.6" rx="1" ry="1.8" transform="rotate(144 12 8)"/>' +
      '<ellipse cx="12" cy="5.6" rx="1" ry="1.8" transform="rotate(216 12 8)"/>' +
      '<ellipse cx="12" cy="5.6" rx="1" ry="1.8" transform="rotate(288 12 8)"/></g>',
  TW: '<rect width="24" height="16" fill="#FE0000"/>' +
      '<rect width="12" height="8" fill="#000095"/>' +
      '<circle cx="6" cy="4" r="1.9" fill="#fff"/><circle cx="6" cy="4" r="1.2" fill="#000095"/>',
  MO: '<rect width="24" height="16" fill="#00785E"/>' +
      '<g fill="#fff"><circle cx="12" cy="7" r="1.4"/>' +
      '<ellipse cx="12" cy="4.9" rx=".9" ry="1.6"/>' +
      '<ellipse cx="12" cy="4.9" rx=".9" ry="1.6" transform="rotate(90 12 7)"/>' +
      '<ellipse cx="12" cy="4.9" rx=".9" ry="1.6" transform="rotate(180 12 7)"/>' +
      '<ellipse cx="12" cy="4.9" rx=".9" ry="1.6" transform="rotate(270 12 7)"/>' +
      '<path d="M5.5 12.6c3.4 1.9 9.6 1.9 13 0" fill="none" stroke="#fff" stroke-width=".9"/></g>',
  JP: '<rect width="24" height="16" fill="#fff"/>' +
      '<circle cx="12" cy="8" r="4" fill="#BC002D"/>',
  SG: '<rect width="24" height="16" fill="#fff"/>' +
      '<rect width="24" height="8" fill="#ED2939"/>' +
      '<circle cx="6.2" cy="4" r="2.5" fill="#fff"/><circle cx="7.3" cy="4" r="2.2" fill="#ED2939"/>' +
      '<g fill="#fff"><circle cx="9.4" cy="2.6" r=".5"/><circle cx="11" cy="3.8" r=".5"/>' +
      '<circle cx="10.3" cy="5.6" r=".5"/><circle cx="8.5" cy="5.6" r=".5"/><circle cx="7.8" cy="3.8" r=".5"/></g>',
  US: '<rect width="24" height="16" fill="#fff"/>' +
      '<g fill="#B22234"><rect width="24" height="1.23"/><rect y="2.46" width="24" height="1.23"/>' +
      '<rect y="4.92" width="24" height="1.23"/><rect y="7.38" width="24" height="1.23"/>' +
      '<rect y="9.84" width="24" height="1.23"/><rect y="12.3" width="24" height="1.23"/>' +
      '<rect y="14.77" width="24" height="1.23"/></g>' +
      '<rect width="10.5" height="8.6" fill="#3C3B6E"/>' +
      '<g fill="#fff"><circle cx="1.8" cy="1.7" r=".55"/><circle cx="4.4" cy="1.7" r=".55"/><circle cx="7" cy="1.7" r=".55"/><circle cx="9.2" cy="1.7" r=".55"/>' +
      '<circle cx="3.1" cy="3.4" r=".55"/><circle cx="5.7" cy="3.4" r=".55"/><circle cx="8.3" cy="3.4" r=".55"/>' +
      '<circle cx="1.8" cy="5.1" r=".55"/><circle cx="4.4" cy="5.1" r=".55"/><circle cx="7" cy="5.1" r=".55"/><circle cx="9.2" cy="5.1" r=".55"/>' +
      '<circle cx="3.1" cy="6.8" r=".55"/><circle cx="5.7" cy="6.8" r=".55"/><circle cx="8.3" cy="6.8" r=".55"/></g>',
  KR: '<rect width="24" height="16" fill="#fff"/>' +
      '<circle cx="12" cy="8" r="4" fill="#CD2E3A"/>' +
      '<path d="M8 8a4 4 0 0 0 8 0a2 2 0 0 0-4 0a2 2 0 0 1-4 0" fill="#0047A0"/>' +
      '<g fill="#000"><rect x="2.2" y="2.6" width="3.2" height=".7" transform="rotate(-35 3.8 3)"/>' +
      '<rect x="2.2" y="3.9" width="3.2" height=".7" transform="rotate(-35 3.8 4.3)"/>' +
      '<rect x="18.6" y="11.4" width="3.2" height=".7" transform="rotate(-35 20.2 11.8)"/>' +
      '<rect x="18.6" y="12.7" width="3.2" height=".7" transform="rotate(-35 20.2 13.1)"/>' +
      '<rect x="18.6" y="2.6" width="3.2" height=".7" transform="rotate(35 20.2 3)"/>' +
      '<rect x="18.6" y="3.9" width="3.2" height=".7" transform="rotate(35 20.2 4.3)"/>' +
      '<rect x="2.2" y="11.4" width="3.2" height=".7" transform="rotate(35 3.8 11.8)"/>' +
      '<rect x="2.2" y="12.7" width="3.2" height=".7" transform="rotate(35 3.8 13.1)"/></g>',
  GB: '<rect width="24" height="16" fill="#012169"/>' +
      '<path d="M0 0L24 16M24 0L0 16" stroke="#fff" stroke-width="3.2"/>' +
      '<path d="M0 0L24 16M24 0L0 16" stroke="#C8102E" stroke-width="1.4"/>' +
      '<path d="M12 0V16M0 8H24" stroke="#fff" stroke-width="5.2"/>' +
      '<path d="M12 0V16M0 8H24" stroke="#C8102E" stroke-width="3"/>',
  DE: '<rect width="24" height="5.34" fill="#000"/><rect y="5.34" width="24" height="5.33" fill="#DD0000"/>' +
      '<rect y="10.67" width="24" height="5.33" fill="#FFCE00"/>',
  FR: '<rect width="8" height="16" fill="#002395"/><rect x="8" width="8" height="16" fill="#fff"/>' +
      '<rect x="16" width="8" height="16" fill="#ED2939"/>',
  CA: '<rect width="24" height="16" fill="#fff"/><rect width="6" height="16" fill="#D80621"/>' +
      '<rect x="18" width="6" height="16" fill="#D80621"/>' +
      '<path fill="#D80621" d="M12 3.2l.8 1.6 1.6-.7-.7 2.4 2.4-.8-.8 2.4 1.6.8-3.2 1.6v2.3h-1.4V10.5L8.1 8.9l1.6-.8-.8-2.4 2.4.8-.7-2.4 1.6.7z"/>',
  AU: '<rect width="24" height="16" fill="#00247D"/>' +
      '<g><rect width="12" height="8" fill="#00247D"/><path d="M0 0L12 8M12 0L0 8" stroke="#fff" stroke-width="1.6"/>' +
      '<path d="M6 0V8M0 4H12" stroke="#fff" stroke-width="2.6"/><path d="M6 0V8M0 4H12" stroke="#C8102E" stroke-width="1.4"/></g>' +
      '<g fill="#fff"><circle cx="18" cy="3.4" r=".8"/><circle cx="21" cy="6" r=".8"/><circle cx="18" cy="9.4" r=".8"/>' +
      '<circle cx="15.6" cy="6.4" r=".8"/><circle cx="19.4" cy="12.8" r="1.1"/></g>',
  NL: '<rect width="24" height="5.34" fill="#AE1C28"/><rect y="5.34" width="24" height="5.33" fill="#fff"/>' +
      '<rect y="10.67" width="24" height="5.33" fill="#21468B"/>',
  RU: '<rect width="24" height="5.34" fill="#fff"/><rect y="5.34" width="24" height="5.33" fill="#0039A6"/>' +
      '<rect y="10.67" width="24" height="5.33" fill="#D52B1E"/>',
  IN: '<rect width="24" height="5.34" fill="#FF9933"/><rect y="5.34" width="24" height="5.33" fill="#fff"/>' +
      '<rect y="10.67" width="24" height="5.33" fill="#138808"/>' +
      '<circle cx="12" cy="8" r="2" fill="none" stroke="#000080" stroke-width=".7"/>' +
      '<circle cx="12" cy="8" r=".45" fill="#000080"/>',
  MY: '<rect width="24" height="16" fill="#fff"/>' +
      '<g fill="#CC0001"><rect width="24" height="1.14"/><rect y="2.29" width="24" height="1.14"/>' +
      '<rect y="4.57" width="24" height="1.14"/><rect y="6.86" width="24" height="1.14"/>' +
      '<rect y="9.14" width="24" height="1.14"/><rect y="11.43" width="24" height="1.14"/>' +
      '<rect y="13.71" width="24" height="1.14"/></g>' +
      '<rect width="12" height="8" fill="#010066"/>' +
      '<circle cx="4.6" cy="4" r="2.3" fill="#FFCC00"/><circle cx="5.6" cy="4" r="2" fill="#010066"/>' +
      '<circle cx="8.6" cy="4" r="1.1" fill="#FFCC00"/>',
  TH: '<rect width="24" height="16" fill="#A51931"/><rect y="2.67" width="24" height="10.66" fill="#F4F5F8"/>' +
      '<rect y="5.33" width="24" height="5.34" fill="#2D2A4A"/>',
  VN: '<rect width="24" height="16" fill="#DA251D"/>' +
      '<path fill="#FFFF00" d="M12 5L12.71 7.03L14.85 7.07L13.14 8.37L13.76 10.43L12 9.2L10.24 10.43L10.86 8.37L9.15 7.07L11.29 7.03Z"/>',
  PH: '<rect width="24" height="8" fill="#0038A8"/><rect y="8" width="24" height="8" fill="#CE1126"/>' +
      '<path d="M0 0L11 8L0 16z" fill="#fff"/>' +
      '<circle cx="3.6" cy="8" r="1.3" fill="#FCD116"/>' +
      '<g fill="#FCD116"><circle cx="6.4" cy="6.6" r=".45"/><circle cx="6.4" cy="9.4" r=".45"/><circle cx="5" cy="10.6" r=".45"/></g>',
  ID: '<rect width="24" height="8" fill="#CE1126"/><rect y="8" width="24" height="8" fill="#fff"/>',
  TR: '<rect width="24" height="16" fill="#E30A17"/>' +
      '<circle cx="9" cy="8" r="4" fill="#fff"/><circle cx="10.2" cy="8" r="3.2" fill="#E30A17"/>' +
      '<path fill="#fff" d="M15.6 6.6L15.93 7.55L16.93 7.57L16.13 8.17L16.42 9.13L15.6 8.56L14.78 9.13L15.07 8.17L14.27 7.57L15.27 7.55Z"/>',
  AE: '<rect width="24" height="5.34" fill="#00732F"/><rect y="5.34" width="24" height="5.33" fill="#fff"/>' +
      '<rect y="10.67" width="24" height="5.33" fill="#000"/><rect width="7" height="16" fill="#FF0000"/>',
  BR: '<rect width="24" height="16" fill="#009C3B"/>' +
      '<path fill="#FFDF00" d="M12 2L22 8L12 14L2 8z"/>' +
      '<circle cx="12" cy="8" r="3.1" fill="#002776"/>' +
      '<path d="M9.2 7.6c1.8-.9 3.8-.9 5.6 0" stroke="#fff" stroke-width=".7" fill="none"/>',
  AR: '<rect width="24" height="16" fill="#74ACDF"/><rect y="5.34" width="24" height="5.33" fill="#fff"/>' +
      '<rect y="10.67" width="24" height="5.33" fill="#74ACDF"/>' +
      '<circle cx="12" cy="8" r="1.6" fill="#F6B40E" stroke="#85340A" stroke-width=".4"/>',
  IT: '<rect width="8" height="16" fill="#009246"/><rect x="8" width="8" height="16" fill="#fff"/>' +
      '<rect x="16" width="8" height="16" fill="#CE2B37"/>',
  ES: '<rect width="24" height="16" fill="#AA151B"/><rect y="4" width="24" height="8" fill="#F1BF00"/>',
  OTHER: '<rect width="24" height="16" fill="#1d2634"/>' +
      '<g fill="none" stroke="#8b95a8" stroke-width=".9">' +
      '<circle cx="12" cy="8" r="4.4"/><ellipse cx="12" cy="8" rx="2" ry="4.4"/>' +
      '<path d="M7.8 8h8.4M8.6 5.6h6.8M8.6 10.4h6.8"/></g>',
};

window.flagSVG = function (code) {
  const inner = window.FLAGS_SVG[code] || window.FLAGS_SVG.OTHER;
  return '<svg class="flag" viewBox="0 0 24 16" aria-hidden="true">' + inner + '</svg>';
};

