#!/usr/bin/env python3
"""Local geocoder proxy: Tachyon plus opt-in Cadastre declaration hints.

The proxy keeps the public Photon-compatible /api response unchanged unless the
request has layer=address and hint=1. If Tachyon has no address hit, it looks up
the same street and number in the Greek Cadastre declarations, filtered by the
municipality of Tachyon's matched street and the explicit locality in the query.
A declaration only pre-positions the manual pin; it never becomes an exact or
routable address. Queries are not logged.
"""

import argparse
import copy
import http.client
import json
import os
import re
import sqlite3
import unicodedata
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ADDRESS = re.compile(r"^(.+?)\s+([1-9][0-9]{0,3})(?:\s*,\s*([^,]+))?$")
DESCRIPTOR = re.compile(r"^(ΛΕΩΦΟΡΟΣ|ΛΕΩΦ\.?|ΟΔΟΣ|ΟΔ\.?)\s+")
HOP_HEADERS = {"connection", "transfer-encoding", "content-length", "date", "server"}


def norm(value):
    if not isinstance(value, str):
        return ""
    text = unicodedata.normalize("NFD", value.upper())
    return " ".join("".join(c for c in text if not unicodedata.combining(c)).split())


def _street_parts(value):
    text = norm(value)
    match = DESCRIPTOR.match(text)
    if not match:
        return None, text
    kind = "avenue" if match.group(1).startswith("ΛΕΩΦ") else "road"
    return kind, text[match.end():].strip()


def same_street(left, right):
    left_kind, left_rest = _street_parts(left)
    right_kind, right_rest = _street_parts(right)
    if not left_rest or left_rest != right_rest:
        return False
    return not (left_kind and right_kind and left_kind != right_kind)


def parse_query(query):
    """Only simple 1-4 digit house numbers with an explicit locality qualify."""
    if not isinstance(query, str) or len(query) > 200:
        return None
    match = ADDRESS.fullmatch(query.strip())
    if not match:
        return None
    street, number, locality = match.groups()
    if not locality or not re.search(r"[A-Za-zΑ-Ωα-ω]", street):
        return None
    return street.strip(), int(number), locality.strip()


class Cadastre:
    def __init__(self, path):
        path = Path(path)
        if not path.is_file():
            raise FileNotFoundError(path)
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            rows = db.execute("SELECT code, label FROM city").fetchall()
        finally:
            db.close()
        self.path = path
        self.cities = [(code, self._base_label(label)) for code, label in rows]

    @staticmethod
    def _base_label(label):
        text = norm(label)
        text = re.sub(r"^(?:ΔΗΜΟΣ|ΔΗΜΟΤΙΚΗ ΕΝΟΤΗΤΑ)\s+", "", text)
        return text.replace("ΘΕΣΑΛΟΝΙΚ", "ΘΕΣΣΑΛΟΝΙΚ")

    def codes_for(self, names):
        """Map Tachyon or query municipality text to Cadastre municipality codes."""
        out = set()
        for raw in names:
            text = self._base_label(raw)
            if not text:
                continue
            for code, label in self.cities:
                if text == label:
                    out.add(code)
                elif text == "ΑΘΗΝΑ" and label == "ΑΘΗΝΑΙΩΝ":
                    out.add(code)
                elif text == "ΘΕΣΣΑΛΟΝΙΚΗ" and label == "ΘΕΣΣΑΛΟΝΙΚΗΣ":
                    out.add(code)
        return out

    def lookup(self, street, number, code):
        db = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True)
        try:
            rows = db.execute(
                "SELECT x, y FROM point WHERE street=? AND num=? AND city=?",
                (norm(street), int(number), code),
            ).fetchall()
        finally:
            db.close()
        return [(x / 1e6, y / 1e6) for x, y in rows]


class GeocodeProxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass  # never log the query text

    def _cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", self.server.cors_origin)
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send(self, status, headers, body, content_type="application/json; charset=utf-8"):
        self.send_response(status)
        for key, value in headers.items():
            lower = key.lower()
            if lower in HOP_HEADERS or lower == "content-type" or lower.startswith("access-control-"):
                continue
            self.send_header(key, value)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self._cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _backend(self, path, params):
        query = urllib.parse.urlencode(params)
        target = path + (f"?{query}" if query else "")
        host, port = self.server.tachyon
        conn = http.client.HTTPConnection(host, port, timeout=10)
        try:
            conn.request("GET", target, headers={"Accept": "application/json"})
            response = conn.getresponse()
            body = response.read()
            headers = dict(response.getheaders())
            return response.status, headers, body
        finally:
            conn.close()

    def do_OPTIONS(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path not in ("/api", "/api/"):
            self._send(404, {}, b'{"error":"not_found"}')
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self._cors_headers()
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path not in ("/api", "/api/"):
            body = b'{"error":"not_found"}'
            self._send(404, {}, body)
            return
        pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
        hint = any(key == "hint" and value == "1" for key, value in pairs)
        params = [(key, value) for key, value in pairs if key != "hint"]
        try:
            status, headers, body = self._backend(parsed.path, params)
        except OSError:
            self._send(502, {"Cache-Control": "no-store"}, b'{"error":"geocoder_unavailable"}')
            return

        layer = next((value for key, value in params if key == "layer"), None)
        if status == 200 and hint and layer == "address":
            try:
                data = json.loads(body)
            except (ValueError, AttributeError):
                data = None
            features = data.get("features") if isinstance(data, dict) else None
            if isinstance(features, list) and not features:
                hinted = self._hint(parsed.path, params, headers)
                if hinted is not None:
                    status, headers, body = 200, hinted[0], hinted[1]
        self._send(status, headers, body, headers.get("Content-Type", "application/json; charset=utf-8"))

    def _hint(self, path, params, base_headers):
        q = next((value for key, value in params if key == "q"), None)
        query = parse_query(q)
        if not query:
            return None
        street, number, locality = query
        locality_codes = self.server.cadastre.codes_for([locality])
        if len(locality_codes) != 1:
            return None
        try:
            status, street_headers, body = self._backend(
                path, [(key, value) for key, value in params if key != "layer"],
            )
        except OSError:
            return None
        if status != 200:
            return None
        try:
            data = json.loads(body)
        except (ValueError, AttributeError):
            return None
        features = data.get("features") if isinstance(data, dict) else None
        if not isinstance(features, list):
            return None
        streets = []
        for feature in features:
            properties = feature.get("properties") if isinstance(feature, dict) else None
            if (isinstance(properties, dict)
                    and properties.get("type") == "street"
                    and same_street(street, properties.get("name"))):
                streets.append(feature)
        if not streets:
            return None
        source = streets[0]
        properties = source["properties"]
        tachyon_codes = self.server.cadastre.codes_for(
            [properties.get("city"), properties.get("district")]
        )
        codes = locality_codes & tachyon_codes
        if len(codes) != 1:
            return None
        code = next(iter(codes))
        rows = self.server.cadastre.lookup(properties.get("name") or street, number, code)
        if not rows:
            return None
        feature = copy.deepcopy(source)
        feature["properties"]["declaration"] = {
            "source": "cadastre",
            "count": len(rows),
            "candidates": [[round(lat, 6), round(lon, 6)] for lon, lat in rows],
        }
        output = json.dumps(
            {"type": "FeatureCollection", "features": [feature]}, ensure_ascii=False
        ).encode()
        headers = {**base_headers, **street_headers}
        headers["Content-Type"] = "application/json; charset=utf-8"
        return headers, output


class HintServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_server(listen, tachyon_url, db_path, cors_origin="*"):
    parsed = urllib.parse.urlsplit(tachyon_url)
    server = HintServer(listen, GeocodeProxy)
    server.tachyon = (parsed.hostname or "127.0.0.1", parsed.port or 80)
    server.cadastre = Cadastre(db_path)
    server.cors_origin = cors_origin
    return server


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--listen", default="127.0.0.1:18789")
    parser.add_argument("--tachyon", default=os.environ.get("TACHYON_URL", "http://127.0.0.1:18790"))
    parser.add_argument("--cadastre", default=os.environ.get("CADASTRE_DB", "/opt/staseis-geocode/addresses.sqlite"))
    parser.add_argument("--cors-origin", default=os.environ.get("CORS_ORIGIN", "*"))
    args = parser.parse_args()
    host, port = args.listen.rsplit(":", 1)
    server = make_server((host, int(port)), args.tachyon, args.cadastre, args.cors_origin)
    print(f"staseis geocode listening on http://{args.listen}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
