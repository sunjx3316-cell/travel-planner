// 旅行智规 · 前端逻辑
const $ = (sel) => document.querySelector(sel);

const state = {
  cities: [],
  llmAvailable: false,
  currentCity: null,
  currentSpots: [],
  detail: null,
  cart: [],
  planDays: 3,
  planStyle: '轻松',
  roadStartCity: '',
  cityStartCity: '',
  closeLoop: true,
  cityDays: {},
  cityRec: null, cityRail:{}, cityOrder:[], startDate:'',
  workbench: null,
  generating: false,
};

// ---------- 基础工具 ----------
async function api(path, opts = {}) {
  const planning = opts.method === 'POST' && /^\/api\/plans\/(citytour|roadtrip|generate)$/.test(path);
  const progress = document.querySelector('#planning-progress');
  if (planning && state.generating) throw new Error('方案正在生成，请勿重复提交');
  if (planning) {
    state.generating = true;
    if (progress) { progress.hidden = false; progress.textContent = window.TravelMode?.isAI()
      ? '正在生成方案… AI 增强可能需要约一分钟，请勿重复点击。'
      : '正在生成方案… 正在核对路线和每日时间预算。'; }
  }
  try {
  const { headers: extraHeaders, ...fetchOpts } = opts;
  const resp = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(extraHeaders || {}) },
    ...fetchOpts,
  });
  if (!resp.ok) {
    const error = await resp.json().catch(() => ({}));
    throw new Error(typeof error.detail === 'string' ? error.detail : `请求未完成（${resp.status}）`);
  }
  return resp.json();
  } catch (error) {
    if (planning && progress) progress.textContent = error.message;
    throw error;
  } finally {
    if (planning) {
      state.generating = false;
      if (progress && progress.textContent.startsWith('正在生成')) progress.hidden = true;
      window.TravelMode?.refresh();
    }
  }
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function stars(r) {
  const n = Math.round(r || 0);
  return "★".repeat(n) + "☆".repeat(Math.max(0, 5 - n));
}

function flash(msg) {
  let t = $("#toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove("show"), 1600);
}

function switchTab(name) {
  const primary = primaryTab(name);
  const editing = name === 'plans' && !!state.workbench;
  state.tab = name;
  explore.request++;
  document.querySelectorAll('.tabs [data-tab], [data-go]').forEach(b => {
    const selected = b.dataset.tab ? b.dataset.tab === primary : b.dataset.go === name;
    b.classList.toggle('active',selected);
    if (selected) b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.tab-pane').forEach(p=>p.classList.toggle('active',p.id==='tab-'+name));
  $('#explore-head').hidden = !['cities','loops'].includes(name) || (name==='loops' && !!loopDraft && mapLevel==='loop');
  $('#selection').hidden = primary !== 'cities' || name==='loops' || (name==='spots' && explore.back?.tab==='loops' && mapLevel==='loop');
  $('#plan-tabs').hidden = primary !== 'cart' || editing;
  $('main').classList.toggle('editing',editing);
  if (chart && !editing && chart.getWidth() !== $('#map').clientWidth) requestAnimationFrame(()=>{
    chart.resize();
    if (mapLevel==='loop' || mapLevel==='route') fitMapPoints();
  });
}

// ---------- PWA 安装与离线应用壳 ----------
// 同 Wi-Fi 的 HTTP 访问可以正常使用；要安装到桌面或启用离线壳，需要 HTTPS（localhost 例外）。
let deferredInstallPrompt = null;

function setupPwa() {
  const installButton = $("#install-app");
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installButton.hidden = false;
  });
  installButton.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installButton.hidden = true;
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installButton.hidden = true;
    flash("旅行智规已安装到桌面");
  });

  const isLocalhost = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  if ("serviceWorker" in navigator && (location.protocol === "https:" || isLocalhost)) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/service-worker.js").catch((error) => {
        console.warn("PWA 离线缓存注册失败", error);
      });
    });
  }
}

// ---------- 初始化 ----------
async function init() {
  try {
    const [cities,status,spots,loops] = await Promise.all([api('/api/cities'),api('/api/status'),
      api('/api/discovery').catch(()=>[]),api('/api/loops').catch(()=>null)]);
    state.cities = cities;
    state.loopsCache = loops;
    indexDiscovery(spots);
    state.llmAvailable = status.llm_available;
    window.TravelMode?.init(status.ai);
    await loadCart();
    await initMap();
    renderCities(null);
    switchTab('cities');
  } catch (e) {
    $("#mode-badge").textContent = "后端未启动,请先运行 start.ps1";
    console.error(e);
  }
}

// ---------- 中国地图(两级:全国选省 → 省级选市) ----------
let chart, mapRequest = 0;
let provinceMapIndex = {};
let mapLevel = "china";        // china | province | loop | route
let currentProvince = null;
let currentRoutePlan = null;
let provinceSpots = [];
let spotFilter = "全部";
let mapLayer = "all";   // all | spot | food
let lastPlans = [];
const WORKBENCH_STORAGE_KEY = "travel-planner-workbench-plans-v1";
const FINAL_PLAN_STORAGE_KEY = "travel-planner-final-plan-v1";

const SPOT_CAT_COLOR = { 自然: "#237b68", 人文: "#ae7143", 综合: "#587ca1" };

function mapPointLabel() {
  return { show: true, position: 'right', distance: 6, color: '#25483e',
    fontFamily: 'Microsoft YaHei, sans-serif', fontSize: 11, fontWeight: 500,
    backgroundColor: 'rgba(255,255,255,.96)', borderColor: '#d7e4de', borderWidth: 1,
    borderRadius: 4, padding: [4, 6],
    formatter: p => (p.data?.markerNo ? p.data.markerNo + ' · ' : '') + (p.name.length > 16 ? p.name.slice(0, 15) + '…' : p.name) };
}

function mapTooltip(formatter) {
  return { trigger: 'item', confine: true, padding: [12, 15], borderWidth: 0,
    backgroundColor: 'rgba(255,255,255,.98)', textStyle: {color: '#25483e', fontSize: 12},
    extraCssText: 'border-radius:12px;box-shadow:0 8px 28px #173d4920;line-height:1.8', formatter };
}

function zoomMap(factor) {
  if (!chart) return;
  const geo = chart.getOption().geo[0];
  chart.setOption({geo: {zoom: Math.min(80, Math.max(.6, (geo.zoom || 1) * factor))}});
  if (mapLevel==='province') layoutProvincePins();
}

function fitMapPoints() {
  if (!chart) return;
  const option = chart.getOption();
  const geo = option.geo[0];
  const pts = option.series.filter(s => s.type === 'scatter').flatMap(s => s.data || [])
    .map(p => ({lng: p.value[0], lat: p.value[1]}))
    .filter(p => Number.isFinite(p.lng) && Number.isFinite(p.lat));
  // Derive scale from the current projection, including the shorter viewport
  // dimension. This works for both national and provincial GeoJSON extents.
  if (!pts.length) { chart.setOption({geo: {center: null, zoom: 1}}); return; }
  const pixels = pts.map(p => chart.convertToPixel({geoIndex: 0}, [p.lng, p.lat]));
  const spanX = Math.max(...pixels.map(p => p[0])) - Math.min(...pixels.map(p => p[0]));
  const spanY = Math.max(...pixels.map(p => p[1])) - Math.min(...pixels.map(p => p[1]));
  const factor = Math.min(Math.max(100, chart.getWidth() - Math.min(240,chart.getWidth()*.46)) / Math.max(1, spanX),
    Math.max(65, chart.getHeight() - Math.min(174, chart.getHeight()*.34)) / Math.max(1, spanY), 4);
  chart.setOption({geo: {center: [(Math.min(...pts.map(p => p.lng)) + Math.max(...pts.map(p => p.lng))) / 2,
    (Math.min(...pts.map(p => p.lat)) + Math.max(...pts.map(p => p.lat))) / 2],
    zoom: Math.min(80, Math.max(.6, (geo.zoom || 1) * factor))}});
  if (mapLevel==='province') layoutProvincePins();
}

const MUNICIPALITY = { "北京市": "北京", "上海市": "上海", "天津市": "天津", "重庆市": "重庆" };

async function initMap() {
  const [china, pmap] = await Promise.all([
    (await fetch("/assets/china.json")).json(),
    (await fetch("/assets/province_map.json")).json(),
  ]);
  echarts.registerMap("china", china);
  provinceMapIndex = pmap;
  chart = echarts.init($("#map"));
  chart.on("click", onMapClick);
  let zoomTimer;
  chart.getZr().on('mousewheel',()=>{
    clearTimeout(zoomTimer);
    if(mapLevel==='province') zoomTimer=setTimeout(()=>{
      if(mapLevel==='province')layoutProvincePins();
    },140);
  });
  // Marker coordinates are native geo points. No roaming/render callback may
  // call setOption: doing so can reset the map transform while the user drags.
  window.addEventListener("resize", () => {
    if (!chart || $('main').classList.contains('editing')) return;
    chart.resize();
    if (mapLevel==='province') layoutProvincePins();
    if (mapLevel === 'china') chart.setOption({geo:{label:baseGeoOption().label, ...nationalLabels()}});
    if (mapLevel === 'loop' || mapLevel === 'route') fitMapPoints();
  });
  $("#map-back").addEventListener("click", () => mapLevel==="loop" ? browseLoops() : primaryTab(state.tab) === "cities" ? browseCities() : renderChinaMap());
}

function baseGeoOption() {
  return {
    roam: true,
    scaleLimit: { min: .6, max: 80 },
    itemStyle: { areaColor: "#d9e8d9", borderColor: "#fffef7", borderWidth: 1.3 },
    emphasis: {
      label: { show: true, color: "#0a5c4c" },
      itemStyle: { areaColor: "#a9d5b8" },
    },
    label: {
      show: true, color:'#345d51', fontSize:Math.min(chart.getWidth(),chart.getHeight())<410?10:12,
      formatter: p => {
        const short = p.name.replace(/(壮族|回族|维吾尔)?(自治区|特别行政区|省|市)$/, '');
        const compact = Math.min(chart.getWidth(),chart.getHeight()) < 560;
        if (mapLevel === 'province') return compact && short !== state.currentCity?.name ? '' : short;
        return short;
      },
    },
  };
}

