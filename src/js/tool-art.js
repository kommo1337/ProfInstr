function pickShape(tool) {
  const n = (tool?.name || '').toLowerCase();
  if (/динамометр|ключ.*момент/.test(n)) return 'torque';
  if (/съ[её]мник/.test(n)) return 'puller';
  if (/штанген|компрессометр|микрометр/.test(n)) return 'caliper';
  if (/пассатиж|бокорез|плоскогуб/.test(n)) return 'pliers';
  if (/отв[её]рт|бит\b|биты/.test(n)) return 'screw';
  if (/гайков[её]рт|бустер|прокачк/.test(n)) return 'impact';
  if (/монтир|лом/.test(n)) return 'pry';
  if (/молот/.test(n)) return 'hammer';
  if (/сканер|диагност/.test(n)) return 'scanner';
  if (/головк/.test(n)) return 'socket';
  if (/ключ/.test(n)) return 'wrench';
  const shapes = ['socket', 'wrench', 'spanner', 'caliper', 'pliers'];
  return shapes[(tool?.id || 1) % shapes.length];
}

export function toolArt(tool, variant = 0) {
  const shape = pickShape(tool);
  if (shape === 'torque') return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(-27 160 105)"><rect x="36" y="94" width="222" height="22" rx="11" fill="url(#metal)"/><rect x="182" y="88" width="60" height="34" rx="6" fill="url(#blueMetal)"/><rect x="188" y="91" width="48" height="8" rx="3" fill="#d8f3ff" opacity=".75"/><rect x="28" y="89" width="54" height="32" rx="8" fill="url(#metal)"/><path d="M35 99h39M35 106h39M35 113h39" stroke="#667387" stroke-width="2"/><path d="M256 87h29v36h-29l-7-8V95z" fill="url(#metal)"/><rect x="267" y="96" width="29" height="18" rx="2" fill="url(#metal)"/></g></svg>`;
  if (shape === 'wrench') return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(-14 160 105)"><rect x="50" y="42" width="220" height="132" rx="24" fill="#e5edf9" stroke="#b7c9e5" stroke-width="3"/><rect x="60" y="52" width="200" height="112" rx="18" fill="#f9fbff" stroke="#d6e1f0" stroke-width="2"/>${[0,1,2,3].map(i=>`<g transform="translate(${77+i*45} 0)"><rect x="7" y="67" width="13" height="84" rx="6" fill="url(#metal)"/><circle cx="13.5" cy="69" r="12" fill="url(#metal)"/><circle cx="13.5" cy="69" r="5" fill="#e7eef9"/><circle cx="13.5" cy="149" r="11" fill="url(#metal)"/><circle cx="13.5" cy="149" r="4" fill="#e7eef9"/></g>`).join('')}<rect x="112" y="35" width="96" height="14" rx="7" fill="url(#blueMetal)"/></g></svg>`;
  if (shape === 'puller') return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(12 160 105)"><rect x="151" y="22" width="18" height="157" rx="8" fill="url(#metal)"/><rect x="112" y="32" width="96" height="20" rx="8" fill="url(#blueMetal)"/><rect x="73" y="70" width="174" height="24" rx="8" fill="url(#metal)"/><path d="M82 83c-16 23-15 57 10 76l18-13c-16-16-17-36-8-52zm156 0c16 23 15 57-10 76l-18-13c16-16 17-36 8-52z" fill="url(#metal)"/><circle cx="160" cy="82" r="23" fill="url(#blueMetal)"/><circle cx="160" cy="82" r="9" fill="#dce8f8"/></g></svg>`;
  if (shape === 'spanner') return `<svg viewBox="0 0 320 210"><g transform="rotate(${-28+variant*8} 160 105)"><path d="M90 35c-20 13-30 36-20 55l22-12 13 18-13 14c20 8 39 2 50-13l104 46c8 4 17 1 21-7l4-9-126-66c5-16-3-29-15-26Z" fill="url(#metal)"/><rect x="128" y="105" width="112" height="12" rx="6" fill="url(#blueMetal)" opacity=".8"/></g></svg>`;
  if (shape === 'pliers') return `<svg viewBox="0 0 320 210"><g transform="rotate(${-8+variant*6} 160 105)"><path d="M136 103 91 175c-8 12 6 25 16 15l50-68m27-19 45 72c8 12-6 25-16 15l-50-68" fill="none" stroke="url(#blueMetal)" stroke-width="22" stroke-linecap="round"/><path d="M137 106 116 45l30 24 14-40 14 40 30-24-21 61-23 15z" fill="url(#metal)"/><circle cx="160" cy="102" r="16" fill="url(#blueMetal)"/></g></svg>`;
  if (shape === 'screw') return `<svg viewBox="0 0 320 210"><g transform="rotate(-24 160 105)"><rect x="44" y="88" width="92" height="34" rx="15" fill="url(#blueMetal)"/><rect x="54" y="96" width="52" height="6" rx="3" fill="#c9f3ff" opacity=".7"/><path d="M136 99h145v12H136z" fill="url(#metal)"/><path d="M281 99h22l8 6-8 6h-22z" fill="#798699"/></g></svg>`;
  if (shape === 'caliper') return `<svg viewBox="0 0 320 210"><g transform="rotate(${-18+variant*5} 160 105)"><rect x="36" y="96" width="248" height="16" rx="4" fill="url(#metal)"/><path d="M38 52h22v110H42L24 78h18zm44 0h18v40H82zm65 0h70v72h-70z" fill="url(#metal)"/><rect x="157" y="68" width="48" height="34" rx="5" fill="#102c5d"/><rect x="163" y="74" width="36" height="20" rx="3" fill="#b9e8ff"/><path d="M56 56v38" stroke="#607087" stroke-width="4"/></g></svg>`;
  if (shape === 'impact') return `<svg viewBox="0 0 320 210"><g transform="rotate(${-20+variant*4} 160 105)"><rect x="52" y="68" width="148" height="74" rx="25" fill="url(#blueMetal)"/><rect x="92" y="132" width="46" height="58" rx="12" fill="#173c7c"/><rect x="186" y="88" width="86" height="32" rx="7" fill="url(#metal)"/><rect x="250" y="80" width="30" height="48" rx="5" fill="url(#metal)"/></g></svg>`;
  if (shape === 'pry') return `<svg viewBox="0 0 320 210"><g transform="rotate(-24 160 105)"><path d="M24 118 276 82l22 8-18 13L36 139z" fill="url(#metal)"/><path d="M45 114h190" stroke="#ffffff" stroke-width="4" opacity=".7"/></g></svg>`;
  if (shape === 'hammer') return `<svg viewBox="0 0 320 210"><g transform="rotate(-30 160 105)"><rect x="150" y="42" width="25" height="150" rx="10" fill="url(#blueMetal)"/><path d="M96 28h126l18 16-14 28H98L82 52z" fill="url(#metal)"/></g></svg>`;
  if (shape === 'scanner') return `<svg viewBox="0 0 320 210"><g transform="rotate(-15 160 105)"><rect x="90" y="30" width="140" height="142" rx="24" fill="url(#blueMetal)"/><rect x="108" y="49" width="104" height="68" rx="10" fill="#dff5ff"/><path d="M125 88h24l8-16 10 29 9-13h22" fill="none" stroke="#1375e8" stroke-width="4"/><circle cx="138" cy="143" r="10" fill="#e6f3ff"/><circle cx="183" cy="143" r="10" fill="#e6f3ff"/></g></svg>`;
  return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(${-20+variant*6} 160 105)"><path d="M112 44h96l17 35-12 92c-2 11-11 19-22 19h-62c-11 0-20-8-22-19l-12-92z" fill="url(#metal)"/><path d="M112 44h96l8 17H104z" fill="url(#blueMetal)"/><rect x="132" y="34" width="56" height="31" rx="6" fill="url(#metal)"/><path d="M122 88h76M119 99h78M117 172h86" stroke="#59667b" stroke-width="4" opacity=".65"/><circle cx="160" cy="127" r="20" fill="#758196" opacity=".35"/></g></svg>`;
}
