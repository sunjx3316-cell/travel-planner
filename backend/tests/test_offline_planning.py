import pytest
from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.routers.plans import _compose_city_days

client = TestClient(app)


def ids_for(*pairs):
    cities = {c["name"]: c["id"] for c in client.get('/api/cities').json()}
    return [next(s['id'] for s in client.get(f'/api/cities/{cities[city]}/spots').json() if s['name'] == name)
            for city, name in pairs]


def test_city_open_route_never_forces_return_and_respects_days():
    ids = ids_for(('桂林', '漓江风景名胜区'), ('桂林', '象鼻山'), ('南宁', '广西壮族自治区博物馆'))
    response = client.post('/api/plans/citytour', json={'spot_ids': ids, 'days': 3, 'start_city': '桂林', 'close_loop': False})
    assert response.status_code == 200
    for entry in response.json():
        plan = entry['plan']
        assert len(plan['daily']) == 3
        assert not any(leg.get('closing') for leg in plan['route'])
        assert not any('返程' in day.get('note', '') for day in plan['daily'])
        assert plan['generation']['state'] == 'local'


def test_city_days_constraints_and_missing_city_default():
    ids = ids_for(('北京', '恭王府'), ('西安', '陕西历史博物馆'))
    assert client.post('/api/plans/citytour', json={'spot_ids': ids, 'days': 1}).status_code == 400
    assert client.post('/api/plans/cityplan-recommend', json={'spot_ids': ids, 'total_days': 1}).status_code == 400
    for mapping in ({'北京': 3, '西安': 3}, {'北京': -1}, {'北京': 31}):
        assert client.post('/api/plans/citytour', json={'spot_ids': ids, 'days': 3, 'city_days': mapping}).status_code == 400
    r = client.post('/api/plans/citytour', json={'spot_ids': ids, 'days': 4, 'city_days': {'北京': 2}})
    assert r.status_code == 200
    assert all(len(p['plan']['daily']) == 4 for p in r.json())


def test_arrival_reorders_full_day_excursion():
    ids = ids_for(('兰州', '甘肃省博物馆'), ('西安', '秦始皇兵马俑博物馆'), ('西安', '陕西历史博物馆'))
    r = client.post('/api/plans/citytour', json={'spot_ids': ids, 'days': 3, 'start_city': '兰州', 'city_days': {'兰州': 1, '西安': 2}})
    plan = r.json()[0]['plan']
    xa = [day for day in plan['daily'] if '西安' in day['title']]
    assert not any(it.get('time') == '全天' for it in xa[0]['items'])
    assert any(it['spot'] == '秦始皇兵马俑博物馆' for it in xa[1]['items'])


def test_rest_insertion_never_exceeds_requested_days():
    spots = [{'id': i, 'name': f'测试公园{i}', 'lng': 110 + i * .01, 'lat': 30,
              'tags': ['公园'], 'rating': 4.5, 'commercial': None} for i in range(5)]
    chunks, overflow, rest = _compose_city_days(spots, 6, (110, 30), 'C')
    assert len(chunks) == len(rest) == 6
    assert not overflow
    assert sum(len(chunk) for chunk in chunks) == 5


def test_remote_night_market_not_added_to_full_day():
    big = {'id': 1, 'name': '测试乐园', 'lng': 110, 'lat': 30, 'tags': [], 'rating': 4.5}
    night = {'id': 2, 'name': '测试夜市', 'lng': 110.2, 'lat': 30, 'tags': [], 'rating': 4.5}
    chunks, overflow, _ = _compose_city_days([big, night], 1, (110, 30))
    assert chunks == [[big]]
    assert night in overflow