// Offset the crowded east coast labels without hiding any province.
const provinceLabelOffsets = {
  北京市:[-12,-10], 天津市:[16,0], 河北省:[-3,4], 山西省:[-7,0],
  上海市:[17,2], 江苏省:[5,-3], 安徽省:[-4,4], 浙江省:[7,3],
  香港特别行政区:[15,7], 澳门特别行政区:[-14,10], 广东省:[-2,-5],
  宁夏回族自治区:[1,-4], 甘肃省:[-11,0], 陕西省:[0,3],
};
function nationalLabels() {
  const small = Math.min(chart.getWidth(),chart.getHeight()) < 405;
  const offsets = small ? {
    ...provinceLabelOffsets, 北京市:[-12,-10], 内蒙古自治区:[-8,-3],
    宁夏回族自治区:[-6,-6], 山西省:[-5,3], 河北省:[-1,3],
    重庆市:[-4,0], 四川省:[-6,0], 湖北省:[0,-1], 安徽省:[2,4], 江西省:[3,-1],
    江苏省:[10,-3], 浙江省:[10,3], 上海市:[24,1], 福建省:[8,1], 湖南省:[-5,0],
    广西壮族自治区:[-4,0], 广东省:[-1,-4], 澳门特别行政区:[-8,1], 香港特别行政区:[17,4],
    贵州省:[-6,2], 陕西省:[-2,2], 山东省:[7,-1], 河南省:[1,1], 台湾省:[5,0],
  } : provinceLabelOffsets;
  return {
    layoutSize:small?'103%':'93%',
    regions:Object.keys(provinceMapIndex).map((name,i)=>({name,label:{offset:offsets[name] || [0,0]},
      itemStyle:{areaColor:['#d1e6d3','#bcd9c8','#e2ead4','#c7e1d5','#dbe6c8'][i%5]}}))
  };
}
function renderChinaMap() {
  mapRequest++;
  mapLevel = "china";
  currentProvince = null;
  $("#map-back").style.display = "none";
  $("#map-filters").style.display = "none";
  $("#map-layers").style.display = "none";
  $("#map-hint").textContent = "选择省份，探索当地城市";
  chart.setOption({
    tooltip: {
      trigger: "item",
      formatter: (p) => `${p.name}<br/><span style="font-size:11px">点击进入该省</span>`,
    },
    animation: false,
    geo: { map: "china", ...baseGeoOption(), layoutCenter:['50%','50%'], ...nationalLabels() },
    series: [{ type: "map", geoIndex: 0, silent: true, data: [] }],
  }, true);
}

async function renderProvinceMap(provinceName) {
  const request = ++mapRequest;
  const adcode = provinceMapIndex[provinceName];
  if (!adcode) {
    flash("该省份地图暂不可用");
    return;
  }
  let geo;
  try {
    geo = await (await fetch(`/assets/provinces/${adcode}.json`)).json();
  } catch (e) {
    flash("省份地图加载失败");
    return;
  }
  if (request !== mapRequest) return;
  echarts.registerMap("province", geo);
  mapLevel = "province";
  currentProvince = provinceName;
  $("#map-back").style.display = "block";
  $("#map-filters").style.display = "flex";
  $("#map-layers").style.display = "flex";
  $("#map-hint").textContent = `${provinceName} · 点击景点查看口碑卡`;
  try {
    const spots = await api(`/api/province/${encodeURIComponent(provinceName)}/spots`);
    if (request !== mapRequest) return;
    provinceSpots = spots;
  } catch (e) {
    if (request !== mapRequest) return;
    provinceSpots = [];
  }
  renderProvinceSpots(true);
}

function setMapLayer(layer) {
  mapLayer = layer;
  document.querySelectorAll(".layer-chip").forEach((b) =>
    b.classList.toggle("active", b.dataset.layer === layer));
  if (mapLevel === "province") renderProvinceSpots();
}

// Offset only the screen symbols, never the saved coordinates or route data.
function separateProvincePins(series) {
  const pins=series.filter(s=>s.type==='scatter').flatMap(s=>s.data).sort((a,b)=>a.markerNo-b.markerNo);
  const used=[];
  for (const pin of pins) {
    const [x,y]=chart.convertToPixel({geoIndex:0},pin.value.slice(0,2));
    let dx=0,dy=0;
    for (let i=0; i<360 && used.some(([a,b])=>Math.hypot(x+dx-a,y+dy-b)<25); i++) {
      const ring=Math.floor(i/8)+1, angle=i*Math.PI/4;
      dx=Math.round(34*ring*Math.cos(angle));
      dy=Math.round(34*ring*Math.sin(angle));
    }
    pin.symbolOffset=[dx,dy];
    used.push([x+dx,y+dy]);
  }
}
function layoutProvincePins(focusId) {
  const option=chart.getOption();
  if (option.geo?.[0]?.map!=='province') return;
  const pins=option.series.filter(s=>s.type==='scatter').flatMap(s=>s.data);
  if (!pins.length) return;
  if (focusId && pins.some(p=>p.value[2]===focusId)) {
    const outside=pins.some(p=>{
      const [x,y]=chart.convertToPixel({geoIndex:0},p.value);
      return x<55 || x>chart.getWidth()-55 || y<55 || y>chart.getHeight()-55;
    });
    if (outside || option.geo[0].zoom<=1) return fitMapPoints();
  }
  separateProvincePins(option.series);
  chart.setOption({series:option.series.map(s=>s.type==='scatter'?{data:s.data}:{})});
}

const pendingPicks=new Map();
function renderProvinceSpots(resetView = false, focusId=null) {
  // 城市选择阶段不铺满全部景点。地图亮点只代表用户已加入清单的项目，
  // 因此加入/移除清单后地图能立即与计划意图保持一致。
  const cartIds = new Set(state.cart.map((item) => item.spot_id));
  for (const [id,add] of pendingPicks) {
    if (add) cartIds.add(id); else cartIds.delete(id);
  }
  const cartSpots = provinceSpots.filter((spot) => cartIds.has(spot.id));
  // 美食街已升级为正式景点(标签含"美食街");图层按标签过滤
  const streets = cartSpots.filter((s) => (s.tags || []).includes("美食街"));
  const scenic = cartSpots.filter((s) => !(s.tags || []).includes("美食街"));
  let spotList, foodList;
  if (mapLayer === "food") { spotList = []; foodList = streets; }
  else if (mapLayer === "spot") { spotList = scenic; foodList = []; }
  else { spotList = scenic; foodList = streets; }
  spotList = spotList.filter((s) => spotFilter === "全部" || s.category === spotFilter);
  const previousGeo = !resetView && chart.getOption().geo?.[0];
  const view = previousGeo?.map === 'province' ? {center: previousGeo.center, zoom: previousGeo.zoom} : {};
  const pinData = (s, food = false) => ({name: s.name, value: [s.lng, s.lat, s.id], category: s.category,
    cityName: s.city_name, isStreet: food,
    markerNo: [...cartIds].indexOf(s.id) + 1,
    itemStyle: {color: food ? '#ae7143' : SPOT_CAT_COLOR[s.category] || '#587ca1'}});
  const pinStyle = {animation: false, symbol: 'circle', symbolSize: 22,
    itemStyle: {opacity: 1, borderColor:'#fff', borderWidth:2},
    label:{show:true,position:'inside',color:'#fff',fontWeight:700,fontSize:11,formatter:p=>String(p.data.markerNo)},
    emphasis: {scale:false}};
  const series = [{ type: "map", geoIndex: 0, silent: true, data: [] }];
  if (spotList.length) {
    series.push({
      type: "scatter", coordinateSystem: "geo",
      data: spotList.map(s => pinData(s)),
      ...pinStyle,
      zlevel: 2,
    });
  }
  if (foodList.length) {
    series.push({
      type: "scatter", coordinateSystem: "geo",
      data: foodList.map(s => pinData(s, true)),
      ...pinStyle,
      zlevel: 3,
    });
  }
  chart.setOption({
    tooltip: mapTooltip(p => p.seriesType === 'scatter'
      ? `<b>${esc(p.name)}</b><br/>${esc(p.data.cityName || '')} · ${p.data.isStreet ? '美食街' : esc(p.data.category || '景点')}<br/><span style="color:#71877d;font-size:11px">已在清单 · 点击查看评价</span>`
      : esc(p.name)),
    geo: { map: "province", ...baseGeoOption(), ...view },
    animation: false,
    series,
  }, true);
  layoutProvincePins(focusId || (resetView && cartSpots[0]?.id));
  $('#map-filters').style.display = cartSpots.length ? 'flex' : 'none';
  $('#map-layers').style.display = streets.length || mapLayer !== 'all' ? 'flex' : 'none';
  $("#map-hint").textContent = cartSpots.length
    ? `${currentProvince} · 显示 ${spotList.length + foodList.length} / ${cartSpots.length} 处 · 编号对应清单`
    : `${currentProvince} · 加入清单后显示标记`;
}

function setSpotFilter(cat) {
  spotFilter = cat;
  document.querySelectorAll(".filter-chip").forEach((b) =>
    b.classList.toggle("active", b.dataset.cat === cat));
  if (mapLevel === "province") renderProvinceSpots();
}

function matchCityByPolygon(polyName, cities) {
  const n = (polyName || "").replace(/市$|地区$|自治州$|盟$/, "");
  let c = cities.find((x) => x.name === n);
  if (c) return c;
  // 前缀匹配:湘西土家族苗族自治州 → 湘西;阿坝藏族羌族自治州 → 阿坝
  c = cities.find((x) => (polyName || "").startsWith(x.name));
  if (c) return c;
  // 反向:城市名以多边形名为前缀(如多边形"凉山"、城市"凉山彝族自治州"场景罕见,兜底)
  return null;
}

