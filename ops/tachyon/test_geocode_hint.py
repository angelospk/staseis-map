"""Tests for the local geocoder proxy and its Cadastre pin hint."""

import http.server
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.parse
import urllib.request
from pathlib import Path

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
    requests = []

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        FakeTachyon.requests.append((parsed.path, params))
        q = params.get("q", [""])[0]
        layer = params.get("layer", [None])[0]
        if layer == "address":
            features = [HOUSE] if q.startswith("Διονυσιου") else []
        elif q.startswith("Διονυσιου"):
            features = [{**STREET, "properties": {
                **STREET["properties"], "name": "Διονυσίου Αρεοπαγίτου",
            }}]
        else:
            features = [STREET]
        body = json.dumps({"type": "FeatureCollection", "features": features}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


def make_cadastre(path: Path) -> None:
    db = sqlite3.connect(path)
    db.executescript(
        """
        CREATE TABLE city(code TEXT PRIMARY KEY, label TEXT);
        CREATE TABLE point(street TEXT, num INTEGER, city TEXT, x INTEGER, y INTEGER);
        INSERT INTO city VALUES('4501', 'ΔΗΜΟΣ ΑΘΗΝΑΙΩΝ');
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

    def get(self, **params):
        url = self.base + "?" + urllib.parse.urlencode(params)
        with urllib.request.urlopen(url) as response:
            return json.load(response)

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
                body = self.get(q="Φωτομάρα 56, Αθήνα", layer="address", limit="8", **extra)
                self.assertEqual(body["features"], [])
                self.assertEqual(len(FakeTachyon.requests), 1)
                FakeTachyon.requests.clear()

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


if __name__ == "__main__":
    unittest.main()
