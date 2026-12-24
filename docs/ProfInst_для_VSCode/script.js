const tools = {
  torque:{name:'Динамометрический ключ 1/2"',unit:'шт.',special:true,desc:'Для контролируемой затяжки резьбовых соединений. Диапазон 40–200 Н·м.'},
  wrench:{name:'Набор комбинированных ключей',unit:'набор',special:false,desc:'Базовый набор механика: 12 размеров, хромованадиевая сталь.'},
  puller:{name:'Съёмник ступичных подшипников',unit:'шт.',special:true,desc:'Специальный инструмент для демонтажа ступичных узлов без повреждения.'},
  socket:{name:'Головка торцевая ударная 17 мм',unit:'шт.',special:false,desc:'Усиленная ударная головка для гайковёрта, посадочный квадрат 1/2".'}
};
const mechanics = ['Иван Петров','Алексей Смирнов','Денис Волков','Максим Орлов'];
const defaults = {
  balances:{torque:{'Иван Петров':6,'Алексей Смирнов':4,'Денис Волков':3,'Максим Орлов':4},wrench:{'Иван Петров':12,'Алексей Смирнов':8,'Денис Волков':6,'Максим Орлов':5},puller:{'Иван Петров':1,'Алексей Смирнов':-1,'Денис Волков':0,'Максим Орлов':1},socket:{'Иван Петров':8,'Алексей Смирнов':4,'Денис Волков':-2,'Максим Орлов':5}},
  monthOps:28,
  activity:[
    {kind:'issue',sign:'+',title:'Динамометрический ключ',text:'Иван Петров · 1 шт.',time:'только что'},
    {kind:'return',sign:'−',title:'Комбинированный ключ',text:'Алексей Смирнов · 2 шт.',time:'12 мин'},
    {kind:'issue',sign:'+',title:'Головка ударная 17 мм',text:'Денис Волков · 3 шт.',time:'38 мин'},
    {kind:'loss',sign:'−',title:'Съёмник подшипников',text:'Максим Орлов · 1 шт.',time:'1 ч'},
    {kind:'return',sign:'−',title:'Набор ключей',text:'Иван Петров · 1 набор',time:'2 ч'}
  ]
};
const clone = obj => JSON.parse(JSON.stringify(obj));
let saved;
try{saved=JSON.parse(localStorage.getItem('profinst-demo-v1'))}catch{}
let state = saved && saved.balances ? saved : clone(defaults);
const extraTools=[
  ['pliers','Пассатижи комбинированные 180 мм','шт.',false,'pliers'],['screwset','Набор отвёрток с магнитными жалами','набор',false,'screw'],['caliper','Штангенциркуль цифровой 150 мм','шт.',true,'caliper'],['impact','Гайковёрт пневматический 1/2"','шт.',false,'impact'],['prybar','Монтировка усиленная 600 мм','шт.',false,'pry'],['spanner10','Ключ рожковый 10×12 мм','шт.',false,'spanner'],['spanner17','Ключ рожковый 17×19 мм','шт.',false,'spanner'],['hexset','Набор шестигранных ключей 9 предметов','набор',false,'wrench'],['torxset','Набор бит Torx с держателем','набор',false,'screw'],['multimeter','Мультиметр автомобильный True RMS','шт.',true,'caliper'],['injector','Съёмник форсунок универсальный','шт.',true,'puller'],['clutch','Оправка для центровки сцепления','шт.',true,'socket'],['bead','Бустер инфлятор для шиномонтажа','шт.',true,'impact'],['scanner','Диагностический сканер OBD-II','шт.',true,'scanner'],['testlight','Индикаторный щуп контрольной лампы','шт.',false,'screw'],['compres','Компрессометр бензиновый универсальный','шт.',true,'caliper'],['feeler','Набор щупов измерительных 0,02–1 мм','набор',true,'caliper'],['riveter','Заклёпочник ручной усиленный','шт.',false,'pliers'],['hammer','Молоток слесарный с фибровой ручкой','шт.',false,'hammer'],['balljoint','Съёмник шаровых опор рычажный','шт.',true,'puller'],['timing','Фиксатор распредвалов 1.6 16V','шт.',true,'spanner'],['bleeder','Приспособление для прокачки тормозов','шт.',true,'impact'],['socketset','Набор головок торцевых 1/4" и 1/2"','набор',false,'socket'],['nippers','Бокорезы диэлектрические 160 мм','шт.',false,'pliers']
];
const extraSeed=['pliers','screwset','caliper','impact','prybar','spanner10','spanner17','hexset','torxset','multimeter','injector','clutch','bead','scanner','testlight','compres','feeler','riveter','hammer','balljoint','timing','bleeder','socketset','nippers'];
extraSeed.forEach((id,i)=>{const [key,name,unit,special,shape]=extraTools[i];tools[key]={name,unit,special,shape,desc:'Демонстрационная позиция справочника для проверки работы каталога при большом количестве наименований.'};if(!state.balances[key]){state.balances[key]={};mechanics.forEach((m,j)=>{state.balances[key][m]=((i*7+j*5)%11)-((i%7===0&&j===1)?3:0)})}});
let currentMode = 'issue', selectedMechanic = mechanics[0], lastUndo = null, toastTimer;
let balanceMechanic = 'all', showZero = false, negativeOnly = false, specialOnly = false, cardView = true, balanceOnlyNegative=false;
let catalogFilter='all',catalogView='list',catalogSort='name',expandedToolId=null,groupOpen={special:true,regular:true};
const modeMeta = {
  issue:{label:'Провести выдачу',short:'Выдача',delta:1,phrase:'выдано'},
  return:{label:'Провести возврат',short:'Возврат',delta:-1,phrase:'возвращено'},
  write_off:{label:'Провести списание',short:'Списание',delta:-1,phrase:'списано'},
  loss:{label:'Зафиксировать потерю',short:'Потеря',delta:-1,phrase:'потеряно'}
};
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const initials = name => name.split(' ').map(x=>x[0]).join('');
function persist(){localStorage.setItem('profinst-demo-v1',JSON.stringify(state))}
function totalForTool(id){return mechanics.reduce((s,m)=>s+(state.balances[id]?.[m]||0),0)}
function updatePreview(){
  const v = state.balances[$('#toolSelect').value]?.[selectedMechanic] ?? 0;
  const unit = tools[$('#toolSelect').value].unit;
  $('#currentBalance').textContent = `${v} ${unit}`;
  $('#currentBalance').style.color = v < 0 ? 'var(--coral)' : '';
}