// 平替地图对比:主景点 + 各平替 标在地图上
function drawAlternativesMap() {
  const d = state.detail;
  if (!d || !d.alternatives || !d.alternatives.length) return;
  const pts = [];
  if (d.lng != null && d.lat != null) pts.push({ name: `${d.name} (当前)`, lng: d.lng, lat: d.lat, role: "main" });
  d.alternatives.forEach((a) => {
    if (a.alt_lng != null && a.alt_lat != null) pts.push({ name: a.alt_name, lng: a.alt_lng, lat: a.alt_lat, role: "alt" });
  });
  if (!pts.length) { flash("缺少坐标,无法地图对比"); return; }
  const fit = fitGeoFrom(pts);
  mapRequest++;
  mapLevel = "alt";
  currentRoutePlan = null;
  $("#map-back").style.display = "block";
  $("#map-filters").style.display = "none";
  $("#map-layers").style.display = "none";
  chart.setOption({
    animation: false,
    tooltip: {
      trigger: "item",
      formatter: (p) =>
        p.seriesType === "scatter"
          ? `<b>${p.name}</b><br/><span style="font-size:11px">点击查看详情</span>`
          : p.name,
    },
    geo: { map: "china", ...baseGeoOption(), label:{show:false}, center: fit.center, zoom: fit.zoom },
    series: [
      { type: "map", geoIndex: 0, silent: true, data: [] },
      {
        type: "scatter",
        coordinateSystem: "geo",
        data: pts.map((p) => ({ name: p.name, value: [p.lng, p.lat, p.role === "main" ? "main" : "alt"], role: p.role })),
        symbol: 'circle', animation: false,
        symbolSize: (value, params) => (params.data.role === "main" ? 14 : 12),
        itemStyle: {
          color: (p) => (p.data.role === "main" ? "#2563eb" : "#ea580c"),
          opacity: 1, borderColor: "#fff", borderWidth: 3,
        },
        label: mapPointLabel(),
        labelLayout: { hideOverlap: true },
        emphasis: { scale: false, itemStyle: { color: "#dc2626" } },
        zlevel: 2,
      },
    ],
  }, true);
  $("#map-hint").textContent = `🔵 当前景点 · 🟠 平替 · 共 ${pts.length} 处`;
}

// 城市美食地图已废弃:美食街已升级为正式景点,直接上图、可加购物车、有口碑卡

function onMapClick(p) {
  if (mapLevel === 'loop' && p.seriesType === 'scatter' && p.data?.value && state.tab==='loops') {
    if (p.data.value[2]!=null) toggleLoopStop(p.data.value[2]);
    return;
  }
  if (p.seriesType === "scatter" && p.data && p.data.value && typeof p.data.value[2] === "number") {
    openSpot(p.data.value[2]);   // 景点与美食街(已升级为景点)都可打开口碑卡
    return;
  }
  if (mapLevel === "china") {
    if (p.name) {
      renderCities(p.name);     // 城市 tab 同步切到该省(内部会把地图切到省)
      switchTab("cities");
    }
    return;
  }
  if (mapLevel === "loop" || mapLevel === "route" || mapLevel === "alt" || mapLevel === "food") {
    return; // 环线/路线/平替/美食视图:多边形点击不处理
  }
  // 省级地图:多边形点击按城市名匹配(打开该市景区列表)
  const direct = MUNICIPALITY[currentProvince];
  if (direct) {
    const c = state.cities.find((x) => x.name === direct);
    if (c) openCity(c.id);
    return;
  }
  const c = matchCityByPolygon(p.name, state.cities);
  if (c) {
    openCity(c.id);
  } else {
    flash("该市暂未收录景点,后续持续扩充中");
  }
}

// ---------- 环线地图视图 + 路线地图渲染 ----------
function fitGeoFrom(spots) {
  const lngs = spots.map((s) => s.lng).filter((x) => x != null);
  const lats = spots.map((s) => s.lat).filter((x) => x != null);
  if (!lngs.length) return { center: [105, 35], zoom: 4 };
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const span = Math.max(maxLng - minLng, maxLat - minLat, 0.5);
  return {
    center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2],
    zoom: Math.min(35, Math.max(1.5, Math.round(45 / span))),
  };
}

let loopDraft = null;
const loopDrafts = new Map();
function loopPoints() {
  return loopDraft.loop.spots.filter(s => Number.isFinite(s.lng) && Number.isFinite(s.lat));
}
function renderLoopMap(loopName) {
  const loop = state.loopsCache?.find(x => x.name === loopName);
  if (!loop) return;
  if (!loopDrafts.has(loopName)) {
    const days = Number(loop.days?.match(/[-–]\s*(\d+)/)?.[1]) || 5;
    loopDrafts.set(loopName,{loop, ids:[], first:null, days, style:'轻松', start:''});
  }
  loopDraft = loopDrafts.get(loopName);
  mapRequest++;
  mapLevel = 'loop';
  $('#explore-head').hidden=true;
  $('#map-back').style.display = 'block';
  $('#map-filters').style.display = 'none';
  $('#map-layers').style.display = 'none';
  paintLoop(true);
}

function paintLoop(fit=false) {
  const {ids,first}=loopDraft;
  const pts=loopPoints();
  const middle=(Math.min(...pts.map(p=>p.lng))+Math.max(...pts.map(p=>p.lng)))/2;
  const dots = {
    type:'scatter', coordinateSystem:'geo', animation:false, symbol:'circle', symbolSize:12,
    data:pts.map(s=>{
      const index = ids.indexOf(s.id);
      const left = s.lng > middle;
      return {name:s.id===first?'起点 · '+s.name:s.name,value:[s.lng,s.lat,s.id],
        symbolSize:s.id===first?19:index<0?11:16, itemStyle:{color:s.id===first?'#ab5e25':index<0?'#769890':'#0b755e'},
        label:{position:left?'left':'right', ...(index<0?{}:{backgroundColor:'#106b55',color:'#fff',borderColor:'#106b55'})}};
    }),
    itemStyle:{opacity:1,borderWidth:2,borderColor:'#fff'},
    label:mapPointLabel(), labelLayout:{hideOverlap:true}, emphasis:{scale:false}, z:5
  };
  const series=[{type:'map',geoIndex:0,silent:true,data:[]},dots];
  if (fit) {
    chart.setOption({animation:false,tooltip:mapTooltip(p=>p.seriesType==='scatter'?esc(p.name):''),
      geo:{map:'china', ...baseGeoOption(), ...fitGeoFrom(pts), label:{show:false},
        emphasis:{disabled:true}},series},true);
    if (pts.length>1) fitMapPoints();
  } else chart.setOption({series});
  $('#map-hint').textContent = '已选 '+ids.length+' 站';
}
function loopBody(d) {
  return {spot_ids:[...d.ids],days:d.days,style:d.style,close_loop:true,
    start_city:d.start.trim(),first_spot_id:d.first};
}
function changeLoop(update) {
  update(loopDraft);
  if (!loopDraft.ids.includes(loopDraft.first)) loopDraft.first=null;
  if (mapLevel==='loop') paintLoop();
  renderLoopEditor();
}
function toggleLoopStop(id) {
  if (!loopDraft) return;
  if (!loopPoints().some(s=>s.id===id)) return flash('地点暂无坐标');
  changeLoop(d=>{
    const i = d.ids.indexOf(id);
    if (i<0) d.ids.push(id); else d.ids.splice(i,1);
  });
}



// 路线地图:折线 + 起终点高亮(闭环时起点=终点只显示一次)
function drawRouteOnMap(plan) {
  if (!plan || !plan.route || !plan.route.length) return;
  const pts = [];
  const first = plan.route[0];
  if (first.from_lng != null) pts.push({ name: first.from, lng: first.from_lng, lat: first.from_lat });
  plan.route.forEach((l) => pts.push({ name: l.to, lng: l.to_lng, lat: l.to_lat }));
  // 闭环:最后一段回到起点,合并起点/终点为同一点
  let closed = false;
  if (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.abs(a.lng - b.lng) < 1e-6 && Math.abs(a.lat - b.lat) < 1e-6) {
      pts.pop();
      closed = true;
    }
  }
  const feeder = plan.route[0].connector === 'outbound';
  const inbound = plan.route.at(-1).connector === 'inbound';
  if (inbound) pts.pop(); // 重返环线起点不重复绘制标记
  const coords = pts.slice(feeder ? 1 : 0).map((p) => [p.lng, p.lat]);
  if (closed && coords.length) coords.push(coords[0]);
  const fit = fitGeoFrom(pts);
  mapRequest++;
  mapLevel = "route";
  currentRoutePlan = plan;
  $("#map-back").style.display = "block";
  $("#map-filters").style.display = "none";
  $("#map-layers").style.display = "none";
  chart.setOption({
    animation: false,
    tooltip: {
      trigger: "item",
      formatter: (p) =>
        p.seriesType === "lines"
          ? esc(plan.name)
          : p.seriesType === 'scatter' ? `${esc(p.name)}<br/><span style="font-size:11px">${feeder && !p.dataIndex ? "往返接驳" : "路线第 "+p.data.markerNo+" 站"}</span>` : esc(p.name),
    },
    geo: { map: "china", ...baseGeoOption(), label:{show:false}, center: fit.center, zoom: fit.zoom },
    series: [
      { type: "map", geoIndex: 0, silent: true, data: [] },
      {
        type: "lines",
        coordinateSystem: "geo",
        polyline: true,
        data: [{coords}, ...(feeder ? [{coords:pts.slice(0,2).map(p=>[p.lng,p.lat]),
          lineStyle:{type:'dashed',color:'#ad672e',width:2}}] : [])], lineStyle:{width:3, color:'#106b55', opacity:.85},
        animation:false, silent:true, z:3,
      },
      {
        type: "scatter",
        coordinateSystem: "geo",
        data: pts.map((p, i) => ({
          name: p.name,
          value: [p.lng, p.lat, i === (feeder ? 1 : 0) ? "start" : feeder && !i ? "home" : !closed && i === pts.length - 1 ? "end" : "mid"],
          markerNo: feeder ? i : i+1,
        })),
        symbol: 'circle', symbolSize: 12, animation: false,
        itemStyle: {
          opacity: 1,
          color: (p) =>
            p.data.value[2] === 'home' ? '#ad672e' : p.data.value[2] === "start" ? "#16a34a" : p.data.value[2] === "end" ? "#dc2626" : "#f59e0b",
          borderColor: "#fff", borderWidth: 1,
        },
        label: mapPointLabel(),
        labelLayout: { hideOverlap: true },   // 标签重叠自动隐藏
        emphasis: { scale: false, itemStyle: { color: "#dc2626" } },
        z:5,
      },
    ],
  }, true);
  if (pts.length>1) fitMapPoints();
  if (plan.preview) { $('#map-hint').textContent = '城市顺序 · 路线示意'; return; }
  const totalKm = plan.route.reduce((a, l) => a + l.km, 0);
  $("#map-hint").textContent = plan.route_incomplete
    ? `${plan.name} · 完整参考路线，当前天数尚未覆盖全部 · ${totalKm}km`
    : closed
    ? `${plan.name} · 闭环 · 约 ${totalKm}km`
    : `${plan.name} · 约 ${totalKm}km`;
}