@pytest.mark.parametrize('style,cap,budget', [('轻松', 5, 7.5), ('紧凑', 6, 9), ('亲子', 4.5, 7)])
def test_gannan_loop_budget_all_spots_accounted_for(style, cap, budget, monkeypatch):
    monkeypatch.setattr('backend.ai.llm.requests.post', lambda *a, **k: pytest.fail('No AI in local mode'))
    loop = next(lp for lp in client.get('/api/loops').json() if lp['name'] == '甘南环线')
    ids = [s['id'] for s in loop['spots']]
    r = client.post('/api/plans/roadtrip', json={'spot_ids': ids, 'days': 7, 'style': style, 'start_city': '兰州'})
    assert r.status_code == 200
    for record in r.json():
        p = record['plan']
        assert len(p['daily']) == 7
        assert p['required_days'] >= 1
        assert all(day['driving_hours'] <= cap + .01 and day['activity_hours'] <= budget + .01 for day in p['daily'])
        items = [it for day in p['daily'] for it in day['items']] + p['unscheduled']
        assert {it['spot_id'] for it in items if 'spot_id' in it} == set(ids)
        assert len([it for it in items if 'spot_id' in it]) == len(ids)
        if p['route'][-1]['km'] > 1 and p['route_incomplete']:
            assert any(it['spot'].startswith('返程：') for it in items)
        assert all('rail' not in leg['transport'] for leg in p['route'])
    assert r.json()[1]['plan']['route_incomplete'] is False


def test_few_spots_many_days_keeps_requested_length():
    ids = ids_for(('北京', '恭王府'), ('北京', '故宫博物院'))
    r = client.post('/api/plans/roadtrip', json={'spot_ids': ids, 'days': 8, 'close_loop': False})
    assert r.status_code == 200
    assert all(len(p['plan']['daily']) == 8 for p in r.json())


def test_failed_ai_returns_three_local_plans(ai_config, monkeypatch):
    import requests
    ai_config.update(mode='ai', api_key='fake-key')
    def fail(*args, **kwargs): raise requests.Timeout('redact this')
    monkeypatch.setattr('backend.ai.llm.requests.post', fail)
    ids = ids_for(('北京', '恭王府'), ('北京', '故宫博物院'))
    for endpoint in ('citytour', 'roadtrip'):
        r = client.post('/api/plans/' + endpoint, json={'spot_ids': ids, 'days': 3})
        assert r.status_code == 200 and len(r.json()) == 3
        assert all(p['plan']['generation']['state'] == 'fallback' for p in r.json())
        assert all('超时' in p['plan']['generation']['message'] for p in r.json())

@pytest.mark.parametrize('start,closed', [('', True), ('兰州', False)])
def test_original_roadtrip_ignores_map_selection_order(start, closed):
    loop = next(lp for lp in client.get('/api/loops').json() if lp['name'] == '甘南环线')
    ids = [loop['spots'][i]['id'] for i in (4, 0, 2, 8, 5)]
    body = {'spot_ids': ids, 'start_city': start, 'close_loop': closed, 'days': 6}
    standard = client.post('/api/plans/roadtrip', json=body)
    assert standard.status_code == 200
    plans = standard.json()
    assert len(plans) == 3
    # A cached UI might still send the obsolete flag. It must not override any route.
    shuffled = {**body, 'spot_ids': ids[::-1], 'keep_order': True}
    response = client.post('/api/plans/roadtrip', json=shuffled)
    assert response.status_code == 200
    assert [r['plan']['route'] for r in response.json()] == [r['plan']['route'] for r in plans]
    route = plans[0]['plan']['route']
    assert bool(route[-1].get('closing')) == closed
    if start:
        assert route[0]['from_city'] == start


@pytest.mark.parametrize("home,closed", [("西安", True), ("", True), ("兰州", False)])
def test_loop_keeps_home_and_first_attraction_separate(home, closed):
    loop = next(lp for lp in client.get("/api/loops").json() if lp["name"] == "甘南环线")
    stops = loop["spots"][:6]
    first = stops[3]
    data = {"spot_ids": [s["id"] for s in stops], "start_city": home,
            "first_spot_id": first["id"], "close_loop": closed, "days": 3}
    response = client.post("/api/plans/roadtrip", json=data)
    assert response.status_code == 200
    for row in response.json():
        route = row["plan"]["route"]
        if home:
            assert route[0]["from_city"] == home
            assert route[0]["to"] == first["name"]
        elif route:
            assert route[0]["from"] == first["name"]
        if closed and route:
            assert route[-1]["to"] == route[0]["from"]
            closing = route[-2] if home else route[-1]
            assert closing["closing"] and closing["to"] == first["name"]
            if home:
                assert route[-1]["from"] == first["name"]
                visits = [i for d in row["plan"]["daily"] for i in d["items"]] + row["plan"]["unscheduled"]
                assert sum(i.get("spot_id")==first["id"] for i in visits)==1
                assert any(i.get("drive_from") == first["name"] and i.get("drive_to") == "出发地·"+home for i in visits)
    assert client.post("/api/plans/roadtrip", json={**data, "first_spot_id": -99}).status_code == 400


