// Discovery view: keep the search and list alive while a detail is open.
const paths = {
  compass:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M16 8l-2.5 5.5L8 16l2.5-5.5Z',
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2 M7 3v4m10-4v4M3 10h18M8 15h2m4 0h2',
  train:'M5 15V6q0-4 7-4t7 4v9q0 3-3 3H8q-3 0-3-3 M5 11h14M5 6h14M8 14.5h.4m7.2 0h.4M8 18l-3 4m11-4 3 4',
  case:'M4 7h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V9q0-2 2-2 M9 7V4h6v3M7 7v13M17 7v13',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
  arrow:'M4 12h16m-6-6 6 6-6 6', back:'M20 12H4m6 6-6-6 6-6',
  plus:'M5 12h14M12 5v14', check:'M4 12l5 5L20 6',
  mountain:'M2 19l8-14 5 8 2-4 5 10ZM7 10l3 2 2-2',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  pin:'M20 10q0 5-8 12-8-7-8-12a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
};
function icon(key) {
  return `<svg class="line-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[key]}"/></svg>`;
}
function primaryTab(tab) {
  if (['spots','loops'].includes(tab)) return 'cities';
  return tab === 'plans' ? 'cart' : tab;
}
// Route legs survive AI annotations but the editor deliberately invalidates them.
// Preserve the first intercity pair independently so a time edit cannot lose it.
function withRailCities(plan, departure = '', fallback = '') {
  const legs = plan.route || [];
  const first = legs[0];
  const legacy = /^出发地[·:：]\s*(.+)$/.exec(first?.from || '');
  const from = (plan.departure_city || departure || first?.from_city || legacy?.[1] || '').trim();
  const arrival = legs.find(leg=>leg.to_city && leg.to_city !== from)?.to_city;
  const dailyCity = plan.daily?.flatMap(day=>day.items || []).find(it=>it.city_name && it.city_name!==from)?.city_name;
  return {...plan, departure_city:from, destination_city:arrival || dailyCity || plan.destination_city || fallback};
}
function railContext(draft, saved) {
  const active = draft || (state.cart.length ? null : saved);
  if (active) {
    const pair = withRailCities(active);
    return {start:pair.departure_city, end:pair.destination_city};
  }
  const start = (planMode === 'roadtrip' ? state.roadStartCity : state.cityStartCity).trim();
  const cities = planMode === 'city' && state.cityRec?.order || state.cart.map(it=>it.city_name);
  return {start, end:cities.find(city=>city!==start) || ''};
}

