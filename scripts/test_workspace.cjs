const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('frontend/index.html','utf8');
const elements = {};
const context = vm.createContext({document: {
  querySelector: key => elements[key] ??= {style:{}, classList:{contains:()=>false}},
  querySelectorAll: () => [],
}});
const run = code => vm.runInContext(code,context);
for (const name of ['explore','app']) {
  run(fs.readFileSync('frontend/js/'+name+'.js','utf8').split('// ---------- 事件绑定 ----------')[0]);
}
assert.equal(html.split('<nav class="tabs"')[1].split('</nav>')[0].match(/<button/g).length,4);
run(`state.cities=[{name:'西安',id:1,province:'陕西省'}];
  indexDiscovery([{id:5,city_id:1,name:'大雁塔',image:null}]);`);
assert.equal(run("searchPlaces(' 大 雁塔 ').spots[0].id"),5);
assert.equal(run("searchPlaces('陕西').cities[0].id"),1);
assert.equal(run("primaryTab('spots')"),'cities');
assert.equal(run("primaryTab('loops')"),'cities');
assert.equal(run("primaryTab('plans')"),'cart');
run(`state.cart=[{spot_id:5,city_name:'西安',name:'大雁塔'}]; state.cityStartCity='天津';
     state.cityRec={order:['西安'],city_days:{西安:3}};
     setCityDays('西安',2);`);
assert.equal(run('state.cityRec'),null);
assert.equal(run('state.cityDays["西安"]'),2);
assert.equal(run("railContext(null,{daily:[{items:[{city_name:'桂林'}]}]}).end"),'西安');
assert.equal(run("railContext(null,null).start"),'天津');
assert.equal(run("railContext({departure_city:'成都',daily:[{items:[{city_name:'大理'}]}]},null).end"),'大理');
run(`state.cart.push({spot_id:6,city_name:'大理'});
    state.cityRec={order:['大理','西安'],city_days:{'西安':1,'大理':2}};
    state.cityDays={...state.cityRec.city_days};
    $('#days').value='2';syncPlanDays('cart');`);
assert.equal(run('state.cityRec'),null);
assert.equal(run('Object.values(state.cityDays).some(Boolean)'),false);
assert.equal(run("railContext({departure_city:'天津',route:[{from:'出发地:天津',to_city:'昆明'}],daily:[],destination_city:'大理'},null).end"),'昆明');
console.log('Workspace search, navigation, day allocation and rail context passed.');