function illustration(id){
  if(id==='torque')return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(-27 160 105)"><rect x="36" y="94" width="222" height="22" rx="11" fill="url(#metal)"/><rect x="182" y="88" width="60" height="34" rx="6" fill="url(#blueMetal)"/><rect x="188" y="91" width="48" height="8" rx="3" fill="#d8f3ff" opacity=".75"/><rect x="28" y="89" width="54" height="32" rx="8" fill="url(#metal)"/><path d="M35 99h39M35 106h39M35 113h39" stroke="#667387" stroke-width="2"/><path d="M256 87h29v36h-29l-7-8V95z" fill="url(#metal)"/><rect x="267" y="96" width="29" height="18" rx="2" fill="url(#metal)"/></g></svg>`;
  if(id==='wrench')return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(-14 160 105)"><rect x="50" y="42" width="220" height="132" rx="24" fill="#e5edf9" stroke="#b7c9e5" stroke-width="3"/><rect x="60" y="52" width="200" height="112" rx="18" fill="#f9fbff" stroke="#d6e1f0" stroke-width="2"/>${[0,1,2,3].map(i=>`<g transform="translate(${77+i*45} 0)"><rect x="7" y="67" width="13" height="84" rx="6" fill="url(#metal)"/><circle cx="13.5" cy="69" r="12" fill="url(#metal)"/><circle cx="13.5" cy="69" r="5" fill="#e7eef9"/><circle cx="13.5" cy="149" r="11" fill="url(#metal)"/><circle cx="13.5" cy="149" r="4" fill="#e7eef9"/></g>`).join('')}<rect x="112" y="35" width="96" height="14" rx="7" fill="url(#blueMetal)"/></g></svg>`;
  if(id==='puller')return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(12 160 105)"><rect x="151" y="22" width="18" height="157" rx="8" fill="url(#metal)"/><rect x="112" y="32" width="96" height="20" rx="8" fill="url(#blueMetal)"/><rect x="73" y="70" width="174" height="24" rx="8" fill="url(#metal)"/><path d="M82 83c-16 23-15 57 10 76l18-13c-16-16-17-36-8-52zm156 0c16 23 15 57-10 76l-18-13c16-16 17-36 8-52z" fill="url(#metal)"/><circle cx="160" cy="82" r="23" fill="url(#blueMetal)"/><circle cx="160" cy="82" r="9" fill="#dce8f8"/></g></svg>`;
  return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(-20 160 105)"><path d="M112 44h96l17 35-12 92c-2 11-11 19-22 19h-62c-11 0-20-8-22-19l-12-92z" fill="url(#metal)"/><path d="M112 44h96l8 17H104z" fill="url(#blueMetal)"/><rect x="132" y="34" width="56" height="31" rx="6" fill="url(#metal)"/><path d="M122 88h76M119 99h78M117 172h86" stroke="#59667b" stroke-width="4" opacity=".65"/><circle cx="160" cy="127" r="20" fill="#758196" opacity=".35"/></g></svg>`;
}

function normText(s){return s.toLowerCase().replaceAll('ё','е')}
function hasNegative(id){return mechanics.some(m=>(state.balances[id]?.[m]||0)<0)}
function sortCatalog(ids){
  return [...ids].sort((a,b)=>{const ta=tools[a],tb=tools[b];if(catalogSort==='total')return totalForTool(b)-totalForTool(a)||ta.name.localeCompare(tb.name,'ru');if(catalogSort==='negative')return Number(hasNegative(b))-Number(hasNegative(a))||totalForTool(b)-totalForTool(a);if(catalogSort==='special')return Number(tb.special)-Number(ta.special)||ta.name.localeCompare(tb.name,'ru');return ta.name.localeCompare(tb.name,'ru')})
}
function toolArt(id,variant=0){
  if(['torque','puller','socket'].includes(id))return illustration(id);
  if(id==='wrench'||tools[id].shape==='wrench')return illustration('wrench');
  const shape=tools[id].shape||'socket';if(shape==='spanner')return `<svg viewBox="0 0 320 210"><g transform="rotate(${-28+variant*8} 160 105)"><path d="M90 35c-20 13-30 36-20 55l22-12 13 18-13 14c20 8 39 2 50-13l104 46c8 4 17 1 21-7l4-9-126-66c5-16-3-29-15-26Z" fill="url(#metal)"/><rect x="128" y="105" width="112" height="12" rx="6" fill="url(#blueMetal)" opacity=".8"/></g></svg>`;
  if(shape==='pliers')return `<svg viewBox="0 0 320 210"><g transform="rotate(${-8+variant*6} 160 105)"><path d="M136 103 91 175c-8 12 6 25 16 15l50-68m27-19 45 72c8 12-6 25-16 15l-50-68" fill="none" stroke="url(#blueMetal)" stroke-width="22" stroke-linecap="round"/><path d="M137 106 116 45l30 24 14-40 14 40 30-24-21 61-23 15z" fill="url(#metal)"/><circle cx="160" cy="102" r="16" fill="url(#blueMetal)"/></g></svg>`;
  if(shape==='screw')return `<svg viewBox="0 0 320 210"><g transform="rotate(-24 160 105)"><rect x="44" y="88" width="92" height="34" rx="15" fill="url(#blueMetal)"/><rect x="54" y="96" width="52" height="6" rx="3" fill="#c9f3ff" opacity=".7"/><path d="M136 99h145v12H136z" fill="url(#metal)"/><path d="M281 99h22l8 6-8 6h-22z" fill="#798699"/></g></svg>`;
  if(shape==='caliper')return `<svg viewBox="0 0 320 210"><g transform="rotate(${-18+variant*5} 160 105)"><rect x="36" y="96" width="248" height="16" rx="4" fill="url(#metal)"/><path d="M38 52h22v110H42L24 78h18zm44 0h18v40H82zm65 0h70v72h-70z" fill="url(#metal)"/><rect x="157" y="68" width="48" height="34" rx="5" fill="#102c5d"/><rect x="163" y="74" width="36" height="20" rx="3" fill="#b9e8ff"/><path d="M56 56v38" stroke="#607087" stroke-width="4"/></g></svg>`;
  if(shape==='impact')return `<svg viewBox="0 0 320 210"><g transform="rotate(${-20+variant*4} 160 105)"><rect x="52" y="68" width="148" height="74" rx="25" fill="url(#blueMetal)"/><rect x="92" y="132" width="46" height="58" rx="12" fill="#173c7c"/><rect x="186" y="88" width="86" height="32" rx="7" fill="url(#metal)"/><rect x="250" y="80" width="30" height="48" rx="5" fill="url(#metal)"/></g></svg>`;
  if(shape==='pry')return `<svg viewBox="0 0 320 210"><g transform="rotate(-24 160 105)"><path d="M24 118 276 82l22 8-18 13L36 139z" fill="url(#metal)"/><path d="M45 114h190" stroke="#ffffff" stroke-width="4" opacity=".7"/></g></svg>`;
  if(shape==='hammer')return `<svg viewBox="0 0 320 210"><g transform="rotate(-30 160 105)"><rect x="150" y="42" width="25" height="150" rx="10" fill="url(#blueMetal)"/><path d="M96 28h126l18 16-14 28H98L82 52z" fill="url(#metal)"/></g></svg>`;
  if(shape==='scanner')return `<svg viewBox="0 0 320 210"><g transform="rotate(-15 160 105)"><rect x="90" y="30" width="140" height="142" rx="24" fill="url(#blueMetal)"/><rect x="108" y="49" width="104" height="68" rx="10" fill="#dff5ff"/><path d="M125 88h24l8-16 10 29 9-13h22" fill="none" stroke="#1375e8" stroke-width="4"/><circle cx="138" cy="143" r="10" fill="#e6f3ff"/><circle cx="183" cy="143" r="10" fill="#e6f3ff"/></g></svg>`;
  return `<svg viewBox="0 0 320 210" aria-hidden="true"><g transform="rotate(${-20+variant*6} 160 105)"><path d="M112 44h96l17 35-12 92c-2 11-11 19-22 19h-62c-11 0-20-8-22-19l-12-92z" fill="url(#metal)"/><path d="M112 44h96l8 17H104z" fill="url(#blueMetal)"/><rect x="132" y="34" width="56" height="31" rx="6" fill="url(#metal)"/><path d="M122 88h76M119 99h78M117 172h86" stroke="#59667b" stroke-width="4" opacity=".65"/><circle cx="160" cy="127" r="20" fill="#758196" opacity=".35"/></g></svg>`;
}
function renderTools(){
  const q=normText($('#toolSearch').value.trim()),allIds=Object.keys(tools);
  const negativeCount=allIds.filter(hasNegative).length,specialCount=allIds.filter(id=>tools[id].special).length;
  $$('[data-catalog-filter]').forEach(b=>{const f=b.dataset.catalogFilter,label=f==='all'?'Все':f==='special'?'Специнструмент':f==='negative'?'С минусом':'Есть количество',n=f==='all'?allIds.length:f==='special'?specialCount:f==='negative'?negativeCount:allIds.filter(id=>totalForTool(id)!==0).length;b.textContent=`${label} · ${n}`;b.classList.toggle('active',catalogFilter===f)});
  const ids=allIds.filter(id=>{const t=tools[id],v=totalForTool(id);return(!q||normText(t.name).includes(q))&&(catalogFilter==='all'||catalogFilter==='special'&&t.special||catalogFilter==='negative'&&hasNegative(id)||catalogFilter==='positive'&&v!==0)});
  $('#catalogResultCount').textContent=`Найдено ${ids.length} из ${allIds.length} позиций`;
  const grid=$('#toolsGrid');
  if(!ids.length){grid.innerHTML='<div class="catalog-empty"><strong>Ничего не найдено</strong><p>Измените запрос или сбросьте активный фильтр.</p><button type="button" class="secondary-button" id="emptyReset">Сбросить фильтры</button></div>';$('#emptyReset').addEventListener('click',resetCatalog);return}
  if(catalogView==='cards'){
    grid.innerHTML=`<div class="compact-card-grid">${sortCatalog(ids).map(id=>`<article class="compact-card" data-compact-card="${id}" tabindex="0"><div class="compact-art">${tools[id].special?'<span class="compact-special">Спец.</span>':''}<span class="compact-total">${totalForTool(id)} ${tools[id].unit}</span>${toolArt(id)}</div><div class="compact-info"><h3 title="${tools[id].name}">${tools[id].name}</h3><span>${tools[id].unit} · у механиков</span></div></article>`).join('')}</div>`;return;
  }
  const specialIds=sortCatalog(ids.filter(id=>tools[id].special)),regularIds=sortCatalog(ids.filter(id=>!tools[id].special));
  const header=`<div class="catalog-list-head"><span>Наименование</span><span>Ед.</span><span>Тип</span>${mechanics.map(m=>`<span title="${m}">${initials(m)}</span>`).join('')}<span class="num">Всего</span><span class="num">Действия</span></div>`;
  const group=(key,title,items)=>{if(!items.length)return'';const open=groupOpen[key];return `<section class="catalog-group"><button class="catalog-group-head" type="button" data-group-toggle="${key}" aria-expanded="${open}"><span><i class="group-symbol ${key}"></i>${title}<b>${items.length}</b></span><span>${open?'Свернуть':'Развернуть'} <i class="chevron ${open?'up':''}">⌃</i></span></button>${open?items.map(id=>rowMarkup(id)).join(''):''}</section>`};
  grid.innerHTML=`<div class="catalog-list"><div class="catalog-table-inner">${header}${group('special','Специнструмент',specialIds)}${group('regular','Обычный инструмент',regularIds)}</div></div>`;
}
function rowMarkup(id){
  const t=tools[id],values=mechanics.map(m=>state.balances[id]?.[m]||0),total=totalForTool(id),expanded=expandedToolId===id;
  return `<div class="catalog-item"><div class="catalog-row ${expanded?'expanded':''} ${hasNegative(id)?'has-negative':''}" data-row-tool="${id}" tabindex="0" role="button" aria-expanded="${expanded}">
    <div class="row-name"><div class="row-thumb">${toolArt(id)}</div><div><strong title="${t.name}">${t.name}</strong><small>${t.special?'Специальный инструмент':'Инструмент сервиса'}</small></div></div>
    <span class="row-unit">${t.unit}</span><span>${t.special?'<em class="special-mini">Спец.</em>':'<em class="plain-mini">—</em>'}</span>
    ${values.map((v,i)=>`<span class="mech-value ${v<0?'negative':''}" title="${mechanics[i]}">${v<0?'−'+Math.abs(v):v}</span>`).join('')}
    <span class="row-total ${total<0?'negative':''}">${total<0?'−'+Math.abs(total):total}</span>
    <div class="row-actions"><button type="button" data-quick="${id}" data-kind="issue" title="Выдать" aria-label="Выдать ${t.name}">+</button><button type="button" data-quick="${id}" data-kind="return" title="Возврат" aria-label="Вернуть ${t.name}">−</button></div>
  </div>${expanded?`<div class="row-details"><div class="expanded-gallery" id="gallery-${id}">${toolArt(id,0)}</div><div class="gallery-thumbs">${[0,1,2].map((v,i)=>`<button type="button" data-gallery="${id}" data-variant="${v}" class="${i===0?'active':''}" aria-label="Фотография ${i+1}">${toolArt(id,v)}</button>`).join('')}</div><div class="expanded-main"><h4>${t.name}</h4><p>${t.desc}</p><div class="mechanic-distribution">${mechanics.map(m=>`<span><b>${state.balances[id][m]}</b>${m}</span>`).join('')}</div><div class="expanded-buttons"><button class="primary-button" type="button" data-quick="${id}" data-kind="issue">Выдать</button><button class="secondary-button" type="button" data-quick="${id}" data-kind="return">Возврат</button><button class="text-button" type="button" data-open-tool="${id}">Открыть карточку →</button></div></div></div>`:''}</div>`;
}
function resetCatalog(){$('#toolSearch').value='';catalogFilter='all';catalogSort='name';$('#catalogSort').value='name';groupOpen={special:true,regular:true};renderTools()}
function openQuickOperation(id,kind){
  const t=tools[id],meta=modeMeta[kind];openModal('Быстрая операция',`${meta.short}: ${t.name}`,`<form id="quickOperationForm" class="quick-modal-form"><label>Механик<select name="mechanic" required>${mechanics.map(m=>`<option ${m===selectedMechanic?'selected':''}>${m}</option>`).join('')}</select></label><div class="quick-two"><label>Количество<input name="quantity" type="number" min="1" step="1" value="1" required></label><label>Дата<input name="date" type="date" value="2026-12-23" required></label></div><p>Учётное количество по выбранному механику изменится на <b>${meta.delta>0?'+':''}${meta.delta}</b> за единицу. Отрицательный остаток разрешён.</p><button class="primary-button" type="submit">${meta.label}</button></form>`);
  $('#quickOperationForm').addEventListener('submit',e=>{e.preventDefault();const fd=new FormData(e.target),m=fd.get('mechanic'),qty=parseInt(fd.get('quantity'),10);if(!qty||qty<1)return;const old=state.balances[id][m]||0,change=qty*meta.delta,newValue=old+change;state.balances[id][m]=newValue;state.monthOps++;const item={kind,sign:change>0?'+':'−',title:t.name,text:`${m} · ${qty} ${t.unit}`,time:'сейчас'};state.activity.unshift(item);lastUndo={toolId:id,mechanic:m,oldValue:old,activity:item};persist();updateSummary();closeModal();showToast(`${meta.short} проведена`,`${t.name} · у механика теперь ${newValue} ${t.unit}`)});
}

function balanceItems(m,includeZero=false){return Object.keys(tools).map(id=>({id,value:state.balances[id]?.[m]||0})).filter(x=>includeZero||x.value!==0).sort((a,b)=>Math.abs(b.value)-Math.abs(a.value)||tools[a.id].name.localeCompare(tools[b.id].name,'ru'))}
function renderBalances(){
  $('#balanceMechanicSelect').value=balanceMechanic;
  $('#balanceNegativeFilter').classList.toggle('active',balanceOnlyNegative);
  $('#balanceNegativeFilter').setAttribute('aria-pressed',String(balanceOnlyNegative));
  const list=mechanics.filter(m=>balanceMechanic==='all'||m===balanceMechanic).map(m=>{
    const items=balanceItems(m).filter(x=>!balanceOnlyNegative||x.value<0),allItems=balanceItems(m);
    return {m,items,allItems,neg:allItems.filter(x=>x.value<0).length,spec:allItems.filter(x=>tools[x.id].special).length}
  }).filter(x=>!balanceOnlyNegative||x.items.length);
  const focused=balanceMechanic!=='all',limit=focused?8:5;
  $('#mechanicBalanceGrid').innerHTML=list.length?list.map(x=>`<article class="mechanic-balance-card ${focused?'focused':''}">
    <header class="mechanic-card-head"><div class="mechanic-card-person"><span class="mechanic-avatar">${initials(x.m)}</span><div><h3>${x.m}</h3><span>${x.allItems.length} наименований на учёте</span></div></div><button class="card-open-arrow" type="button" data-open-mechanic="${x.m}" aria-label="Полный список: ${x.m}">↗</button></header>
    <div class="mechanic-summary-chips"><span><b>${x.spec}</b> спец.</span><span class="${x.neg?'has-neg':''}"><b>${x.neg}</b> с минусом</span></div>
    <div class="mechanic-preview-list">${x.items.slice(0,limit).map(i=>`<div class="mechanic-preview-row"><span title="${tools[i.id].name}">${tools[i.id].name}${tools[i.id].special?'<em>спец.</em>':''}</span><b class="${i.value<0?'negative':''}">${i.value<0?'−'+Math.abs(i.value):i.value}<small>${tools[i.id].unit}</small></b></div>`).join('')||'<p class="preview-empty">Отрицательных остатков нет</p>'}</div>
    <div class="mechanic-card-foot"><span>${x.items.length>limit?`Ещё ${x.items.length-limit} скрыто в полном списке`:'Показаны основные позиции'}</span><button type="button" data-open-mechanic="${x.m}">Весь список <b>→</b></button></div>
  </article>`).join(''):'<div class="catalog-empty balance-empty"><strong>Подходящих остатков нет</strong><p>Сбросьте фильтр отрицательных значений.</p><button class="secondary-button" type="button" id="resetBalanceFilter">Показать все</button></div>';
}
function openMechanicModal(m,onlyNegative=false){
  let query='',onlyNeg=onlyNegative,includeZero=false;
  openModal('Полный учётный список',m,'<div id="mechanicModalWrap"></div>');
  const draw=()=>{
    const wrap=$('#mechanicModalWrap');if(!wrap)return;
    const rows=balanceItems(m,includeZero).filter(x=>(!onlyNeg||x.value<0)&&(!query||normText(tools[x.id].name).includes(normText(query))));
    wrap.innerHTML=`<div class="mechanic-modal-tools"><label class="search-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/></svg><input id="modalBalanceSearch" type="search" placeholder="Найти инструмент…" value="${query.replaceAll('"','&quot;')}"></label><button type="button" class="negative-filter-button ${onlyNeg?'active':''}" id="modalOnlyNegative">Только минусы</button><button type="button" class="zero-filter-button ${includeZero?'active':''}" id="modalIncludeZero">С нулевыми</button></div><p class="mechanic-modal-count">Показано ${rows.length} позиций · прокрутка находится внутри списка</p><div class="mechanic-full-list">${rows.map(x=>`<div class="mechanic-full-row"><span>${tools[x.id].name}${tools[x.id].special?'<em>спец.</em>':''}</span><b class="${x.value<0?'negative':''}">${x.value<0?'−'+Math.abs(x.value):x.value}<small>${tools[x.id].unit}</small></b><div><button type="button" data-modal-quick="${x.id}" data-kind="issue" aria-label="Выдать">+</button><button type="button" data-modal-quick="${x.id}" data-kind="return" aria-label="Возврат">−</button></div></div>`).join('')||'<p class="preview-empty">По выбранным условиям ничего нет</p>'}</div>`;
    $('#modalBalanceSearch').addEventListener('input',e=>{query=e.target.value;const pos=e.target.selectionStart;draw();const input=$('#modalBalanceSearch');input.focus();input.setSelectionRange(pos,pos)});
    $('#modalOnlyNegative').addEventListener('click',()=>{onlyNeg=!onlyNeg;draw()});
    $('#modalIncludeZero').addEventListener('click',()=>{includeZero=!includeZero;draw()});
    $$('#mechanicModalWrap [data-modal-quick]').forEach(b=>b.addEventListener('click',()=>openQuickOperation(b.dataset.modalQuick,b.dataset.kind)));
  };draw();
}

function renderActivity(full=false){
  const list=full?state.activity:state.activity.slice(0,5);
  $('#activityList').innerHTML=list.map(a=>`<div class="activity-item"><span class="activity-sign ${a.sign==='−'?'minus':''}">${a.sign}</span><div><strong>${a.title}</strong><p>${a.text}</p></div><time>${a.time}</time></div>`).join('');
}
function animateValue(el,value){
  const old=Number(el.dataset.value??el.textContent);el.dataset.value=value;
  if(old===value){el.textContent=value;return}
  const card=el.closest('.stat-card');if(card){card.classList.remove('metric-updated');requestAnimationFrame(()=>card.classList.add('metric-updated'));setTimeout(()=>card.classList.remove('metric-updated'),1300)}
  const start=performance.now(),duration=720;
  function tick(now){const p=Math.min(1,(now-start)/duration),e=1-Math.pow(1-p,3);el.textContent=Math.round(old+(value-old)*e);if(p<1)requestAnimationFrame(tick)}
  requestAnimationFrame(tick);
}
function updateSummary(){
  const total=Object.keys(tools).reduce((sum,id)=>sum+Math.max(0,totalForTool(id)),0);
  animateValue($('#onHandsCount'),total);
  animateValue($('#monthOpsCount'),state.monthOps);
  let neg=0;Object.values(state.balances).forEach(o=>Object.values(o).forEach(v=>{if(v<0)neg++}));
  animateValue($('#negativeCount'),neg);
  renderTools();renderBalances();renderActivity();updatePreview();
}

function openToolModal(id){
  const t=tools[id];
  const history=state.activity.filter(a=>a.title.toLowerCase().includes(t.name.split(' ')[0].toLowerCase())).slice(0,3);
  openModal('Карточка инструмента',t.name,`<div class="tool-modal-grid"><div class="tool-modal-art">${illustration(id)}</div><div class="tool-modal-info"><p>${t.desc}</p><p><b>Единица измерения:</b> ${t.unit}<br><b>Тип:</b> ${t.special?'Специнструмент':'Обычный инструмент'}</p><div class="mini-history"><b>Распределение сейчас</b>${mechanics.map(m=>`<div><span>${m}</span><b style="color:${state.balances[id][m]<0?'var(--coral)':'inherit'}">${state.balances[id][m]} ${t.unit}</b></div>`).join('')}</div></div></div>`);
}

// Operation composer
$$('.mode-button').forEach(btn=>btn.addEventListener('click',()=>{
  currentMode=btn.dataset.mode;
  $$('.mode-button').forEach(b=>b.classList.toggle('active',b===btn));
  $('#submitLabel').textContent=modeMeta[currentMode].label;
}));
$$('[data-mechanic]').forEach(btn=>btn.addEventListener('click',()=>{
  selectedMechanic=btn.dataset.mechanic;
  $$('[data-mechanic]').forEach(b=>b.classList.toggle('selected',b===btn));
  $('#selectedMechanicHint').textContent='выбран '+selectedMechanic;
  updatePreview();
}));
$('#qtyMinus').addEventListener('click',()=>{const i=$('#quantityInput');i.value=Math.max(1,(+i.value||1)-1)});
$('#qtyPlus').addEventListener('click',()=>{const i=$('#quantityInput');i.value=(+i.value||0)+1});
$('#toolSelect').addEventListener('change',updatePreview);

function showToast(title,text,undoable=true){
  clearTimeout(toastTimer);
  $('#toastTitle').textContent=title;$('#toastText').textContent=text;
  $('#toastUndo').hidden=!undoable;$('#toast').hidden=false;
  toastTimer=setTimeout(()=>{$('#toast').hidden=true},7000);
}
$('#operationForm').addEventListener('submit',e=>{
  e.preventDefault();
  const qty=parseInt($('#quantityInput').value,10),toolId=$('#toolSelect').value,date=$('#dateInput').value;
  if(!qty||qty<1){showToast('Проверьте количество','Укажите целое число больше нуля.',false);return}
  if(!date){showToast('Укажите дату','Дата операции обязательна.',false);return}
  const oldValue=state.balances[toolId][selectedMechanic]||0;
  const change=qty*modeMeta[currentMode].delta,newValue=oldValue+change;
  state.balances[toolId][selectedMechanic]=newValue;
  state.monthOps++;
  const item={kind:currentMode,sign:change>0?'+':'−',title:tools[toolId].name,text:`${selectedMechanic} · ${qty} ${tools[toolId].unit}`,time:'сейчас'};
  state.activity.unshift(item);
  lastUndo={toolId,mechanic:selectedMechanic,oldValue,activity:item};
  persist();updateSummary();
  const extra=newValue<0?' Остаток отрицательный — он выделен в таблице.':'';
  showToast(`${modeMeta[currentMode].short} проведена`,`${modeMeta[currentMode].phrase[0].toUpperCase()+modeMeta[currentMode].phrase.slice(1)} ${qty} · у механика теперь ${newValue} ${tools[toolId].unit}.${extra}`);
});
$('#toastUndo').addEventListener('click',()=>{
  if(!lastUndo)return;
  state.balances[lastUndo.toolId][lastUndo.mechanic]=lastUndo.oldValue;
  state.monthOps=Math.max(0,state.monthOps-1);
  state.activity=state.activity.filter(a=>a!==lastUndo.activity);
  persist();updateSummary();lastUndo=null;
  showToast('Операция отменена','Учётное количество восстановлено. Запись сохранена для истории.',false);
});

$('#toolSearch').addEventListener('input',renderTools);
$('#catalogSort').addEventListener('change',e=>{catalogSort=e.target.value;renderTools()});
$$('[data-catalog-filter]').forEach(b=>b.addEventListener('click',()=>{catalogFilter=b.dataset.catalogFilter;renderTools()}));
$$('[data-catalog-view]').forEach(b=>b.addEventListener('click',()=>{catalogView=b.dataset.catalogView;$$('[data-catalog-view]').forEach(x=>x.classList.toggle('active',x===b));renderTools()}));
$('#resetCatalogFilters').addEventListener('click',resetCatalog);
$('#toolsGrid').addEventListener('click',e=>{
  const groupBtn=e.target.closest('[data-group-toggle]');if(groupBtn){const k=groupBtn.dataset.groupToggle;groupOpen[k]=!groupOpen[k];renderTools();return}
  const quick=e.target.closest('[data-quick]');if(quick){e.stopPropagation();openQuickOperation(quick.dataset.quick,quick.dataset.kind);return}
  const open=e.target.closest('[data-open-tool]');if(open){e.stopPropagation();openToolModal(open.dataset.openTool);return}
  const gallery=e.target.closest('[data-gallery]');if(gallery){const box=$(`#gallery-${gallery.dataset.gallery}`);box.innerHTML=toolArt(gallery.dataset.gallery,+gallery.dataset.variant);box.style.transform=`scale(${1+(+gallery.dataset.variant)*.025})`;gallery.parentElement.querySelectorAll('button').forEach(b=>b.classList.toggle('active',b===gallery));return}
  const card=e.target.closest('[data-compact-card]');if(card){openToolModal(card.dataset.compactCard);return}
  const row=e.target.closest('[data-row-tool]');if(row){expandedToolId=expandedToolId===row.dataset.rowTool?null:row.dataset.rowTool;renderTools()}
});
$('#toolsGrid').addEventListener('keydown',e=>{const row=e.target.closest('[data-row-tool]');if(row&&(e.key==='Enter'||e.key===' ')){e.preventDefault();row.click()}const card=e.target.closest('[data-compact-card]');if(card&&e.key==='Enter')openToolModal(card.dataset.compactCard)});
document.addEventListener('keydown',e=>{if(e.key==='/'&&!['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)&&$('#modalBackdrop').hidden){e.preventDefault();$('#toolSearch').focus();$('#tools').scrollIntoView({behavior:'smooth'})}if(e.key==='Escape'&&document.activeElement===$('#toolSearch')){$('#toolSearch').value='';renderTools();$('#toolSearch').blur()}});
$('#balanceMechanicSelect').addEventListener('change',e=>{balanceMechanic=e.target.value;renderBalances()});
$('#balanceNegativeFilter').addEventListener('click',()=>{balanceOnlyNegative=!balanceOnlyNegative;renderBalances()});
$('#mechanicBalanceGrid').addEventListener('click',e=>{const b=e.target.closest('[data-open-mechanic]');if(b)openMechanicModal(b.dataset.openMechanic,balanceOnlyNegative);if(e.target.closest('#resetBalanceFilter')){balanceOnlyNegative=false;balanceMechanic='all';renderBalances()}});
$('#showNegative').addEventListener('click',()=>{balanceOnlyNegative=true;balanceMechanic='all';renderBalances();location.hash='#balances'});
$('#showAllActivity').addEventListener('click',()=>openModal('История операций','Последние действия',`<div class="activity-list">${state.activity.map(a=>`<div class="activity-item"><span class="activity-sign ${a.sign==='−'?'minus':''}">${a.sign}</span><div><strong>${a.title}</strong><p>${a.text}</p></div><time>${a.time}</time></div>`).join('')}</div>`));

// Modal system
let lastFocus=null;
function openModal(kicker,title,html){
  lastFocus=document.activeElement;
  $('#modalKicker').textContent=kicker;$('#modalTitle').textContent=title;$('#modalContent').innerHTML=html;
  $('#modalBackdrop').hidden=false;document.body.style.overflow='hidden';$('#modalClose').focus();
}
function closeModal(){
  $('#modalBackdrop').hidden=true;document.body.style.overflow='';
  if(lastFocus?.focus)lastFocus.focus();
}
$('#modalClose').addEventListener('click',closeModal);
$('#modalBackdrop').addEventListener('click',e=>{if(e.target===$('#modalBackdrop'))closeModal()});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!$('#modalBackdrop').hidden)closeModal();
  if(e.key==='Enter'&&e.ctrlKey&&$('#modalBackdrop').hidden){e.preventDefault();$('#operationForm').requestSubmit()}
  if(e.key==='Tab'&&!$('#modalBackdrop').hidden){
    const f=[...$('#modalBox').querySelectorAll('button,input,select,[tabindex]:not([tabindex="-1"])')].filter(x=>!x.disabled);
    if(!f.length)return;const first=f[0],last=f[f.length-1];
    if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
  }
});

// Inventory prototype
const inventorySeed=[
  {m:'Иван Петров',t:'Динамометрический ключ 1/2"',acc:6,unit:'шт.'},
  {m:'Алексей Смирнов',t:'Съёмник ступичных подшипников',acc:-1,unit:'шт.'},
  {m:'Денис Волков',t:'Головка торцевая ударная 17 мм',acc:-2,unit:'шт.'},
  {m:'Максим Орлов',t:'Набор комбинированных ключей',acc:5,unit:'набор'},
  {m:'Иван Петров',t:'Головка торцевая ударная 17 мм',acc:8,unit:'шт.'}
];
let inventoryActual=JSON.parse(localStorage.getItem('profinst-inventory-draft')||'{"2":"1","3":"5","4":"7"}');
function inventorySummary(){
  const vals=Object.values(inventoryActual).filter(v=>v!==''&&v!==undefined&&v!==null);
  let diff=0;inventorySeed.forEach((r,i)=>{if(inventoryActual[i]!==''&&inventoryActual[i]!==undefined&&inventoryActual[i]!==null&&Number(inventoryActual[i])!==r.acc)diff++});
  return {done:vals.length,diff};
}
function updateInventoryBanner(){
  const s=inventorySummary(),total=29,approx=Math.min(total,s.done+14),pct=Math.round(approx/total*100);
  $('#previewDone').textContent=approx;$('#previewPercent').textContent=pct+'%';$('#previewBar').style.width=pct+'%';
}
function openInventoryModal(){
  openModal('Инвентаризация · декабрь 2026','Общий черновик инвентаризации','<div id="inventoryModalBody"></div>');
  renderInventoryModal();
}
function renderInventoryModal(error=''){
  const body=$('#inventoryModalBody');if(!body)return;
  const s=inventorySummary();
  body.innerHTML=`<p style="font-size:12px;color:var(--ink-soft);margin-top:0">Введите фактическое количество. Пустое поле не равно нулю — для отсутствия инструмента явно укажите «0».</p>
  <div>${inventorySeed.map((r,i)=>`<div class="modal-tools"><label for="inv-${i}">${r.m}<br><span style="color:var(--ink-faint);font-weight:500">${r.t} · учёт ${r.acc}</span></label><input id="inv-${i}" data-inv-index="${i}" type="number" min="0" step="1" value="${inventoryActual[i]??''}" placeholder="Факт"><b>${inventoryActual[i]!==''&&inventoryActual[i]!==undefined?((Number(inventoryActual[i])-r.acc>0?'+':'')+(Number(inventoryActual[i])-r.acc)):'—'}</b></div>`).join('')}</div>
  ${error?`<p class="form-error">${error}</p>`:''}
  <div class="modal-sticky-summary"><div class="summary-numbers"><span>Заполнено<b>${s.done} / ${inventorySeed.length}</b></span><span>С расхождением<b class="coral">${s.diff}</b></span></div><div class="modal-actions"><button class="secondary-button" type="button" id="saveDraft">Сохранить черновик</button><button class="primary-button" type="button" id="closeInventory">Закрыть инвентаризацию</button></div></div>`;
  $$('[data-inv-index]').forEach(input=>input.addEventListener('input',()=>{
    const idx=input.dataset.invIndex,v=input.value;
    inventoryActual[idx]=v;
    localStorage.setItem('profinst-inventory-draft',JSON.stringify(inventoryActual));
    const diff=v===''?null:Number(v)-inventorySeed[idx].acc;
    input.nextElementSibling.textContent=diff===null?'—':(diff>0?'+':'')+diff;
    input.className=v===''?'':diff===0?'filled-ok':'filled-diff';
    const sm=inventorySummary();
    $('.summary-numbers').innerHTML=`<span>Заполнено<b>${sm.done} / ${inventorySeed.length}</b></span><span>С расхождением<b class="coral">${sm.diff}</b></span>`;
    updateInventoryBanner();
  }));
  $('#saveDraft').addEventListener('click',()=>{localStorage.setItem('profinst-inventory-draft',JSON.stringify(inventoryActual));closeModal();showToast('Черновик сохранён','Можно продолжить инвентаризацию позже.',false)});
  $('#closeInventory').addEventListener('click',()=>{
    const missing=inventorySeed.some((_,i)=>inventoryActual[i]===''||inventoryActual[i]===undefined||inventoryActual[i]===null);
    if(missing){renderInventoryModal('Заполните фактическое количество во всех демонстрационных строках, затем повторите закрытие.');return}
    const s=inventorySummary();closeModal();showToast('Инвентаризация закрыта',`Заполнено ${inventorySeed.length} строк. Расхождений: ${s.diff}. Учётные остатки не изменены.`,false);
  });
}
$$('[data-open-inventory]').forEach(b=>b.addEventListener('click',openInventoryModal));
$('#inventoryInfo').addEventListener('click',()=>openModal('Логика инвентаризации','Факт фиксируем. Учёт не переписываем.',`<div class="help-list"><div><b>1. Система считает учёт</b>Количество определяется неотменёнными операциями на дату инвентаризации.</div><div><b>2. Механики пересчитывают факт</b>Фактическое количество вводится вручную. Явный «0» отличается от незаполненного поля.</div><div><b>3. Акт фиксирует разницу</b>Расхождение = факт − учёт. Оно не создаёт списание, потерю или задолженность и не меняет остатки.</div></div>`));

// Document previews and real browser print dialog
function docTableHtml(title){
  let rows='';
  if(title==='Акт расхождений'){
    rows=inventorySeed.map((r,i)=>({...r,fact:inventoryActual[i]})).filter(r=>r.fact!==''&&r.fact!==undefined&&Number(r.fact)!==r.acc).map(r=>`<tr><td>${r.m}</td><td>${r.t}</td><td>${r.acc}</td><td>${r.fact}</td><td>${Number(r.fact)-r.acc>0?'+':''}${Number(r.fact)-r.acc}</td></tr>`).join('');
    if(!rows)rows='<tr><td colspan="5" style="text-align:center;padding:24px">Расхождений между учётным и фактическим количеством не выявлено</td></tr>';
    return `<table><thead><tr><th>Механик</th><th>Инструмент</th><th>Учёт</th><th>Факт</th><th>±</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  if(title==='Ведомость инвентаризации'){
    rows=inventorySeed.map((r,i)=>`<tr><td>${r.m}</td><td>${r.t}</td><td>${r.acc}</td><td>${inventoryActual[i]??'—'}</td><td>${inventoryActual[i]===undefined||inventoryActual[i]===''?'—':Number(inventoryActual[i])-r.acc}</td></tr>`).join('');
  }else{
    rows=Object.keys(tools).flatMap(id=>mechanics.map(m=>`<tr><td>${m}</td><td>${tools[id].name}${tools[id].special?' · специнструмент':''}</td><td>${state.balances[id][m]} ${tools[id].unit}</td></tr>`)).join('');
  }
  const head=title==='Ведомость инструмента у механиков'?'<th>Механик</th><th>Инструмент</th><th>Количество</th>':'<th>Механик</th><th>Инструмент</th><th>Учёт</th><th>Факт</th><th>±</th>';
  return `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}
$$('[data-doc]').forEach(btn=>btn.addEventListener('click',()=>{
  const title=btn.dataset.doc,body=docTableHtml(title);
  const html=`<div class="doc-preview-sheet"><h3>${title}</h3><p>Дата формирования: 23.12.2026</p>${body}<div class="signature-lines"><span>Составил: _______________</span><span>Проверил: _______________</span></div></div><div class="modal-actions" style="margin-top:18px;justify-content:flex-end"><button class="primary-button" type="button" id="printDoc">Печать / сохранить в PDF</button></div>`;
  openModal('Документ ProfInst','Предпросмотр документа',html);
  $('#printDoc').addEventListener('click',()=>{
    $('#printArea').innerHTML=`<h1>${title}</h1><p>Дата формирования: 23.12.2026</p>${body}<div class="signature-lines"><span>Составил: _______________</span><span>Проверил: _______________</span></div>`;
    window.print();
  });
}));

function openHelp(){openModal('Дизайн-концепция ProfInst','Интерактивный прототип',`<div class="help-list"><div><b>Это работающий визуальный прототип</b>Можно провести демонстрационную операцию, отменить её, менять фильтры, открыть карточку инструмента и заполнить часть инвентаризации.</div><div><b>Живая hero-зона</b>Объект на главной — настоящая объединённая 3D-поверхность с зеркальным отражением и реакцией на курсор; используется WebGL или программный рендер. Ленты тоже перестраиваются в реальном времени.</div><div><b>Данные не подключены к Rust</b>Изменения сохраняются только в localStorage текущего браузера. Это не база будущего desktop-приложения.</div></div>`)}
$('#helpButton').addEventListener('click',openHelp);
$('#resetDemo').addEventListener('click',()=>{localStorage.removeItem('profinst-demo-v1');localStorage.removeItem('profinst-inventory-draft');location.reload()});
$$('.main-nav a').forEach(a=>a.addEventListener('click',()=>{$$('.main-nav a').forEach(x=>x.classList.remove('active'));a.classList.add('active')}));

// Depth-based parallax: static ultra-detailed renders, spring-damped pointer and scroll motion.
function initParallaxToolScene(){
  const root=$('#parallaxScene'),rear=$('.rear-nut'),wrench=$('.wrench-layer'),front=$('.front-nut'),flare=$('.parallax-lens-flare');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let tx=0,ty=0,x=0,y=0,scrollTarget=window.scrollY,scrollSmooth=scrollTarget,lastFrame=performance.now();
  window.addEventListener('pointermove',e=>{const r=root.getBoundingClientRect();tx=Math.max(-1,Math.min(1,(e.clientX-r.left-r.width/2)/(r.width*.48)));ty=Math.max(-1,Math.min(1,(e.clientY-r.top-r.height/2)/(r.height*.55)))},{passive:true});
  $('.hero').addEventListener('pointerleave',()=>{tx=0;ty=0});
  window.addEventListener('scroll',()=>{scrollTarget=window.scrollY},{passive:true});
  function place(el,px,py,rot,scale=1){el.style.transform=`translate3d(${px.toFixed(2)}px,${py.toFixed(2)}px,0) rotate(${rot.toFixed(3)}deg) scale(${scale.toFixed(4)})`}
  function frame(now){
    const dt=Math.min(50,now-lastFrame);lastFrame=now;const ease=1-Math.exp(-dt/210);x+=(tx-x)*ease;y+=(ty-y)*ease;scrollSmooth+=(Math.min(scrollTarget,700)-scrollSmooth)*.06;
    const s=Math.min(scrollSmooth,700)/700;
    place(rear,x*14,y*11-s*9,x*.7);place(wrench,x*25,y*19-s*16,x*.9,1);place(front,x*40,y*30-s*25,x*1.7,1);root.style.setProperty('--parallax-x',x.toFixed(3));root.style.setProperty('--parallax-y',y.toFixed(3));
    root.style.setProperty('--light-x',(48+x*24).toFixed(2)+'%');root.style.setProperty('--light-y',(30+y*20).toFixed(2)+'%');
    place(flare,x*-3,y*-3,0);flare.style.opacity=(.25+Math.max(0,-y)*.12).toFixed(3);
    if(!reduced)requestAnimationFrame(frame);
  }
  if(reduced){place(rear,0,0,0);place(wrench,0,0,0);place(front,0,0,0)}else requestAnimationFrame(frame);
}

function initSoftStatCards(){
  $('#showAllBalances').addEventListener('click',()=>{balanceOnlyNegative=false;balanceMechanic='all';renderBalances();location.hash='#balances'});
  $('#showMonthHistory').addEventListener('click',()=>$('#showAllActivity').click());
}
function initStatExperience(){
  const strip=$('.stats-strip');strip.classList.add('observed');const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const observer=new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){$$('.stat-card').forEach((c,i)=>setTimeout(()=>c.classList.add('is-visible'),i*150));observer.disconnect()}}),{threshold:.25});observer.observe(strip);
  const svg=$('.sparkline'),dot=document.createElementNS('http://www.w3.org/2000/svg','circle');dot.setAttribute('cx','160');dot.setAttribute('cy','13');dot.setAttribute('r','3.2');dot.setAttribute('class','spark-dot');svg.append(dot);
  if(reduced){$$('.stat-card').forEach(c=>c.classList.add('is-visible'));return}
  const cards=$$('[data-tilt]').map(card=>({card,x:0,y:0,tx:0,ty:0,sx:50,sy:30,txs:50,tys:30,hover:false}));
  cards.forEach(o=>{o.card.addEventListener('pointerenter',()=>o.hover=true);o.card.addEventListener('pointermove',e=>{const r=o.card.getBoundingClientRect();o.tx=((e.clientX-r.left)/r.width-.5)*2;o.ty=((e.clientY-r.top)/r.height-.5)*2;o.txs=(e.clientX-r.left)/r.width*100;o.tys=(e.clientY-r.top)/r.height*100});o.card.addEventListener('pointerleave',()=>{o.hover=false;o.tx=o.ty=0})});
  function drift(){cards.forEach(o=>{o.x+=(o.tx-o.x)*.055;o.y+=(o.ty-o.y)*.055;o.sx+=(o.txs-o.sx)*.045;o.sy+=(o.tys-o.sy)*.045;if(o.card.classList.contains('is-visible')){const lift=o.hover?-2:0;o.card.style.setProperty('transform',`translate3d(${(o.x*1.6).toFixed(2)}px,${(o.y*1.2+lift).toFixed(2)}px,0)`,'important');o.card.style.setProperty('--shine-x',o.sx.toFixed(1)+'%');o.card.style.setProperty('--shine-y',o.sy.toFixed(1)+'%')}});requestAnimationFrame(drift)}requestAnimationFrame(drift);
}
renderTools();renderBalances();renderActivity();updatePreview();updateSummary();updateInventoryBanner();
initParallaxToolScene();initSoftStatCards();initStatExperience();