const covers = {桂林:'漓江',西安:'大雁塔',大理:'洱海',北京:'故宫',重庆:'洪崖洞',杭州:'西湖',丽江:'玉龙雪山',上海:'外滩',成都:'大熊猫',厦门:'鼓浪屿',苏州:'拙政园',三亚:'亚龙湾'};
const explore = {spots:new Map(), photos:new Map(), region:null, category:'全部', back:null, request:0};
function indexDiscovery(rows) {
  const cities = new Map(state.cities.map(c => [c.id,c]));
  explore.spots.clear();
  explore.photos.clear();
  for (const s of rows) {
    const city = cities.get(s.city_id);
    if (!city) continue;
    explore.spots.set(s.id, {...s,city_name:city.name});
    if (s.image && (!explore.photos.has(city.id) || s.name.includes(covers[city.name]))) {
      explore.photos.set(city.id,s.image);
    }
  }
}
function searchPlaces(term) {
  const norm = s => s.replace(/\s/g,'').toLowerCase();
  const query = norm(term);
  return {
    cities:state.cities.filter(c => norm(c.province+c.name).includes(query)),
    spots:[...explore.spots.values()].filter(s => norm(s.city_name+s.name).includes(query)),
    loops:(state.loopsCache || []).filter(l => norm(l.name).includes(query)),
  };
}
function thumb(src) {
  return `<span class="place-art">${icon('mountain')}${src ? `<img loading="lazy" decoding="async" alt="" src="${esc(mediaUrl(src))}" onerror="this.remove()">` : ''}</span>`;
}
function cityCard(c) {
  return `<button class="city-tile" onclick="focusCity(${c.id})">${thumb(explore.photos.get(c.id))}
    <span><b>${esc(c.name)}</b><small>${c.spot_count} 个地点</small></span>${icon('arrow')}</button>`;
}
function cityTiles(cities) {
  return `<div class="city-tiles">${cities.map(cityCard).join('')}</div>`;
}
function browseCities() {
  $('#place-query').value = '';
  renderCities(null);
  switchTab('cities');
}
function browseLoops() {
  $('#place-query').value = '';
  if (mapLevel !== 'china') renderChinaMap();
  loopDraft=null;
  renderLoops();
  switchTab('loops');
}
function showRegions() {
  const provinces = [...new Set(state.cities.map(c => c.province))].sort((a,b)=>a.localeCompare(b,'zh'));
  $('#tab-cities').innerHTML = `<div class="section-title"><h2>全部省市</h2><button onclick="browseCities()">返回精选</button></div>
    <div class="region-list">${provinces.map(p => `<button onclick="renderCities(this.textContent)">${esc(p)}</button>`).join('')}</div>`;
  $('#tab-cities').scrollTop = 0;
}
function renderCities(province) {
  explore.region = province;
  $('#place-query').value = '';
  const pane = $('#tab-cities');
  const cities = province ? state.cities.filter(c=>c.province===province) :
    Object.keys(covers).map(name=>state.cities.find(c=>c.name===name)).filter(Boolean);
  pane.innerHTML = `<div class="section-title"><h2>${province ? esc(province) : '精选目的地'}</h2>
    <button onclick="${province ? 'browseCities()' : 'showRegions()'}">${icon('grid')}${province?'全国':'全部省市'}</button></div>
    ${cities.length ? cityTiles(cities) : province ? '<div class="empty-hint">该地区还没有收录地点</div>' : cityTiles(state.cities.slice(0,12))}`;
  pane.scrollTop = 0;
  if (province && (mapLevel !== 'province' || currentProvince !== province)) renderProvinceMap(province);
  else if (!province && chart) renderChinaMap();
}
function searchDestinations(term) {
  if (!term.trim()) return browseCities();
  if (mapLevel==='loop') renderChinaMap();
  if (state.tab !== 'cities') switchTab('cities');
  explore.request++;
  const {cities,spots,loops} = searchPlaces(term);
  const pane = $('#tab-cities');
  pane.innerHTML = (cities.length ? cityTiles(cities) : '') +
    loops.map(l=>loopCard(l,state.loopsCache.indexOf(l))).join('') +
    (spots.length ? `<div class="section-title"><h2>地点</h2><small>${spots.length} 处</small></div>`+spots.map(spotRowHtml).join('') : '');
  if (!pane.innerHTML) pane.innerHTML = '<div class="empty-hint">没找到匹配的地点，试试城市名或景点简称。</div>';
  pane.scrollTop = 0;
}

