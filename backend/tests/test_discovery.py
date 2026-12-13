import sqlite3

from fastapi.testclient import TestClient

from backend.app import db
from backend.app.main import app


def test_discovery_respects_local_media_and_keeps_unpictured_spots(tmp_path, monkeypatch):
    path = tmp_path / "travel.db"
    with db.get_conn() as source, sqlite3.connect(path) as clone:
        source.backup(clone)
    monkeypatch.setattr(db, "DB_PATH", path)
    with db.get_conn() as conn:
        first, second, third = [row[0] for row in conn.execute("SELECT id FROM spots LIMIT 3")]
        conn.execute("DELETE FROM spot_media WHERE spot_id IN (?,?,?)", (first, second, third))
        insert = """INSERT INTO spot_media (spot_id, storage_path, origin_url, provider,
                    license_note, rights_status, captured_at, created_at)
                    VALUES(?,?,'https://example.org',?,'test',?,'2026-10-01','2026-10-01')"""
        mid = conn.execute(insert, (first, 'private/web-photos/x.jpg', 'web_photo', 'pending')).lastrowid
        conn.execute(insert, (second, 'images/city.jpg', 'test', 'verified'))
    for peer in ('127.0.0.1', '192.168.1.8'):
        with TestClient(app, base_url="http://localhost", client=(peer, 1234)) as client:
            result = client.get('/api/discovery')
            assert result.status_code == 200
            assert 'no-store' in result.headers['cache-control']
            assert 'private/' not in result.text
            places = {spot['id']: spot for spot in result.json()}
            assert places[third]['image'] is None
            assert places[second]['image'] == 'images/city.jpg'
            if peer == '127.0.0.1':
                assert places[first]['image'] == f'/api/local-reference-images/{mid}'
            else:
                assert '/api/local-reference-images/' not in result.text


def test_loading_reference_photos_does_not_consume_cart_budget():
    from backend.app.main import InMemoryRateLimiter, _rate_policy

    limiter = InMemoryRateLimiter()
    image = _rate_policy("/api/local-reference-images/123")
    for _ in range(image[1]):
        assert limiter.allow("local", *image)[0]
    assert not limiter.allow("local", *image)[0]
    assert limiter.allow("local", *_rate_policy("/api/cart"))[0]