// ---------- 城市 ----------

function priceText(p) {
  if (p == null) return "";
  return p > 0 ? `门票¥${p}` : "免费";
}

// 商圈徽标:类型(商业/娱乐/混合) + 档次(高端/中高端/中低端)
function commercialText(c) {
  if (!c || !c.type) return "";
  const t = c.type === "商业" ? "商业为主" : c.type === "娱乐" ? "娱乐为主" : "商娱混合";
  return t + (c.tier ? ` · ${c.tier}` : "");
}

function commercialBadge(c) {
  const txt = commercialText(c);
  return txt ? `<span class="commercial-tag">🛍 ${esc(txt)}</span>` : "";
}


function trustClass(v) {
  return v >= 70 ? "high" : v >= 45 ? "mid" : "low";
}

// 本地采集图片(相对 data/ 的 images/... 路径)转 /media 访问;完整 URL 原样
function mediaUrl(u) {
  if (!u) return u;
  if (u.startsWith("images/")) return "/media/" + u;
  return u;
}

function summaryHtml(s) {
  return `
    <div class="panel-box"><h4>✨ AI 攻略整合(亮点)</h4>
      <ul>${(s.highlights || []).map((h) => `<li>${esc(h)}</li>`).join("") || "<li>暂无</li>"}</ul></div>
    <div class="panel-box"><h4>🎯 典型玩法</h4>
      <ul>${(s.play_style || []).map((h) => `<li>${esc(h)}</li>`).join("") || "<li>暂无</li>"}</ul></div>
    ${s.cost_range ? `<div class="panel-box"><h4>花费参考</h4><div style="font-size:13px">${esc(s.cost_range)}</div></div>` : ""}
    ${(s.ad_ratio || 0) > 0 ? `
      <div class="panel-box"><h4>📢 暗广检测 · 嫌疑笔记占比 ${Math.round(s.ad_ratio * 100)}%</h4>
        <ul>${(s.ad_signals || []).map((x) => `<li>${esc(x)}</li>`).join("") || "<li>暂无信号</li>"}</ul></div>` : ""}
    <div class="panel-box avoid"><h4>真实下限 · 避雷共识</h4>
      ${(s.consensus_issues || []).map((c) =>
        `<div class="avoid-item"><span class="consensus-tag">多账号共识</span>${esc(c)}</div>`).join("") || ""}
      ${(s.avoid_points || []).filter((p) => !p.consensus).map((p) => `
        <div class="avoid-item">${esc(p.point)}
          <div class="ev">来源: ${esc(p.evidence)} · 具体性 ${p.specificity}/5 · 可验证性 ${p.verifiable}/5</div>
        </div>`).join("") || `<div style="font-size:12px;color:var(--muted)">暂无有效负面信息</div>`}
    </div>
    <div class="panel-box"><h4>🛡 口碑信任度</h4>
      <div class="trust-row">
        <div class="trust-badge ${trustClass(s.trust_score || 0)}">${s.trust_score ?? "-"}</div>
        <div>
          <div class="source-line">${esc(s.source || "")} · ${s.note_count || 0} 篇笔记</div>
          <div class="source-line">综合暗广占比、差评具体性与共识度得出</div>
        </div>
      </div>
    </div>`;
}

function safeSourceUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch (_) { return ''; }
}