def test_zhongshan_loop_splits_long_access_drive_without_restarting_from_home():
    spots = next(lp for lp in client.get('/api/loops').json() if lp['name'] == '甘南环线')['spots']
    ids = {s['name']: s['id'] for s in spots}
    bridge = '兰州黄河铁桥(中山桥)'
    names = ['拉卜楞寺', '尕海湖', '郎木寺', '若尔盖花湖', '黄河九曲第一湾',
             '莲宝叶则', '阿万仓湿地', '玛曲黄河第一湾', '刘家峡水库', bridge]
    body = dict(spot_ids=[ids[n] for n in names], first_spot_id=ids[bridge],
                start_city='西安', days=7, style='轻松')
    response = client.post('/api/plans/roadtrip', json=body)
    assert response.status_code == 200
    for row in response.json():
        plan = row['plan']
        route = plan['route']
        assert route[0]['connector'] == 'outbound' and route[0]['to'] == bridge
        assert route[-2]['to'] == bridge and route[-2]['closing']
        assert route[-1]['connector'] == 'inbound' and route[-1]['from'] == bridge
        assert all(d['driving_hours'] <= 5 for d in plan['daily'])
        items = [i for d in plan['daily'] for i in d['items']] + plan['unscheduled']
        start = next(i for i, item in enumerate(items) if item.get('spot_id') == ids[bridge])
        drive = items[:start]
        assert len(drive) >= 2
        assert len(set(i['spot'] for i in drive)) == len(drive)
        assert '西安' in drive[0]['spot'] and '西安' not in drive[-1]['spot']
        assert bridge in drive[-1]['spot']
        assert sum(i['duration_h'] for i in drive) == pytest.approx(route[0]['hours'], abs=.15)


def test_ordered_city_transfers_use_train_and_station_buffers():
    cities = {c['name']: c['id'] for c in client.get('/api/cities').json()}
    order = ['昆明', '大理', '丽江']
    ids = [client.get(f"/api/cities/{cities[name]}/spots").json()[0]['id'] for name in reversed(order)]
    body = {'spot_ids': ids, 'start_city': '昆明', 'days': 6, 'city_order': order,
            'city_days': {c: 2 for c in order}, 'start_date': '2026-12-16',
            'rail_transfers': [{'from_city': '昆明', 'to_city': '大理', 'origin': '昆明南', 'destination': '大理',
                                'date': '2026-12-18', 'trains': 'D123', 'departure': 800, 'arrival': 990}]}
    resp = client.post('/api/plans/citytour', json=body)
    assert resp.status_code == 200, resp.text
    for row in resp.json():
        plan = row['plan']
        assert [l['to_city'] for l in plan['route']] == order[1:]
        assert '昆明南' in plan['daily'][2]['transfer']['summary']
        assert 'D123' in plan['daily'][1]['next_transport']['rail']
        assert plan['daily'][2]['transfer']['ready'] == 1035
        assert not any(it.get('time') in ('清晨', '上午', '全天', '下午', '傍晚') for it in plan['daily'][2]['items'])
        assert plan['daily'][4]['transfer']['estimated']
        assert not any(it.get('time') in ('清晨', '上午', '全天') for it in plan['daily'][4]['items'])
    body['rail_transfers'][0]['date'] = '2026-12-17'
    assert client.post('/api/plans/citytour', json=body).status_code == 400
    body['city_order'] = ['昆明','昆明','大理']
    assert client.post('/api/plans/citytour', json=body).status_code == 400
