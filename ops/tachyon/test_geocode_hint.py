"""Tests for the local geocoder proxy and its Cadastre pin hint."""

import contextlib
import http.client
import http.server
import io
import json
import sqlite3
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from unittest import mock

import geocode_hint as gh


STREET = {
    "type": "Feature",
    "geometry": {"type": "Point", "coordinates": [23.72563, 37.96083]},
    "properties": {
        "name": "Φωτομάρα",
        "osm_key": "highway",
        "type": "street",
        "city": "Αθήνα",
        "district": "2η Κοινότητα Αθηνών",
    },
}
HOUSE = {
    "type": "Feature",
    "geometry": {"type": "Point", "coordinates": [23.7404, 37.9759]},
    "properties": {
        "name": "Διονυσίου Αρεοπαγίτου 15",
        "street": "Διονυσίου Αρεοπαγίτου",
        "housenumber": "15",
        "type": "house",
        "city": "Αθήνα",
    },
}


class FakeTachyon(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    requests = []
    override = None
    extra_headers = {}
    connections = 0
    closed_connections = 0
    close_silently = False
    delay = 0.0
    delay_predicate = None

    def setup(self):
        FakeTachyon.connections += 1
        super().setup()

    def finish(self):
        FakeTachyon.closed_connections += 1
        super().finish()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        FakeTachyon.requests.append((parsed.path, params))
        q = params.get("q", [""])[0]
        layer = params.get("layer", [None])[0]
        if FakeTachyon.delay and (
            FakeTachyon.delay_predicate is None or FakeTachyon.delay_predicate(q, layer)
        ):
            time.sleep(FakeTachyon.delay)
        if FakeTachyon.override is not None:
            body = FakeTachyon.override(q, layer)
            if body == b"__truncated__":
                self.close_connection = True
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", "100")
                    self.end_headers()
                    self.wfile.write(b'{"features":')
                except ConnectionError:
                    pass
                return
        else:
            if layer == "address":
                features = [HOUSE] if q.startswith("Διονυσιου") else []
            elif q.startswith("Διονυσιου"):
                features = [{**STREET, "properties": {
                    **STREET["properties"], "name": "Διονυσίου Αρεοπαγίτου",
                }}]
            else:
                features = [STREET]
            body = json.dumps({"type": "FeatureCollection", "features": features}).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            for key, value in FakeTachyon.extra_headers.items():
                self.send_header(key, value)
            if FakeTachyon.close_silently:
                self.close_connection = True
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            self.close_connection = True

    def log_message(self, *_args):
        pass


def make_cadastre(path: Path) -> None:
    db = sqlite3.connect(path)
    db.executescript(
        """
        CREATE TABLE city(code TEXT PRIMARY KEY, label TEXT);
        CREATE TABLE point(street TEXT, num INTEGER, city TEXT, x INTEGER, y INTEGER);
        INSERT INTO city VALUES('4501', 'ΔΗΜΟΣ ΑΘΗΝΑΙΩΝ');
        INSERT INTO city VALUES('4502', 'ΔΗΜΟΣ ΠΕΡΙΣΤΕΡΙΟΥ');
        INSERT INTO city VALUES('5104', 'ΔΗΜΟΣ ΝΙΚΑΙΑΣ - ΑΓΙΟΥ ΙΩΑΝΝΗ ΡΕΝΤΗ');
        INSERT INTO point VALUES('ΦΩΤΟΜΑΡΑ', 56, '4501', 23726719, 37961782);
        INSERT INTO point VALUES('ΦΩΤΟΜΑΡΑ', 56, '4501', 23726593, 37961842);
        INSERT INTO point VALUES('ΦΩΤΟΜΑΡΑ', 56, '5104', 23634799, 37979170);
        INSERT INTO point VALUES('ΔΙΟΝΥΣΙΟΥ ΑΡΕΟΠΑΓΙΤΟΥ', 15, '4501', 23740408, 37975939);
        """
    )
    db.commit()
    db.close()


class ProxyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        FakeTachyon.requests = []
        cls.backend = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeTachyon)
        threading.Thread(target=cls.backend.serve_forever, daemon=True).start()
        cls.tmp = tempfile.TemporaryDirectory()
        cls.db = Path(cls.tmp.name) / "addresses.sqlite"
        make_cadastre(cls.db)
        cls.server = gh.make_server(
            ("127.0.0.1", 0),
            f"http://127.0.0.1:{cls.backend.server_port}",
            cls.db,
        )
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}/api"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.backend.shutdown()
        cls.backend.server_close()
        cls.tmp.cleanup()

    def setUp(self):
        FakeTachyon.requests.clear()
        FakeTachyon.override = None
        FakeTachyon.extra_headers = {}
        FakeTachyon.connections = 0
        FakeTachyon.closed_connections = 0
        FakeTachyon.close_silently = False
        FakeTachyon.delay = 0.0
        FakeTachyon.delay_predicate = None
        self.server.cache.clear()
        self.addCleanup(setattr, FakeTachyon, "override", None)
        self.addCleanup(setattr, FakeTachyon, "extra_headers", {})
        self.addCleanup(setattr, FakeTachyon, "close_silently", False)
        self.addCleanup(setattr, FakeTachyon, "delay", 0.0)
        self.addCleanup(setattr, FakeTachyon, "delay_predicate", None)

    def get(self, **params):
        url = self.base + "?" + urllib.parse.urlencode(params)
        with urllib.request.urlopen(url) as response:
            return json.load(response)

    def get_http(self, base=None, **params):
        url = (base or self.base) + "?" + urllib.parse.urlencode(params)
        try:
            response = urllib.request.urlopen(url)
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, dict(exc.headers.items()), exc.read()
        with response:
            return response.status, dict(response.headers.items()), response.read()

    def test_hint_added_for_matching_municipality(self):
        body = self.get(
            q="Φωτομάρα 56, Αθήνα", layer="address", hint="1",
            bbox="23.35,37.65,24.15,38.25", limit="8",
        )
        self.assertEqual(len(body["features"]), 1)
        feature = body["features"][0]
        self.assertEqual(feature["properties"]["name"], "Φωτομάρα")
        self.assertEqual(
            feature["properties"]["declaration"],
            {
                "source": "cadastre",
                "count": 2,
                "candidates": [[37.961782, 23.726719], [37.961842, 23.726593]],
            },
        )
        self.assertEqual(
            [params.get("layer", [None])[0] for _, params in FakeTachyon.requests],
            ["address", None],
        )
        self.assertTrue(all("hint" not in params for _, params in FakeTachyon.requests))

    def test_hint_requires_opt_in(self):
        for extra in ({}, {"hint": "cadastre"}):
            with self.subTest(extra=extra):
                self.server.cache.clear()
                FakeTachyon.requests.clear()
                body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", limit="8", **extra)
                self.assertEqual(body["features"], [])
                self.assertEqual(len(FakeTachyon.requests), 1)

    def test_existing_address_result_is_not_overridden(self):
        body = self.get(
            q="Διονυσιου Αρεοπαγιτου 15, Αθήνα",
            layer="address", hint="1", limit="8",
        )
        self.assertEqual(body["features"], [HOUSE])
        self.assertEqual(len(FakeTachyon.requests), 1)

    def test_street_descriptor_conflict_is_rejected(self):
        self.assertFalse(gh.same_street("Λεωφόρος Στρατού", "Οδός Στρατού"))
        self.assertTrue(gh.same_street("Λεωφόρος Στρατού", "ΛΕΩΦ. ΣΤΡΑΤΟΥ"))
        self.assertTrue(gh.same_street("Φωτομάρα", "ΦΩΤΟΜΑΡΑ"))

    def test_municipality_matching_is_exact_or_explicit_alias(self):
        cadastre = self.server.cadastre
        self.assertEqual(cadastre.codes_for(["Περιστερίος"]), set())
        self.assertEqual(cadastre.codes_for(["Δήμος Περιστερίου"]), {"4502"})
        self.assertEqual(cadastre.codes_for(["Αθήνα"]), {"4501"})
        self.assertEqual(cadastre.codes_for(["Δήμος Αθηναίων"]), {"4501"})

    def test_malformed_backend_responses_fail_closed(self):
        empty = b'{"type":"FeatureCollection","features":[]}'
        for bad in (b"{}", b'{"features":null}', b'{"features":"x"}',
                    b'{"features":[1]}', b'{"features":[{"properties":null}]}'):
            with self.subTest(bad=bad):
                self.server.cache.clear()
                FakeTachyon.requests.clear()
                FakeTachyon.override = lambda q, layer, bad=bad: empty if layer == "address" else bad
                body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
                self.assertEqual(body["features"], [])
                self.assertEqual(len(FakeTachyon.requests), 2)
        self.server.cache.clear()
        FakeTachyon.requests.clear()
        FakeTachyon.override = lambda q, layer: b"{}"
        body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(body, {})
        self.assertEqual(len(FakeTachyon.requests), 1)

    def test_options_matches_get_paths(self):
        request = urllib.request.Request(self.base, method="OPTIONS")
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.status, 204)
        request = urllib.request.Request(self.base.replace("/api", "/other"), method="OPTIONS")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request)
        self.assertEqual(caught.exception.code, 404)
        caught.exception.close()

    def test_no_hint_without_matching_municipality_or_rows(self):
        for q in (
            "Φωτομάρα 56",
            "Φωτομάρα 56, Νίκαια",
            "Φωτομάρα 57, Αθήνα",
        ):
            with self.subTest(q=q):
                FakeTachyon.requests.clear()
                body = self.get(q=q, layer="address", hint="1", limit="8")
                self.assertEqual(body["features"], [])
                self.assertTrue(all("hint" not in params for _, params in FakeTachyon.requests))


    def start_server(self, db_path):
        server = gh.make_server(
            ("127.0.0.1", 0),
            f"http://127.0.0.1:{self.backend.server_port}",
            db_path,
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}/api", server

    def test_startup_without_cadastre_serves_legacy(self):
        missing = Path(self.tmp.name) / "missing.sqlite"
        corrupt = Path(self.tmp.name) / "corrupt.sqlite"
        corrupt.write_bytes(b"not a sqlite database")
        for path in (missing, corrupt):
            with self.subTest(path=path.name):
                stderr = io.StringIO()
                with contextlib.redirect_stderr(stderr):
                    base, server = self.start_server(path)
                self.assertIsNone(server.cadastre)
                self.assertIn("Cadastre hint disabled", stderr.getvalue())
                self.assertNotIn("Φωτομάρα", stderr.getvalue())
                status, _, body = self.get_http(base, q="Φωτομάρα 56, Αθήνα", limit="8")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)["features"], [STREET])
                FakeTachyon.requests.clear()
                hinted = self.get_http(base, q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
                self.assertEqual(hinted[0], 200)
                self.assertEqual(json.loads(hinted[2])["features"], [])
                self.assertEqual(len(FakeTachyon.requests), 1)

    def test_lookup_failure_returns_empty_and_legacy_survives(self):
        with mock.patch.object(self.server.cadastre, "lookup", side_effect=sqlite3.OperationalError("disk")):
            status, _, body = self.get_http(
                q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
            )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [])
        status, _, body = self.get_http(q="Φωτομάρα 56, Αθήνα", limit="8")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [STREET])

    def test_truncated_upstream(self):
        empty = b'{"type":"FeatureCollection","features":[]}'
        FakeTachyon.override = lambda q, layer: b"__truncated__"
        status, headers, body = self.get_http(q="Διονυσιου Αρεοπαγιτου 15", limit="8")
        self.assertEqual(status, 502)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertEqual(json.loads(body), {"error": "geocoder_unavailable"})
        FakeTachyon.override = None
        status, _, body = self.get_http(q="Φωτομάρα 56, Αθήνα", limit="8")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [STREET])
        FakeTachyon.override = lambda q, layer: empty if layer == "address" else b"__truncated__"
        status, _, body = self.get_http(
            q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [])
        FakeTachyon.override = None
        FakeTachyon.requests.clear()
        body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(body["features"][0]["properties"]["declaration"]["count"], 2)
        self.assertEqual(len(FakeTachyon.requests), 2)
        status, _, body = self.get_http(q="Φωτομάρα 56, Αθήνα", limit="8")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [STREET])

    def test_hint_headers_no_store(self):
        FakeTachyon.extra_headers = {
            "ETag": '"x"', "Last-Modified": "Mon, 01 Jan 2024 00:00:00 GMT",
            "Cache-Control": "public, max-age=60", "Expires": "Mon, 01 Jan 2024 00:01:00 GMT",
            "Age": "5",
        }
        status, headers, body = self.get_http(
            q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"][0]["properties"]["declaration"]["count"], 2)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        for key in ("ETag", "Last-Modified", "Expires", "Age"):
            self.assertIsNone(headers.get(key))
        status, headers, _ = self.get_http(q="Διονυσιου Αρεοπαγιτου 15", limit="8")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("ETag"), '"x"')

    def test_hint_slot_limit_nonblocking(self):
        for _ in range(4):
            self.assertTrue(self.server.hint_slots.acquire(blocking=False))
        try:
            status, _, body = self.get_http(q="Φωτομάρα 56, Αθήνα", limit="8")
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["features"], [STREET])
            FakeTachyon.requests.clear()
            status, _, body = self.get_http(
                q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["features"], [])
            self.assertEqual(len(FakeTachyon.requests), 1)
        finally:
            for _ in range(4):
                self.server.hint_slots.release()
        body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(body["features"][0]["properties"]["declaration"]["count"], 2)


    def test_response_cache_serves_repeat_and_negative(self):
        first = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(first["features"][0]["properties"]["declaration"]["count"], 2)
        self.assertEqual(len(FakeTachyon.requests), 2)
        FakeTachyon.requests.clear()
        second = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(second, first)
        self.assertEqual(FakeTachyon.requests, [])
        FakeTachyon.requests.clear()
        negative = self.get(q="Φωτομάρα 57, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(negative["features"], [])
        self.assertEqual(len(FakeTachyon.requests), 2)
        FakeTachyon.requests.clear()
        self.assertEqual(
            self.get(q="Φωτομάρα 57, Αθήνα", layer="address", hint="1", limit="8"),
            negative,
        )
        self.assertEqual(FakeTachyon.requests, [])

    def test_response_cache_is_bounded_and_expires(self):
        key = lambda x: ("/api", (("q", x),), False)
        cache = gh.ResponseCache(max_entries=2, ttl=10, max_body=4)
        for name in ("a", "b", "c"):
            cache.put(key(name), (200, {}, b"1"))
        self.assertIsNone(cache.get(key("a")))
        self.assertIsNotNone(cache.get(key("b")))
        self.assertIsNotNone(cache.get(key("c")))
        cache.put(key("d"), (200, {}, b"12345"))
        self.assertIsNone(cache.get(key("d")))
        capped = gh.ResponseCache(max_entries=10, ttl=10, max_bytes=800, max_body=1000)
        big = ("/api", tuple(("k", "x" * 120) for _ in range(10)), False)
        capped.put(big, (200, {}, b"1"))
        self.assertIsNone(capped.get(big))
        for name in ("a", "b", "c"):
            capped.put(key(name), (200, {}, b"x" * 200))
        self.assertIsNone(capped.get(key("a")))
        self.assertIsNotNone(capped.get(key("c")))
        expired = gh.ResponseCache(ttl=-1)
        expired.put(key("x"), (200, {}, b"1"))
        self.assertIsNone(expired.get(key("x")))


    def test_malformed_legacy_response_not_cached(self):
        for bad in (
            b"not json",
            b'{"features":[1]}',
            b'{"features":[{"properties":null}]}',
            b'{"type":"FeatureCollection","features":[1]}',
            b'{"type":"FeatureCollection","features":[{"properties":null}]}',
            b'{"type":"Other","features":[]}',
        ):
            with self.subTest(bad=bad):
                self.server.cache.clear()
                FakeTachyon.override = lambda q, layer, bad=bad: bad
                status, _, body = self.get_http(q="Σύνταγμα", limit="8")
                self.assertEqual(status, 200)
                self.assertEqual(body, bad)
                FakeTachyon.override = None
                FakeTachyon.requests.clear()
                status, _, body = self.get_http(q="Σύνταγμα", limit="8")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)["features"], [STREET])
                self.assertEqual(len(FakeTachyon.requests), 1)

    def test_malformed_secondary_not_cached_and_recovers(self):
        empty = b'{"type":"FeatureCollection","features":[]}'
        for bad in (b'{"features":[1]}', b'{"features":[{"properties":null}]}'):
            with self.subTest(bad=bad):
                FakeTachyon.requests.clear()
                FakeTachyon.override = lambda q, layer, bad=bad: empty if layer == "address" else bad
                status, _, body = self.get_http(
                    q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
                )
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)["features"], [])
                self.assertEqual(len(FakeTachyon.requests), 2)
        FakeTachyon.override = None
        FakeTachyon.requests.clear()
        body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(body["features"][0]["properties"]["declaration"]["count"], 2)
        self.assertEqual(len(FakeTachyon.requests), 2)

    def test_invalid_cadastre_coordinates_fail_open(self):
        bad_db = Path(self.tmp.name) / "badcoords.sqlite"
        make_cadastre(bad_db)
        db = sqlite3.connect(bad_db)
        db.execute("UPDATE point SET x='bad' WHERE street='ΦΩΤΟΜΑΡΑ' AND num=56 AND city='4501'")
        db.commit()
        db.close()
        base, _ = self.start_server(bad_db)
        FakeTachyon.requests.clear()
        for _ in range(2):
            status, _, body = self.get_http(
                base, q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["features"], [])
        self.assertEqual(len(FakeTachyon.requests), 4)
        status, _, body = self.get_http(base, q="Φωτομάρα 56, Αθήνα", limit="8")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [STREET])

    def test_pooled_backend_connection_reuse_and_stale_retry(self):
        client = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        self.addCleanup(client.close)

        def get(q):
            path = "/api?" + urllib.parse.urlencode({"q": q, "limit": "8"})
            client.request("GET", path)
            response = client.getresponse()
            body = response.read()
            self.assertEqual(response.status, 200)
            return body

        before = FakeTachyon.connections
        get("Σύνταγμα")
        get("Μοναστηράκι")
        self.assertEqual(FakeTachyon.connections - before, 1)
        FakeTachyon.close_silently = True
        get("Κεραμεικός")
        FakeTachyon.close_silently = False
        get("Πλάκα")
        self.assertEqual(FakeTachyon.connections - before, 2)
        closed_before = FakeTachyon.closed_connections
        client.close()
        for _ in range(200):
            if FakeTachyon.closed_connections > closed_before:
                break
            time.sleep(0.01)
        self.assertGreater(FakeTachyon.closed_connections, closed_before)


    def test_primary_timeout_not_retried(self):
        client = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        self.addCleanup(client.close)

        def request(q):
            path = "/api?" + urllib.parse.urlencode({"q": q, "limit": "8"})
            client.request("GET", path)
            response = client.getresponse()
            body = response.read()
            return response.status, body

        status, _ = request("Σύνταγμα")
        self.assertEqual(status, 200)
        FakeTachyon.delay = 0.3
        FakeTachyon.delay_predicate = lambda q, layer: True
        FakeTachyon.requests.clear()
        connections_before = FakeTachyon.connections
        with mock.patch.object(gh, "PRIMARY_TIMEOUT", 0.05):
            status, body = request("Μοναστηράκι")
        self.assertEqual(status, 502)
        self.assertEqual(json.loads(body), {"error": "geocoder_unavailable"})
        self.assertEqual(len(FakeTachyon.requests), 1)
        self.assertEqual(FakeTachyon.connections, connections_before)

    def test_secondary_timeout_fails_open_without_retry(self):
        self.server.cache.clear()
        FakeTachyon.delay = 0.3
        FakeTachyon.delay_predicate = lambda q, layer: layer is None
        FakeTachyon.requests.clear()
        with mock.patch.object(gh, "SECONDARY_TIMEOUT", 0.05):
            status, _, body = self.get_http(
                q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8",
            )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["features"], [])
        self.assertEqual(len(FakeTachyon.requests), 2)
        FakeTachyon.delay = 0.0
        FakeTachyon.delay_predicate = None
        FakeTachyon.requests.clear()
        body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", hint="1", limit="8")
        self.assertEqual(body["features"][0]["properties"]["declaration"]["count"], 2)
        self.assertEqual(len(FakeTachyon.requests), 2)


if __name__ == "__main__":
    unittest.main()