function curatedReviewHtml(review) {
  const sources = review.sources || [];
  const byId = new Map(sources.map(source => [source.id, source]));
  const pointHtml = point => {
    const refs = (point.source_refs || []).map(id => {
      const url = safeSourceUrl(byId.get(id)?.url);
      return url ? `<a class="review-ref" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="查看来源 ${esc(id)}">${esc(id)}</a>` : '';
    }).join('');
    return `<li>${esc(point.text)}${refs}${point.qualification ? `<small>${esc(point.qualification)}</small>` : ''}</li>`;
  };
  const section = (title, points, empty, primary = false) => {
    if (!points?.length && !empty) return '';
    const first = primary ? points.slice(0, 3) : points;
    return `<section class="review-section"><h4>${title}</h4>${first?.length ? `<ul>${first.map(pointHtml).join('')}</ul>` : `<p class="review-muted">${empty}</p>`}${primary && points.length > 3 ? `<details class="review-more"><summary>展开其余 ${points.length - 3} 条</summary><ul>${points.slice(3).map(pointHtml).join('')}</ul></details>` : ''}</section>`;
  };
  const status = ({summary_ready: '体验整理', weak_evidence: '证据较少', no_evidence: '暂无可用评价'})[review.review_status] || '体验整理';
  const xhsStatus = ({sources_read: '小红书资料已读', unattempted: '小红书尚未检索', access_blocked: '小红书检索受阻', no_usable_evidence: '小红书暂无可用证据', searching: '小红书检索中'})[review.coverage?.xhs_research_status] || '';
  const digest = review.digest;
  const digestHtml = digest?.groups?.length ? digest.groups.filter(group => group.points?.length).map(group => `<section class="review-section"><h4>${esc(group.title)}</h4><ul>${group.points.map(point => {
    const refs = (point.source_refs || []).map(id => {
      const url = safeSourceUrl(byId.get(id)?.url);
      return url ? `<a class="review-ref" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(id)}</a>` : '';
    }).join('');
    return `<li><strong>${esc(point.label)}</strong> · ${esc(point.text)}${refs}
      ${(point.context || []).length ? `<small>${esc(point.context.join(' · '))}</small>` : ''}
      ${point.is_excerpt ? `<details class="review-more"><summary>完整表述与条件</summary><p>${esc(point.original_text)}</p>${point.qualification ? `<small>${esc(point.qualification)}</small>` : ''}</details>` : point.qualification ? `<small>${esc(point.qualification)}</small>` : ''}</li>`;
  }).join('')}</ul></section>`).join('') : '';
  return `<div class="curated-review"><div class="review-heading"><h3>${status}</h3><span>${sources.length} 条来源记录 · ${esc((review.updated_at || '').slice(0, 10))}</span></div>
    ${digestHtml || section('值得体验', review.highlights || [], '尚未整理到具体亮点', true)}
    ${digestHtml ? '' : section('出行留意', review.bottom_line_cautions || [], '尚未整理到具体负面，不代表没有风险', true)}
    <p class="review-muted review-context">${digestHtml ? `${digest.method === 'semantic_reviewed' ? '提炼自' : '重点摘自'} ${digest.original_point_count} 条整理，不代表普遍结论。` : ''}来源自述，保留当次条件；历史价格、开放和交通信息请出发前核实。</p>
    <details class="review-details"><summary>${digestHtml ? '全部评价与原始表述' : '更多体验与条件'}</summary>
      ${digestHtml ? section('值得体验', review.highlights || []) + section('出行留意', review.bottom_line_cautions || []) : ''}
      ${section('个人偏好', review.preferences || [])}
      ${section('路线与适用条件', review.practical_conditions || [])}
      ${section('评论补充', review.comment_insights || [])}
      ${section('尚未解决的分歧', review.disagreements || [])}
    </details>
    <details class="review-details"><summary>查看来源与整理进度</summary>
      <p class="review-muted">${esc(xhsStatus)} · 整理仍在进行，同一链接可包含不同作者记录。</p>
      ${sources.map(source => {
        const url = safeSourceUrl(source.url);
        return `<div class="review-source-row"><div>${esc(source.id)} · ${esc(source.platform || '')} · ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(source.title || '打开来源')}</a>` : esc(source.title || '未提供链接')}</div><small>${esc(source.author || '作者未记录')} · 原显示日期 ${esc(source.visible_date || '未知')} · 读取 ${esc(source.observed_at || '未知')}</small>${source.visit_context ? `<p>${esc(source.visit_context)}</p>` : ''}${source.promotion_caveat ? `<small>${esc(source.promotion_caveat)}</small>` : ''}</div>`;
      }).join('')}
    </details></div>`;
}

function evidenceSourceLabel(note) {
  const source = String(note.source_url || "").split(":", 1)[0].toLowerCase();
  return ({ amap: "高德", baidu: "百度地图", xhs: "小红书", mafengwo: "马蜂窝",
    ctrip: "携程", dianping: "大众点评", user: "用户提交", paste: "人工导入" })[source]
    || (note.is_sample ? "演示样例" : "已授权/待核验来源");
}

function evidenceHtml(notes) {
  const realCount = notes.filter((note) => !note.is_sample).length;
  const sources = [...new Set(notes.map(evidenceSourceLabel))];
  return `<div class="evidence-box"><details>
    <summary>评价证据概览 · ${notes.length} 条${realCount ? `（含 ${realCount} 条真实提交）` : "（当前为演示样例）"}</summary>
    <div class="evidence-copy">${sources.map((source) => `<span class="evidence-source">${esc(source)}</span>`).join("")}</div>
    <div class="evidence-copy">用户评价仅用于匿名聚合；未经授权的第三方原文和图片不会在这里公开展示。</div>
  </details></div>`;
}

function reviewFormHtml(spotId) {
  return `<div class="review-form panel-box">
    <h4>✍️ 分享你的真实体验</h4>
    <div class="review-tip">匿名提交；尽量写清楚时间、价格、排队时长或具体位置。情绪化攻击和广告会被降低权重。</div>
    <input id="review-title" maxlength="60" placeholder="标题（可选，例如：周末上午实测）">
    <div class="review-form-row">
      <select id="review-type" aria-label="评价类型">
        <option value="">自动判断类型</option><option value="guide">玩法建议</option>
        <option value="avoid">避雷提醒</option><option value="mixed">优缺点都有</option>
      </select>
      <span>提交后会重算口碑卡</span>
    </div>
    <textarea id="review-content" maxlength="2000" placeholder="例如：周六 10 点进场，检票排队约 35 分钟；建议先预约，下午人更多。"></textarea>
    <button class="btn sm primary" onclick="submitReview(${spotId})">提交匿名评价</button>
  </div>`;
}

function operatorImportHtml(spotId) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  if (!local) return "";
  return `<div class="operator-import"><details>
    <summary>本机运营导入：已授权的小红书/攻略内容</summary>
    <p>仅录入已获作者授权、本人内容或具备明确复用许可的资料；系统不抓取登录态或绕过平台限制。</p>
    <div class="operator-row"><select id="operator-source"><option value="xhs">小红书</option><option value="manual_authorized">其他授权来源</option></select><input id="operator-url" maxlength="1500" placeholder="来源链接（必填，用于去重追溯）"></div>
    <input id="operator-title" maxlength="120" placeholder="标题（可选）">
    <textarea id="operator-content" maxlength="5000" placeholder="粘贴已获授权的攻略/评价正文；尽量保留排队、价格、时间等具体信息。"></textarea>
    <label class="operator-consent"><input id="operator-rights" type="checkbox"> 我确认已取得该内容的使用授权，或内容由本人提交。</label>
    <button class="btn sm accent" onclick="submitOperatorImport(${spotId})">导入并重算口碑卡</button>
  </details></div>`;
}

function factSourcesHtml(sources) {
  if (!sources || !sources.length) return "";
  const latest = sources[0];
  const provider = ({ amap: "高德 POI", baidu: "百度地图" })[latest.provider] || latest.provider;
  const rating = latest.rating != null ? `评分 ${latest.rating}` : "已同步基础信息";
  const comments = latest.comment_count != null ? ` · ${latest.comment_count} 条评价` : "";
  return `<div class="fact-source">数据证据：${esc(provider)} · ${esc(rating)}${comments} · 更新于 ${esc((latest.fetched_at || "").slice(0, 10))}</div>`;
}

function altHtml(d) {
  if (!d.alternatives || !d.alternatives.length) return "";
  return `
    <div class="panel-box alt"><h4>平替推荐 · 更省钱的选择
      <button class="btn sm" style="float:right" onclick="drawAlternativesMap()">地图对比</button></h4>
      ${d.alternatives.map((a) => `
        <div class="alt-item">
          <div class="alt-head">
            <b>${esc(a.alt_name)}</b>
            <span class="days-tag">${esc(a.alt_city)}${a.alt_grade ? " · " + esc(a.alt_grade) : ""}</span>
            <span class="price-tag">原门票: ${esc(a.price_note)}</span>
          </div>
          <div class="alt-note">${esc(a.note)}</div>
          <div class="alt-downs"><b>缺点:</b> ${(a.downsides || []).map((x) => esc(x)).join("；")}</div>
          <div style="display:flex;gap:8px;margin-top:6px">
            <button class="btn sm" onclick="openSpot(${a.alt_id})">查看</button>
            <button class="btn sm accent" onclick="addToCart(${a.alt_id})">＋ 改选平替</button>
          </div>
        </div>`).join("")}
    </div>`;
}

function renderDetail() {
  const d = state.detail;
  const primaryAsset = (d.image_assets || [])[0];
  const pane = $("#tab-spots");
  const imgHtml = (d.images && d.images.length)
    ? `<img class="spot-img" src="${esc(mediaUrl(d.images[0]))}" alt="${esc(d.name)}">`
    : `<div class="img-placeholder"><div class="emoji"></div><div>${esc(d.name)}</div>
       <div class="note">图片将在获得授权或由用户投稿后展示</div></div>`;
  const imageMeta = primaryAsset
    ? `<details class="image-meta"><summary>图片来源与署名 · ${esc(primaryAsset.provider)}${primaryAsset.captured_at ? ` · ${esc(primaryAsset.captured_at.slice(0, 10))}` : ""}</summary><p>${esc(primaryAsset.license_note || '')}</p>${safeSourceUrl(primaryAsset.origin_url) ? `<a href="${esc(safeSourceUrl(primaryAsset.origin_url))}" target="_blank" rel="noopener noreferrer">${primaryAsset.local_reference ? '查看来源' : '查看原图与许可'}</a>` : ''}</details>`
    : "";
  pane.innerHTML = `
    <div class="detail-card">
      <div class="back-row"><button class="btn sm" onclick="backFromDetail()">← 返回</button>${mapLevel==='loop' && explore.back?.tab==='loops' && loopPoints().some(s=>s.id===d.id) ? loopPick(d,true) : pickSpot(d.id,d.name,true)}</div>
      <div class="detail-head">
        <div>
          <h2>${esc(d.name)}
            ${d.grade ? `<span class="grade-tag">${esc(d.grade)}</span>` : ""}
            ${commercialBadge(d.commercial)}
            <span class="rating">${stars(d.poi_rating)} ${d.poi_rating || ""}</span></h2>
          <div class="detail-meta">${esc(d.city_name)} · ${esc(d.address || "")} · ${(d.tags || []).join(" / ")}
            ${d.price != null ? ` · <b>${priceText(d.price)}</b>` : ""}</div>
          ${factSourcesHtml(d.fact_sources)}
        </div>
      </div>
      ${d.curated_review && !d.images?.length ? '' : imgHtml}
      ${imageMeta}
      ${d.curated_review ? curatedReviewHtml(d.curated_review) : d.summary ? summaryHtml(d.summary) : `
        <div class="panel-box"><h4>暂无 AI 口碑分析</h4>
          <div style="font-size:12px;color:var(--muted);margin-bottom:8px">
            暂无可用评价证据；你可以提交匿名体验，或由管理员导入已授权资料后生成口碑卡。</div>
          <button class="btn primary sm" id="analyze-btn" onclick="reAnalyze(${d.id})">开始 AI 分析</button>
        </div>`}
      ${altHtml(d)}
      ${!d.curated_review && d.notes && d.notes.length ? evidenceHtml(d.notes) : ""}
      <details class="review-details"><summary>补充我的体验</summary>${reviewFormHtml(d.id)}</details>
      ${operatorImportHtml(d.id)}
      <div style="margin-top:10px">

        ${!d.curated_review && d.summary ? `<button class="btn" style="margin-left:8px" onclick="reAnalyze(${d.id})">↻ 重新 AI 分析</button>` : ""}
      </div>
    </div>`;
}

async function submitReview(spotId) {
  const content = $("#review-content")?.value.trim();
  const title = $("#review-title")?.value.trim() || "";
  const noteType = $("#review-type")?.value || "";
  if (!content || content.length < 5) return flash("请至少写 5 个字的具体体验");
  try {
    await api(`/api/spots/${spotId}/reviews`, {
      method: "POST", body: JSON.stringify({ content, title, note_type: noteType }),
    });
    state.detail = await api(`/api/spots/${spotId}`);
    renderDetail();
    const sp = state.currentSpots.find((item) => item.id === spotId);
    if (sp) sp.has_summary = !!state.detail.summary;
    flash("已匿名收录，并已更新口碑聚合");
  } catch (e) {
    flash(e.message.includes("409") ? "这条评价已提交过" : "提交失败，请稍后再试");
  }
}

async function submitOperatorImport(spotId) {
  const source = $("#operator-source")?.value || "xhs";
  const sourceUrl = $("#operator-url")?.value.trim();
  const title = $("#operator-title")?.value.trim() || "";
  const content = $("#operator-content")?.value.trim();
  const rightsConfirmed = !!$("#operator-rights")?.checked;
  if (!sourceUrl || !content || !rightsConfirmed) return flash("请填写来源链接、内容并确认授权");
  try {
    await api("/api/admin/review-import", { method: "POST", body: JSON.stringify({
      spot_id: spotId, source, source_url: sourceUrl, title, content,
      rights_confirmed: rightsConfirmed,
    }) });
    state.detail = await api(`/api/spots/${spotId}`);
    renderDetail();
    flash("已导入，并已更新口碑卡");
  } catch (e) {
    flash(e.message.includes("409") ? "该内容已经导入过" : "导入失败：请确认本机服务与授权信息");
  }
}

async function reAnalyze(spotId) {
  const btn = $("#analyze-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "AI 分析中...";
  }
  try {
    const card = await api(`/api/spots/${spotId}/summarize`, { method: "POST" });
    state.detail.summary = card;
    state.detail.notes = state.detail.notes || [];
    renderDetail();
    // 同步景区列表的已分析标记
    const sp = state.currentSpots.find((x) => x.id === spotId);
    if (sp) sp.has_summary = true;
  } catch (e) {
    flash("分析失败: " + e.message);
    if (btn) { btn.disabled = false; btn.textContent = "开始 AI 分析"; }
  }
}

// ---------- 环线 ----------

async function generateLoopPlan() {
  if (state.workbench?.storageError) return flash('请先保存当前草稿');
  const draft = loopDraft;
  if (!draft || draft.ids.length<2) return flash('请至少选择两站');
  if (!draft.ids.includes(draft.first)) return flash('请选择环线起点');
  const body = loopBody(draft);
  const snapshot = JSON.stringify(body);
  try {
    const result = await api('/api/plans/roadtrip',{method:'POST',body:JSON.stringify(body)});
    const first = draft.loop.spots.find(s=>s.id===body.first_spot_id).name;
    const matches = result.length && result.every(({plan:{route}})=>{
      const start = body.start_city ? route[0]?.to : route[0]?.from;
      const end = route.at(body.start_city ? -2 : -1);
      return start===first && end?.closing && end.to===first &&
        (!body.start_city || (route[0].connector==='outbound' && route.at(-1).connector==='inbound' && route.at(-1).from===first));
    });
    if (!matches) throw Error('环线起点未生效，请重启本地服务后重新生成');
    const plans = result.map(r=>({...withRailCities(r.plan,body.start_city),loop_name:draft.loop.name}));
    const current = state.tab==='loops' && draft===loopDraft && JSON.stringify(loopBody(draft))===snapshot;
    finishPlanning(null,draft.loop.name,plans,current);
  } catch(e) {flash(e.message);}
}

// ---------- 购物车 ----------
let cartRead=0;
async function loadCart() {
  const seq=++cartRead;
  const cart = await api("/api/cart");
  if (seq!==cartRead) return;
  if (cart.map(it => it.spot_id).join(',') !== state.cart.map(it => it.spot_id).join(',')) {
    if (state.cityRec) state.cityDays = {};
    state.cityRec = null;
  }
  const remaining = new Set(cart.map(it=>it.city_name));
  state.cityOrder=state.cityOrder.filter(c=>remaining.has(c));
  for (const key of Object.keys(state.cityRail)) {
    const [from,to]=JSON.parse(key);
    if (!remaining.has(to) || (!remaining.has(from) && from!==state.cityStartCity.trim())) delete state.cityRail[key];
  }
  for (const city of Object.keys(state.cityDays)) {
    if (!remaining.has(city)) delete state.cityDays[city];
  }
  state.cart = cart;
  $("#cart-count").textContent = state.cart.length;
  updateSelection();
  // 若用户正停留在省级城市页，购物车变化应同步增删地图亮点。
  if (chart && mapLevel === "province" && !pendingPicks.size) renderProvinceSpots();
  // 加入后立刻切到清单时，网络响应可能晚于切换动作；此时主动重绘，
  // 避免出现“角标已是 1、清单正文仍为空”的瞬时不同步。
  if ($("#tab-cart")?.classList.contains("active")) renderCart();
}

async function addToCart(spotId) {
  await api(`/api/cart/${spotId}`, { method: "POST" });
  await loadCart();
  flash("已加入清单 ✓");
}

async function clearCart() {
  await api("/api/cart", { method: "DELETE" });
  await loadCart();
  renderCart();
  flash("清单已清空");
}

async function removeFromCart(spotId) {
  await api(`/api/cart/${spotId}`, { method: "DELETE" });
  await loadCart();
  renderCart();
}

// 清单生成模式:city=单城市 / roadtrip=自驾多城
let planMode = "city";

function setPlanMode(m) {
  if (m === 'roadtrip' && !state.roadStartCity && !state.roadStartEdited) state.roadStartCity = state.cityStartCity;
  if (m === 'city' && !state.cityStartCity && !state.cityStartEdited) state.cityStartCity = state.roadStartCity;
  planMode = m;
  renderCart();
}

// City order, day allocation and rail tickets share the same ordered legs.
function cityChain() {
  const cities=[...new Set(state.cart.map(s=>s.city_name))];
  const start=state.cityStartCity.trim();
  const order=[...new Set([...(state.cityRec?.order || state.cityOrder || []),...cities])].filter(c=>cities.includes(c));
  if (order.includes(start)) order.unshift(...order.splice(order.indexOf(start),1));
  const days=Object.fromEntries(order.map(c=>[c,state.cityDays[c] || 1]));
  const allocated=Object.values(days).reduce((n,d)=>n+d,0);
  const auto=order.filter(c=>!state.cityDays[c]);
  for(let i=0; i<state.planDays-allocated && auto.length; i++) days[auto[i%auto.length]]++;
  const legs=[];
  let day=1;
  for(const [i,city] of order.entries()){
    const from=i ? order[i-1] : start;
    if (from && from!==city) {
      const date=state.startDate?travelDate(state.startDate,day-1):'';
      const key=JSON.stringify([from,city]);
      const train=state.cityRail?.[key];
      legs.push({from, to:city, key, day, date, train, stale:!!train && train.date!==date});
    }
    day+=days[city];
  }
  return {order,days,legs,allocated};
}
function travelDate(date,offset) {
  return new Date(Date.parse(date+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
}
function reorderCity(i,dir) {
  const {order}=cityChain();
  if (!order[i+dir] || [order[i],order[i+dir]].includes(state.cityStartCity.trim())) return;
  [order[i],order[i+dir]]=[order[i+dir],order[i]];
  state.cityOrder=order;
  state.cityRec=null;
  renderCart();
}
function removeCityRail(i) {
  const leg=cityChain().legs[i];
  if (leg) delete state.cityRail[leg.key];
  renderCart();
}
function chooseCityRail(i) {
  const leg=cityChain().legs[i];
  if (!leg) return;
  TravelRail.open({segment:leg,onSelect:journey=>{
    if (journey.date!==leg.date && leg.date) throw Error('日期应为 '+leg.date);
    if (journey.fromCity!==leg.from || journey.toCity!==leg.to) throw Error('请选择 '+leg.from+' → '+leg.to+' 的车次');
    if (journey.legs[0].departure<60) throw Error('请选 01:00 后发车的班次');
    if (journey.legs[0].departure>=1440) throw Error('请选当天出发的班次');
    if (!state.startDate) state.startDate=travelDate(journey.date,1-leg.day);
    state.cityRail ||= {};
    state.cityRail[leg.key]=journey;
    renderCart();
  }});
}
function previewCityChain(chain) {
  if (!chart) return;
  const order = chain.order.length>1 && planMode==='city' ? chain.order : [];
  if (!order.length) {
    if (mapLevel==='route' && currentRoutePlan?.preview) renderChinaMap();
    return;
  }
  const points=order.map(name=>state.cities.find(c=>c.name===name));
  if (points.some(p=>!p || !Number.isFinite(p.lng) || !Number.isFinite(p.lat))) return;
  const name=order.join(' → ');
  if (mapLevel==='route' && currentRoutePlan?.preview && currentRoutePlan.name===name) return;
  const route=points.slice(1).map((p,i)=>({
    from:points[i].name, from_lng:points[i].lng, from_lat:points[i].lat,
    to:p.name, to_lng:p.lng, to_lat:p.lat
  }));
  drawRouteOnMap({name,route,preview:true});
}

function chainHtml(chain) {
  const {legs,order,allocated,days}=chain;
  if(order.length<2) return '';
  return `<section class="city-chain">
    <div class="chain-head"><b>城市串联</b><label>首日 <input aria-label="旅行首日" type="date" value="${esc(state.startDate)}" onchange="state.startDate=this.value;renderCart()"></label></div>
    ${allocated<state.planDays && order.every(c=>state.cityDays[c])?`<p>剩余 ${state.planDays-allocated} 天</p>`:''}
    ${allocated>state.planDays?`<p>至少需要 ${allocated} 天</p>`:''}
    ${order.map((city,i)=>{
      const j=legs.findIndex(l=>l.to===city);
      const leg=legs[j], train=leg?.train;
      const locked=order[0]===state.cityStartCity.trim();
      const move=dir=>`<button aria-label="${dir<0?'上移':'下移'}${esc(city)}" onclick="reorderCity(${i},${dir})" ${!order[i+dir] || (locked && (i===0 || i+dir===0))?'disabled':''}>${dir<0?'↑':'↓'}</button>`;
      return `${leg?`<div class="chain-leg">
        <button onclick="chooseCityRail(${j})">${icon('train')}<span>第 ${leg.day} 天 · ${esc(leg.date||leg.from+' → '+city)}
        ${train?`<small>${esc(train.from)} → ${esc(train.to)} · ${esc(train.legs.map(l=>l.train).join('/'))}</small>`:''}</span>
        <b>${leg.stale?'日期已变':train?'换车次':'选车次'}</b></button>
        ${train?`<button aria-label="移除车次" onclick="removeCityRail(${j})">×</button>`:''}
      </div>`:''}
      <div class="chain-node"><i>${i+1}</i><b>${esc(city)}</b><select aria-label="${esc(city)}天数" data-city="${esc(city)}" onchange="setCityDays(this.dataset.city,this.value)">
        <option value="0">自动 · ${days[city]} 天</option>${Array.from({length:state.planDays},(_,n)=>`<option value="${n+1}" ${state.cityDays[city]===n+1?'selected':''}>${n+1} 天</option>`).join('')}</select>${move(-1)}${move(1)}</div>`;
    }).join('')}</section>`;
}

function setCityDays(city, days) {
  state.cityOrder=cityChain().order;
  state.cityRec = null;
  state.cityDays[city] = Number(days);
  const rec = $('#city-rec');
  if (rec) rec.innerHTML = '';
  if (state.tab==='cart') renderCart();
}

function refreshCityChain() {
  const chain=cityChain();
  const section=$('.city-chain');
  if(section) section.outerHTML=chainHtml(chain);
  previewCityChain(chain);
}
function cityPlanWorkspaceHtml() {
  return `<input id="plan-start" list="city-list" value="${esc(state.cityStartCity)}" placeholder="选填" oninput="state.cityStartEdited=true;state.cityStartCity=this.value;state.cityRec=null;$('#city-rec').innerHTML=''" onchange="refreshCityChain()">`;
}

function renderCart() {
  const pane = $('#tab-cart');
  if (!state.cart.length) {
    previewCityChain({order:[]});
    pane.innerHTML = '<div class="empty-state"><h2>还没有想去的地点</h2><p>点景点旁的加号，把它放进清单。</p><button class="btn primary" onclick="browseCities()">探索目的地 →</button></div>';
    return;
  }
  const road = planMode === 'roadtrip';
  const groups = new Map();
  for (const it of state.cart) {
    if (!groups.has(it.city_name)) groups.set(it.city_name,[]);
    groups.get(it.city_name).push(it);
  }
  const options = (max,n) => Array.from({length:max},(_,i)=>`<option value="${i+1}" ${n===i+1?'selected':''}>${i+1}天</option>`).join('');
  const rec = state.cityRec;
  const chain=cityChain();
  previewCityChain(chain);
  pane.innerHTML = `<div class="section-title"><h2>行程设置</h2><button onclick="browseCities()">＋ 添加地点</button></div>
    <div class="trip-mode">
      <button aria-pressed="${!road}" onclick="setPlanMode('city')">城市游</button>
      <button aria-pressed="${road}" onclick="setPlanMode('roadtrip')">自驾游</button>
    </div>
    <div class="trip-fields">
      <label>出发地${road ? `<input id="start-city" list="city-list" placeholder="选填" value="${esc(state.roadStartCity)}" oninput="state.roadStartEdited=true;state.roadStartCity=this.value">` : cityPlanWorkspaceHtml()}</label>
      <datalist id="city-list">${state.cities.map(c=>`<option value="${esc(c.name)}">`).join('')}</datalist>
      <label>游玩天数<select id="days" onchange="syncPlanDays()">${options(30,state.planDays)}</select></label>
      <label>旅行风格<select id="style" onchange="state.planStyle=this.value">${['轻松','紧凑','亲子'].map(s=>`<option ${s===state.planStyle?'selected':''}>${s}</option>`).join('')}</select></label>
    </div>
    ${road ? `<label class="return-trip"><input type="checkbox" id="close-loop" ${state.closeLoop?'checked':''} onchange="state.closeLoop=this.checked"> 终点返回出发地</label>` :
    `<div class="city-tools">${groups.size>1?'<button onclick="getCityRecommend()">推荐顺序与天数</button>':''}${groups.size===1?'<button onclick="TravelRail.open()">查询铁路交通 →</button>':''}</div>
    <div id="city-rec">${rec?.warn?esc(rec.warn):''}</div>`}
    ${road?'':chainHtml(chain)}
    ${(road?[...groups]:chain.order.map(c=>[c,groups.get(c)])).map(([city,items])=>`<section class="cart-city">
      <div><h3>${esc(city)} <small>${items.length} 处</small></h3>
      ${!road && groups.size===1 && state.cityDays[city] ? `<select id="city-days-${esc(city)}" aria-label="${esc(city)}天数" onchange="setCityDays(this.id.slice(10),this.value)"><option value="0">自动分配</option>${options(state.planDays,state.cityDays[city])}</select>`:''}
      ${groups.size>1 ? `<button data-city="${esc(city)}" onclick="removeCityFromCart(this.dataset.city)">移除城市</button>`:''}</div>
      ${items.map(it=>`<div class="cart-stop"><button onclick="openSpot(${it.spot_id})">${esc(it.name)}</button><button aria-label="移除${esc(it.name)}" onclick="removeFromCart(${it.spot_id})">×</button></div>`).join('')}
    </section>`).join('')}
    <div class="generate-bar"><button class="btn" onclick="if(confirm('清空想去清单？'))clearCart()">清空</button>
    <button class="btn primary" onclick="${road?'generateRoadtrip':'generateCityTour'}()">生成${road?'自驾':'旅行'}方案 →</button></div>`;
}

function planningSnapshot() {
  return JSON.stringify([planMode,state.cart.map(it=>it.spot_id),state.planDays,state.planStyle,
    state.cityStartCity,state.roadStartCity,state.closeLoop,state.cityDays,state.cityOrder,state.startDate,state.cityRail,explore.request]);
}

function finishPlanning(snapshot, title, plans, current = state.tab==='cart' && snapshot===planningSnapshot()) {
  if (!current || state.workbench?.storageError) {
    state.pendingPlans = {title,plans};
    const progress = $('#planning-progress');
    progress.hidden = false;
    progress.innerHTML = '<button onclick="showPendingPlans()">上次提交的方案已生成，点击查看 →</button>';
    return;
  }
  renderPlans(title,plans);
  if (plans[0]?.route?.length) drawRouteOnMap(plans[0]);
}

function showPendingPlans() {
  if (!state.pendingPlans) return;
  if (state.workbench?.storageError) return flash('请先保存当前草稿，避免丢失编辑');
  const {title,plans} = state.pendingPlans;
  state.pendingPlans = null;
  $('#planning-progress').hidden = true;
  renderPlans(title,plans);
  if (plans[0]?.route?.length) drawRouteOnMap(plans[0]);
  else renderChinaMap();
}

async function generateCityTour() {
  const ids = state.cart.map((it) => it.spot_id);
  if (!ids.length) {
    flash("清单为空,请先加入想去的地方");
    return;
  }
  // 城市模式:每城天数可调;无闭环/出发点(那是自驾模式的)
  // 若已有推荐结果(state.cityRec),直接按推荐生成
  const rec = state.cityRec;
  const cityDays = rec ? rec.city_days : Object.fromEntries(Object.entries(state.cityDays)
    .filter(([city, days]) => days > 0 && state.cart.some(it => it.city_name === city)));
  const chain=cityChain();
  const multi=chain.order.length>1;
  if(multi && chain.order.every(c=>state.cityDays[c]) && chain.allocated<state.planDays) return flash('请分配剩余天数，或选择自动');
  if(multi && chain.allocated>state.planDays) return flash('请增加天数或减少城市');
  if(multi && chain.legs.some(l=>l.stale)) return flash('日期已变，请重选或移除车次');
  const booked=multi?chain.legs.filter(l=>l.train):[];
  const startCity = state.cityStartCity.trim();
  const days = state.planDays;
  const body = {
    spot_ids: ids,
    days,
    style: state.planStyle,
    close_loop: false,
    city_days: multi ? chain.days : Object.keys(cityDays).length ? cityDays : null,
    city_order: multi ? chain.order : null,
    start_date: multi && state.startDate || null,
    rail_transfers: booked.map(({from,to,train})=>({
      from_city:from,to_city:to,origin:train.from,destination:train.to,date:train.date,
      trains:train.legs.map(l=>l.train).join('/'),departure:train.legs[0].departure,arrival:train.legs.at(-1).arrival,
    })),
    start_city: startCity,
  };
  try {
    if (state.workbench?.storageError) return flash('请先保存当前草稿，避免丢失编辑');
    const snapshot = planningSnapshot();
    const destination = state.cart[0]?.city_name;
    const resp = await api("/api/plans/citytour", { method: "POST", body: JSON.stringify(body) });
    const plans = resp.map(r => {
      const plan=withRailCities(r.plan,startCity,destination);
      if (booked.length) {
        if (!plan.daily.some(day=>day.transfer && !day.transfer.estimated)) throw Error('请重新启动新版服务以同步铁路时间');
        plan.rail_journeys=booked.map(l=>l.train);
        for(const {day,train} of booked) for(const d of plan.daily.slice(day-1)) {
          if(!d.transfer || d.transfer.estimated || d.transfer.journeyId) break;
          if(d.day!==day && !d.transfer.summary.startsWith('接续前日')) break;
          d.transfer.journeyId=train.id;
        }
      }
      if (multi) plan.start_date=body.start_date;
      return plan;
    });
    finishPlanning(snapshot, "城市之旅", plans);
  } catch (e) {
    flash("生成失败: " + e.message);
  }
}


function syncPlanDays() {
  const value = Number($('#days')?.value);
  if (!Number.isInteger(value) || value < 1 || value > 30 || value === state.planDays) return;
  state.planDays = value;
  if (state.cityRec) {
    for (const city of Object.keys(state.cityDays)) state.cityDays[city] = 0;
    state.cityRec = null;
  }
  for (const city of Object.keys(state.cityDays)) {
    if (state.cityDays[city] > value) state.cityDays[city] = 0;
  }
  if ($('#tab-cart')?.classList.contains('active')) renderCart();
}

async function getCityRecommend() {
  const ids = state.cart.map((it) => it.spot_id);
  if (!ids.length) {
    flash("清单为空,先加入想去的地方");
    return;
  }
  const startCity = state.cityStartCity.trim();
  const total = state.planDays;
  const previous = JSON.stringify(state.cityDays);
  try {
    const rec = await api("/api/plans/cityplan-recommend", {
      method: "POST",
      body: JSON.stringify({ spot_ids: ids, total_days: total, start_city: startCity }),
    });
    if (ids.join() !== state.cart.map(it=>it.spot_id).join() || total !== state.planDays ||
        startCity !== state.cityStartCity.trim() || planMode !== 'city' || previous !== JSON.stringify(state.cityDays)) return;
    state.cityRec = rec;
    state.cityOrder=[...rec.order];
    state.cityDays = {...rec.city_days};
    renderCart();
  } catch (e) {
    flash("获取推荐失败: " + e.message);
  }
}

async function removeCityFromCart(cityName) {
  const items = state.cart.filter((it) => it.city_name === cityName);
  for (const it of items) {
    try {
      await api(`/api/cart/${it.spot_id}`, { method: "DELETE" });
    } catch (e) { /* 单项删除失败继续 */ }
  }
  await loadCart();
  delete state.cityDays[cityName];
  flash(`已移除 ${cityName} 的 ${items.length} 项`);
}

async function focusCity(cityId) {
  const city = state.cities.find((c) => c.id === cityId);
  if (!city) return;
  if (mapLevel !== "province" || currentProvince !== city.province) renderProvinceMap(city.province);
  await openCity(cityId);
}

function drawRoute(i) {
  if (lastPlans[i]) drawRouteOnMap(lastPlans[i]);
}

async function generateRoadtrip() {
  const ids = state.cart.map((it) => it.spot_id);
  if (ids.length < 2) {
    flash("自驾模式至少需要 2 个景区");
    return;
  }
  const closeLoop = state.closeLoop;
  const startCity = state.roadStartCity.trim();
  const body = {
    spot_ids: ids,
    days: state.planDays,
    style: state.planStyle,
    close_loop: closeLoop,
    start_city: startCity,
  };
  try {
    if (state.workbench?.storageError) return flash('请先保存当前草稿，避免丢失编辑');
    const snapshot = planningSnapshot();
    const destination = state.cart[0]?.city_name;
    const resp = await api("/api/plans/roadtrip", { method: "POST", body: JSON.stringify(body) });
    const plans = resp.map(r => withRailCities(r.plan, startCity, destination));
    finishPlanning(snapshot, "自驾路线", plans);
  } catch (e) {
    flash("生成失败: " + e.message);
  }
}

// ---------- 行程方案 ----------
async function generatePlans(cityName) {
  const items = state.cart.filter((it) => it.city_name === cityName);
  const city = state.cities.find((c) => c.name === cityName);
  if (!city) return;
  const body = {
    city_id: city.id,
    days: +$("#days").value,
    style: $("#style").value,
    spot_ids: items.map((it) => it.spot_id),
  };
  try {
    const resp = await api("/api/plans/generate", { method: "POST", body: JSON.stringify(body) });
    renderPlans(cityName, resp.map((r) => r.plan));
  } catch (e) {
    flash("生成失败: " + e.message);
  }
}

function renderPlans(cityName, plans) {
  window.TravelMode?.refresh();
  $("#tab-plans").scrollTop = 0;
  state.workbench = null;
  lastPlans = plans;
  const pane = $("#tab-plans");
  pane.innerHTML = `
    <div class="section-title"><h2>${esc(cityName)}</h2><small>${plans.length} 套方案</small></div>
    ${hasWorkbenchDraft() ? '<div class="workshop-resume"><span>你还有一份编辑草稿</span><button class="btn sm" onclick="restoreWorkbenchDraft()">继续编辑 →</button></div>' : ''}
    ${plans.map((p, i) => `
      <div class="plan-card">
        <h4><span class="plan-number">${String(i+1).padStart(2,0)}</span>${esc(p.name.replace(/^[ABC]\s*\|\s*/, ""))}</h4>
        <div class="summary">${esc(String(p.summary || '').split(/\s*\|\s*每日[:：]/)[0])}</div>
        <div class="plan-origin ${p.generation?.state === 'fallback' ? 'failed' : ''}">${esc(p.generation?.message || p.source || '本地规划')}</div>
        ${p.unscheduled?.length ? `<details class="plan-origin failed"><summary>${p.route_incomplete && p.required_days ? '全程预计需 '+p.required_days+' 天' : p.unscheduled.length+' 项未排入'} · 查看备选</summary>${p.unscheduled.map(it => `<div>${esc(it.spot)} — ${esc(it.why)}</div>`).join('')}</details>` : ''}
        <div class="plan-actions"><button class="btn sm accent" onclick="openPlanWorkbench(${i})">编辑方案 →</button><button class="btn sm" onclick="openPlanWorkbench(${i});TravelRail.open({scope:'workbench'})">选择铁路</button></div>
        <details class="plan-preview"><summary>查看每日安排与原建议</summary>
        ${p.route && p.route.length ? `
          <div class="route-strip">${p.route.map((l) => {
            const tr = l.transport || {};
            const trTxt = tr.recommend ? ` · ${tr.recommend}` : "";
            return `<div><span>${esc(l.from_city)} <b>${esc(l.from)}</b></span> → <span><b>${esc(l.to)}</b> <em>${l.km}km/${l.hours}h</em></span>
              <div class="route-tr">${p.planning_mode === 'roadtrip' ? '🚗' : '↔'} ${esc(p.planning_mode === 'roadtrip' ? tr.driving || '自驾（估算）' : tr.rail || '城际交通需核实')}${trTxt}</div></div>`;
          }).join("")}</div>
          <button class="btn sm primary" onclick="drawRoute(${i})">查看路线</button>` : ""}
        ${(p.daily || []).map((day) => `
          <div class="day-block">
            <div class="day-title">第 ${day.day} 天 ${esc(day.city_name)}</div>
            ${day.transfer && !day.transfer.estimated ? `<div class="day-connection">${esc(day.transfer.summary)} · ${esc(day.transfer.detail)}</div>` : ""}${day.note ? `<div class="day-note">${esc(day.note)}</div>` : ""}
            ${(day.items || []).map((it) =>
              `<div class="item">${it.time ? `<span class="time-chip">${esc(it.time)}</span> ` : ""}${esc(it.spot)} <span class="why">— ${esc(it.why)}</span>
                ${it.time_reason ? `<br/><span class="time-note">${esc(it.time_reason)}</span>` : ""}</div>`).join("")}
            ${day.next_transport ? `
              <div class="stay-line tr">次日转场参考 <b>${esc(day.next_transport.to)}</b>:
                ${esc(day.next_transport.rail || `自驾 ${day.next_transport.km}km`)} · 建议:${esc(day.next_transport.recommend || "高铁")}</div>` : ""}
            ${day.stay ? `
              <div class="stay-line">住: <b>${esc(day.stay.area_label || day.stay.town)}</b> · ${esc(day.stay.price)} · 距当日终点 ${day.stay.km_from_last}km
                <br/><span class="stay-note">${esc(day.stay.fit_note || day.stay.note)}</span></div>` : ""}
            ${day.foods && day.foods.dishes && day.foods.dishes.length ? `
              <div class="day-food">必吃: ${day.foods.dishes.map((d) => `${esc(d.name)} ¥${d.price_low || ""}-${d.price_high || ""}`).join("、")}
              ${day.foods.streets && day.foods.streets.length ? `<br/>美食街: ${day.foods.streets.map((s) => esc(s.name)).join("、")}` : ""}</div>` : ""}
          </div>`).join("")}
        ${(p.tips || []).length ? `<div class="tips"><b>提示</b><br/>${p.tips.map((t) => esc(t)).join("<br/>")}</div>` : ""}
        </details>
      </div>`).join("")}
    <div style="text-align:center;margin-top:6px">
      <button class="btn sm" onclick="${plans[0]?.loop_name ? 'selectLoop('+state.loopsCache.findIndex(l=>l.name===plans[0].loop_name)+')' : "goPlanning('cart')"}">← ${plans[0]?.loop_name?'返回环线':'返回清单'}</button>
    </div>`;
  switchTab("plans");
}

function clonePlan(plan) { return JSON.parse(JSON.stringify(plan)); }

function normalizedWorkbenchDays(plan) {
  plan.daily = Array.isArray(plan.daily) ? plan.daily : [];
  plan.daily.forEach((day, i) => {
    day.day = i + 1;
    day.items = Array.isArray(day.items) ? day.items : [];
  });
}

function openPlanWorkbench(index) {
  const plan = lastPlans[index];
  if (!plan || !Array.isArray(plan.daily)) return flash("这套方案暂时没有可编辑的每日安排");
  beginWorkbench(plan, index);
}

function closePlanWorkbench() {
  persistWorkbenchDraft();
  state.workbench = null;
  if (lastPlans.length) renderPlans("已生成", lastPlans);
  else { renderSavedPlanLibrary(); switchTab("plans"); }
}


function savedWorkbenchPlans() {
  try {
    const value = JSON.parse(localStorage.getItem(WORKBENCH_STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value : [];
  } catch (_) { return []; }
}

function finalPlan() {
  try {
    const plan = JSON.parse(localStorage.getItem(FINAL_PLAN_STORAGE_KEY) || "null");
    return plan && typeof plan === "object" ? plan : null;
  } catch (_) { return null; }
}


function openFinalPlanWorkbench() {
  const plan = finalPlan();
  if (!plan) return flash("还没有最终行程");
  beginWorkbench(withRailCities(plan), null);
}

function renderTrip() {
  const pane = $("#tab-trip");
  pane.scrollTop = 0;
  const plan = finalPlan();
  if (chart) {
    if (plan?.route?.length && !plan.workshop_changed) drawRouteOnMap(plan);
    else renderChinaMap();
  }
  if (!plan) {
    pane.innerHTML = `<div class="empty-hint">还没有确认的行程。<br><button class="btn primary" onclick="goPlanning('cart')">去规划行程 →</button></div>${window.TravelRail?.section() || ''}`;
    return;
  }
  normalizedWorkbenchDays(plan);
  pane.innerHTML = `
    <div class="final-trip-head"><div><div class="eyebrow">已确认 · ${plan.daily.length} 天</div><h3>${esc(plan.name || "我的行程")}</h3><p>${esc(String(plan.summary || "").split(/\s*\|\s*每日[:：]/)[0])}</p></div>
      <div class="workbench-head-actions"><button class="btn sm" onclick="openFinalPlanWorkbench()">继续编辑</button><button class="btn sm primary" onclick="exportFinalPlanPdf()">导出 PDF</button>${plan.route?.length ? '<button class="btn sm" onclick="drawRouteOnMap(finalPlan())">查看路线</button>' : ""}<button class="workshop-text-btn" onclick="printFinalPlan()">打印</button></div></div>

    ${window.TravelRail?.section(plan, 'final') || ''}
    ${plan.workshop_changed ? '<div class="workshop-review-note">安排已手动调整，原路线、住宿与交通推算不再作为当前结果，请出发前核实。</div>' : ''}
    ${(plan.daily || []).map((day) => `<section class="final-day"><div class="workbench-day-title">第 ${day.day} 天 ${esc(day.city_name)}</div>${window.TravelRail?.dayHtml?.(plan,day.day)||''}${day.transfer && !day.transfer.estimated ? `<div class="day-connection">${esc(day.transfer.summary)} · ${esc(day.transfer.detail)}</div>` : ""}${day.note ? `<div class="day-note">${esc(day.note)}</div>` : ""}
      ${(day.items || []).length ? day.items.map((item) => `<div class="item">${item.time ? `<span class="time-chip">${esc(item.time)}</span> ` : ""}${esc(item.spot)}${item.why ? ` <span class="why">— ${esc(item.why)}</span>` : ""}</div>`).join("") : '<div class="workbench-empty">当天未安排景点</div>'}
      ${day.next_transport ? `<div class="stay-line tr">次日去${esc(day.next_transport.to)} · ${esc(day.next_transport.rail || day.next_transport.recommend || "需核实交通")}</div>` : ""}
      ${day.stay ? `<div class="stay-line">住：<b>${esc(day.stay.area_label || day.stay.town)}</b> · ${esc(day.stay.price || "")}</div>` : ""}
      ${day.foods?.dishes?.length ? `<div class="day-food">必吃：${day.foods.dishes.map((dish) => esc(dish.name)).join("、")}</div>` : ""}
    </section>`).join("")}
    ${(plan.tips || []).length ? `<div class="tips"><b>出行提醒</b><br>${plan.tips.map((tip) => esc(tip)).join("<br>")}</div>` : ""}`;
}


function openSavedPlanWorkbench(index) {
  const saved = savedWorkbenchPlans()[index];
  if (!saved?.plan) return flash("本机方案不存在或已损坏");
  beginWorkbench(withRailCities(saved.plan), null);
}

function renderSavedPlanLibrary() {
  const saved = savedWorkbenchPlans();
  const pane = $("#tab-plans");
  const draftBanner = hasWorkbenchDraft() ? '<div class="workshop-resume"><span>上次的编辑草稿已保留</span><button class="btn sm" onclick="restoreWorkbenchDraft()">继续编辑 →</button></div>' : '';
  pane.innerHTML = draftBanner + (saved.length ? `
    <h3 style="margin-bottom:8px">本机保存的行程</h3>
    <div class="summary" style="margin-bottom:10px">保存在当前浏览器。</div>
    ${saved.map((entry, index) => `<div class="plan-card"><h4>${esc(entry.plan?.name || "未命名行程")}</h4><div class="summary">${esc(entry.plan?.summary || "")}</div><div class="summary">保存时间：${new Date(entry.saved_at).toLocaleString()}</div><button class="btn sm accent" onclick="openSavedPlanWorkbench(${index})">打开工作台</button></div>`).join("")}`
    : '<div class="empty-hint">先生成一套行程方案，再进入行程工作坊。</div>');
}


// ---------- 事件绑定 ----------
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
document.querySelectorAll('.tabs button[data-tab]').forEach(b => {
  b.addEventListener('click', () => {
    if (b.dataset.tab === 'cities') return browseCities();
    if (b.dataset.tab === 'cart') return goPlanning('cart');
    renderTrip();
    switchTab('trip');
  });
});

setupPwa();
init();