async function openCity(cityId) {
  const city = state.cities.find(c => c.id === cityId);
  if (!city) return;
  const request = ++explore.request;
  try {
    const [spots,foods] = await Promise.all([api(`/api/cities/${cityId}/spots`),
      api(`/api/cities/${cityId}/foods`).catch(()=>({dishes:[]}))]);
    if (request !== explore.request) return;
    Object.assign(state,{currentCity:city,currentSpots:spots,currentFoods:foods,detail:null});
    explore.category = '全部';
    renderSpots();
    switchTab('spots');
    $('#tab-spots').scrollTop = 0;
  } catch(e) { flash(e.message); }
}
function backToCities() {
  if (explore.region && !$('#place-query').value) renderProvinceMap(explore.region);
  else renderChinaMap();
  switchTab('cities');
}
function pickSpot(id, label, wide=false) {
  const selected = state.cart.some(it=>it.spot_id===id);
  return `<button class="pick-place ${wide?'wide':''}" data-pick="${id}" data-title="${esc(label)}" aria-label="${selected?'移除':'加入'}${esc(label)}" aria-pressed="${selected}" onclick="togglePlace(this)">${pickContent(selected,wide)}</button>`;
}
function pickContent(selected,wide) {
  return icon(selected?'check':'plus')+(wide ? selected?'已加入清单':'加入清单' : '');
}
async function togglePlace(button) {
  const id = Number(button.dataset.pick);
  const add=!state.cart.some(it=>it.spot_id===id);
  button.disabled = true;
  pendingPicks.set(id,add);
  try {
    const city=state.cities.find(c=>c.id===explore.spots.get(id)?.city_id);
    if (add && city && (mapLevel!=='province'||currentProvince!==city.province)) renderProvinceMap(city.province);
    else if (mapLevel==='province') renderProvinceSpots(false,add?id:null);
    await api(`/api/cart/${id}`,{method:add?'POST':'DELETE'});
    await loadCart();
  } catch(e) { flash(e.message); }
  finally {
    pendingPicks.delete(id);
    button.disabled = false;
    if(mapLevel==='province') renderProvinceSpots();
  }
}
function updateSelection() {
  const n = state.cart.length;
  $('#cart-count').hidden = !n;
  $('#selection-info').innerHTML = n ? `已选 <b>${n}</b> 个地点 <small>· ${new Set(state.cart.map(it=>it.city_name)).size} 座城市</small>` : '还没有选择地点';
  $('#selection button').disabled = !n;
  const selected = new Set(state.cart.map(it=>it.spot_id));
  document.querySelectorAll('[data-pick]').forEach(btn=>{
    const yes = selected.has(Number(btn.dataset.pick));
    btn.setAttribute('aria-pressed',yes);
    btn.setAttribute('aria-label',(yes?'移除':'加入')+btn.dataset.title);
    btn.innerHTML = pickContent(yes,btn.classList.contains('wide'));
  });
}
function spotRowHtml(s) {
  const indexed = explore.spots.get(s.id);
  const desc = s.tags?.filter(t=>!t.startsWith('环线:')).slice(0,2).join(' · ') || s.city_name;
  return `<div class="place-row"><button class="place-link" onclick="openSpot(${s.id})">
    ${thumb(indexed?.image)}<span><b>${esc(s.name)}</b>
    <small>${s.poi_rating ? `<strong>★ ${esc(s.poi_rating)}</strong>` : ''}${esc(desc)}${s.price!=null?' · '+priceText(s.price):''}</small></span>
    </button>${pickSpot(s.id,s.name)}</div>`;
}
function renderSpots() {
  const groups = ['博物馆','商圈','公园','美食街'];
  const group = s => groups.find(t=>s.tags?.includes(t)) || '景区';
  const filters = ['全部',...new Set(state.currentSpots.map(group))];
  const spots = state.currentSpots.filter(s=>explore.category==='全部'||group(s)===explore.category);
  const dishes = state.currentFoods?.dishes || [];
  $('#tab-spots').innerHTML = `<button class="prev" onclick="backToCities()">${icon('back')} 返回目的地</button>
    <div class="section-title"><h2>${esc(state.currentCity.name)}</h2><small>${spots.length} 个地点</small></div>
    <div class="place-filters">${filters.map(t=>`<button aria-pressed="${t===explore.category}" onclick="explore.category=this.textContent;renderSpots()">${t}</button>`).join('')}</div>
    ${dishes.length?`<details class="local-food"><summary>当地小吃 · ${dishes.length} 道</summary>${dishes.map(d=>`<p><b>${esc(d.name)}</b> ${esc(d.where)} ${d.price_low!=null?'¥'+d.price_low+'–'+d.price_high:''}<br>${esc(d.note)}</p>`).join('')}</details>`:''}
    ${spots.map(spotRowHtml).join('') || '<div class="empty-hint">暂无收录地点</div>'}`;
}
async function openSpot(id) {
  const request = ++explore.request;
  try {
    const detail = await api(`/api/spots/${id}`);
    if (request !== explore.request) return;
    if (state.tab !== 'spots' || !state.detail) explore.back = {tab:state.tab,top:$('#tab-'+state.tab).scrollTop};
    state.detail = detail;
    renderDetail();
    switchTab('spots');
    $('#tab-spots').scrollTop = 0;
  } catch(e) { flash(e.message); }
}
function backFromDetail() {
  const {tab,top} = explore.back || {tab:'cities',top:0};
  state.detail = null;
  if (tab === 'spots') renderSpots();
  if (tab === 'cart') renderCart();
  if (tab==='loops' && loopDraft && mapLevel!=='loop') renderLoopMap(loopDraft.loop.name);
  switchTab(tab);
  $('#tab-'+tab).scrollTop = top;
}
function selectLoop(i) {
  const lp=state.loopsCache[i];
  if (!lp) return;
  $('#place-query').value='';
  switchTab('loops');
  renderLoopMap(lp.name);
  renderLoopEditor();
  $('#tab-loops').scrollTop=0;
}
function loopCard(lp,i) {
  const image = lp.spots.map(s=>explore.spots.get(s.id)?.image).find(Boolean);
  const count = loopDrafts.get(lp.name)?.ids.length;
  return `<article class="drive-card">
    <button class="drive-cover" onclick="selectLoop(${i})">${thumb(image)}
      <span><b>${esc(lp.name)}</b><small>${esc(lp.days)}</small></span>${icon('arrow')}</button>
    <p>${esc(lp.desc)}</p><button class="btn primary" onclick="selectLoop(${i})">${count?'继续选点 · 已选 '+count+' 站':'地图选点'} ${icon('arrow')}</button>
  </article>`;
}
function loopPick(s,wide=false) {
  const picked = loopDraft.ids.includes(s.id);
  return `<button class="pick-place ${wide?'wide':''}" aria-pressed="${picked}" aria-label="${picked?'取消':'选取'}${esc(s.name)}"
    onclick="toggleLoopStop(${s.id});${wide?'renderDetail()':''}">${icon(picked?'check':'plus')}${wide?(picked?'已选此站':'选入环线'):''}</button>`;
}
function renderLoopEditor() {
  const {loop,ids,days,style,start,first}=loopDraft;
  const pane=$('#tab-loops'), pts=loopPoints();
  const top=pane.scrollTop;
  pane.innerHTML=`<div class="section-title"><button class="prev" onclick="browseLoops()">${icon('back')} 全部环线</button><h2>${esc(loop.name)}</h2></div>
    <div class="loop-actions"><span>已选 ${ids.length} / ${pts.length} 站</span>
      <button onclick="changeLoop(d=>d.ids=loopPoints().map(s=>s.id))">全选</button>
      <button onclick="changeLoop(d=>d.ids=[])" ${ids.length?'':'disabled'}>清空</button></div>
    ${loop.spots.map(s=>`<div class="place-row loop-stop">
      <button class="place-link" onclick="openSpot(${s.id})">
        ${thumb(explore.spots.get(s.id)?.image)}
        <span><b>${esc(s.name)}</b><small>${esc(s.city_name)}${first===s.id?' · 起点':''}</small></span></button>
      ${pts.includes(s)?loopPick(s):'<small>暂无坐标</small>'}</div>`).join('')}
    <div class="generate-bar loop-footer">
      <div class="trip-fields">
        <label>从家出发<input list="loop-cities" value="${esc(start)}" placeholder="出发城市（可选）" oninput="loopDraft.start=this.value"></label>
        <datalist id="loop-cities">${state.cities.map(c=>`<option value="${esc(c.name)}">`).join('')}</datalist>
        <label>环线起点<select id="loop-first" onchange="changeLoop(d=>d.first=+this.value)" ${ids.length?'':'disabled'}>
          <option value="" disabled ${first?'':'selected'}>${ids.length?'选择起点':'先选景点'}</option>
          ${pts.filter(s=>ids.includes(s.id)).map(s=>`<option value="${s.id}" ${first===s.id?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label>
        <label>天数<select onchange="loopDraft.days=+this.value">${Array.from({length:30},(_,i)=>`<option value="${i+1}" ${days===i+1?'selected':''}>${i+1} 天</option>`).join('')}</select></label>
        <label>节奏<select onchange="loopDraft.style=this.value">${['轻松','亲子','紧凑'].map(t=>`<option ${style===t?'selected':''}>${t}</option>`).join('')}</select></label>
      </div>
      <button class="btn primary" ${ids.length<2||!first?'disabled':''} onclick="generateLoopPlan()">生成路线 ${icon('arrow')}</button></div>`;
  pane.scrollTop=top;
}
async function renderLoops() {
  try {
    state.loopsCache ||= await api('/api/loops');
    $('#tab-loops').scrollTop=0;
    $('#tab-loops').innerHTML = `<div class="section-title"><h2>精选环线</h2></div>` +
      (state.loopsCache.map(loopCard).join('') || '<div class="empty-hint">暂无环线数据</div>');
  } catch(e) { flash(e.message); }
}
function goPlanning(tab) {
  if (tab === 'cart') { if (mapLevel==='loop') renderChinaMap(); renderCart(); }
  if (tab === 'plans') {
    if (state.workbench) renderPlanWorkbench();
    else if (!lastPlans.length) renderSavedPlanLibrary();
  }
  switchTab(tab);
}
