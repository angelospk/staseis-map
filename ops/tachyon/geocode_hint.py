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
import sys
import threading
import time
import unicodedata
from collections import OrderedDict
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ADDRESS = re.compile(r"^(.+?)\s+([1-9][0-9]{0,3})(?:\s*,\s*([^,]+))?$")
DESCRIPTOR = re.compile(r"^(ΛΕΩΦΟΡΟΣ|ΛΕΩΦ\.?|ΟΔΟΣ|ΟΔ\.?)\s+")
HOP_HEADERS = {"connection", "transfer-encoding", "content-length", "date", "server"}
CACHE_HEADERS = {"etag", "last-modified", "cache-control", "expires", "age"}
STALE_CONNECTION = (
    http.client.RemoteDisconnected,
    BrokenPipeError,
    ConnectionResetError,
    ConnectionAbortedError,
)
PRIMARY_TIMEOUT = 10
SECONDARY_TIMEOUT = 3
SKIP = object()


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


def is_feature_collection(body):
    try:
        data = json.loads(body)
    except (ValueError, AttributeError):
        return False
    if not isinstance(data, dict) or data.get("type") != "FeatureCollection":
        return False
    features = data.get("features")
    if not isinstance(features, list):
        return False
    for feature in features:
        if not isinstance(feature, dict) or not isinstance(feature.get("properties"), dict):
            return False
    return True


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
        self.label_codes = {}
        for code, label in rows:
            self.label_codes.setdefault(self._base_label(label), set()).add(code)
        self._local = threading.local()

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
            out.update(self.label_codes.get(text, ()))
            if text == "ΑΘΗΝΑ":
                out.update(self.label_codes.get("ΑΘΗΝΑΙΩΝ", ()))
            elif text == "ΘΕΣΣΑΛΟΝΙΚΗ":
                out.update(self.label_codes.get("ΘΕΣΣΑΛΟΝΙΚΗΣ", ()))
        return out

    def _connection(self):
        db = getattr(self._local, "conn", None)
        if db is None:
            db = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True, timeout=0.5)
            self._local.conn = db
        return db

    def lookup(self, street, number, code):
        rows = self._connection().execute(
            "SELECT x, y FROM point WHERE street=? AND num=? AND city=?",
            (norm(street), int(number), code),
        ).fetchall()
        points = []
        for x, y in rows:
            if (not isinstance(x, (int, float)) or not isinstance(y, (int, float))
                    or isinstance(x, bool) or isinstance(y, bool)):
                raise sqlite3.DataError("invalid coordinate")
            points.append((x / 1e6, y / 1e6))
        return points

    def close_thread(self):
        db = getattr(self._local, "conn", None)
        if db is not None:
            db.close()
            self._local.conn = None


class GeocodeProxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def log_message(self, *_args):
        pass  # never log the query text

    def finish(self):
        server = getattr(self, "server", None)
        local = getattr(server, "backend_local", None)
        conn = getattr(local, "conn", None) if local is not None else None
        if conn is not None:
            conn.close()
            local.conn = None
        cadastre = getattr(server, "cadastre", None)
        if cadastre is not None:
            cadastre.close_thread()
        super().finish()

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

    def _backend(self, path, params, timeout=PRIMARY_TIMEOUT):
        query = urllib.parse.urlencode(params)
        target = path + (f"?{query}" if query else "")
        host, port = self.server.tachyon
        local = self.server.backend_local
        for attempt in (1, 2):
            conn = getattr(local, "conn", None)
            reused = conn is not None
            if conn is None:
                conn = http.client.HTTPConnection(host, port, timeout=timeout)
                local.conn = conn
            else:
                conn.timeout = timeout
                if conn.sock is not None:
                    conn.sock.settimeout(timeout)
            try:
                conn.request("GET", target, headers={"Accept": "application/json"})
                response = conn.getresponse()
            except STALE_CONNECTION:
                conn.close()
                local.conn = None
                if not reused or attempt == 2:
                    raise
                continue
            except Exception:
                conn.close()
                local.conn = None
                raise
            try:
                body = response.read()
                headers = dict(response.getheaders())
                if response.will_close:
                    conn.close()
                    local.conn = None
                return response.status, headers, body
            except Exception:
                conn.close()
                local.conn = None
                raise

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
        key = (parsed.path, tuple(params), hint)
        cached = self.server.cache.get(key)
        if cached is not None:
            status, headers, body = cached
            self._send(status, headers, body, headers.get("Content-Type", "application/json; charset=utf-8"))
            return
        try:
            status, headers, body = self._backend(parsed.path, params, timeout=PRIMARY_TIMEOUT)
        except (OSError, http.client.HTTPException):
            self._send(502, {"Cache-Control": "no-store"}, b'{"error":"geocoder_unavailable"}')
            return

        cacheable = status == 200
        layer = next((value for key, value in params if key == "layer"), None)
        if hint and layer == "address" and status == 200:
            try:
                data = json.loads(body)
            except (ValueError, AttributeError):
                data = None
            features = data.get("features") if isinstance(data, dict) else None
            if not isinstance(features, list):
                cacheable = False
            elif not features:
                if self.server.cadastre is None or not self.server.hint_slots.acquire(blocking=False):
                    cacheable = False
                else:
                    try:
                        hinted = self._hint(parsed.path, params, headers)
                    finally:
                        self.server.hint_slots.release()
                    if hinted is SKIP:
                        cacheable = False
                    elif hinted is not None:
                        status, headers, body = 200, hinted[0], hinted[1]
        if cacheable and is_feature_collection(body):
            self.server.cache.put(key, (status, dict(headers), body))
        self._send(status, headers, body, headers.get("Content-Type", "application/json; charset=utf-8"))

    def _hint(self, path, params, base_headers):
        q = next((value for key, value in params if key == "q"), None)
        query = parse_query(q)
        if not query:
            return None
        street, number, locality = query
        cadastre = self.server.cadastre
        locality_codes = cadastre.codes_for([locality])
        if len(locality_codes) != 1:
            return None
        try:
            status, street_headers, body = self._backend(
                path, [(key, value) for key, value in params if key != "layer"],
                timeout=SECONDARY_TIMEOUT,
            )
        except (OSError, http.client.HTTPException):
            return SKIP
        if status != 200:
            return SKIP
        try:
            data = json.loads(body)
        except (ValueError, AttributeError):
            return SKIP
        features = data.get("features") if isinstance(data, dict) else None
        if not isinstance(features, list):
            return SKIP
        streets = []
        for feature in features:
            properties = feature.get("properties") if isinstance(feature, dict) else None
            if not isinstance(properties, dict):
                return SKIP
            if (properties.get("type") == "street"
                    and same_street(street, properties.get("name"))):
                streets.append(feature)
        if not streets:
            return None
        source = streets[0]
        properties = source["properties"]
        tachyon_codes = cadastre.codes_for(
            [properties.get("city"), properties.get("district")]
        )
        codes = locality_codes & tachyon_codes
        if len(codes) != 1:
            return None
        code = next(iter(codes))
        try:
            rows = cadastre.lookup(properties.get("name") or street, number, code)
        except (sqlite3.Error, OSError):
            return SKIP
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
        for key in list(headers):
            if key.lower() in CACHE_HEADERS:
                del headers[key]
        headers["Content-Type"] = "application/json; charset=utf-8"
        headers["Cache-Control"] = "no-store"
        return headers, output


class HintServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class ResponseCache:
    def __init__(self, max_entries=2000, ttl=600, max_body=65536, max_bytes=16 * 1024 * 1024):
        self.max_entries = max_entries
        self.ttl = ttl
        self.max_body = max_body
        self.max_bytes = max_bytes
        self._items = OrderedDict()
        self._bytes = 0
        self._lock = threading.Lock()

    @staticmethod
    def _size(key, value):
        path, params, _hint = key
        size = len(path.encode()) + 24 + len(params) * 24
        size += sum(len(k.encode()) + len(v.encode()) for k, v in params)
        headers = value[1]
        size += len(value[2]) + 64 + sum(len(k.encode()) + len(str(v).encode()) for k, v in headers.items())
        return size

    def _drop(self, key):
        item = self._items.pop(key)
        self._bytes -= item[1]

    def get(self, key):
        now = time.monotonic()
        with self._lock:
            item = self._items.get(key)
            if item is None:
                return None
            expires, size, value = item
            if expires <= now:
                self._drop(key)
                return None
            self._items.move_to_end(key)
            return value

    def put(self, key, value):
        if len(value[2]) > self.max_body:
            return
        size = self._size(key, value)
        if size > self.max_bytes:
            return
        with self._lock:
            if key in self._items:
                self._drop(key)
            self._items[key] = (time.monotonic() + self.ttl, size, value)
            self._bytes += size
            self._items.move_to_end(key)
            while len(self._items) > self.max_entries or self._bytes > self.max_bytes:
                oldest = next(iter(self._items))
                self._drop(oldest)

    def clear(self):
        with self._lock:
            self._items.clear()
            self._bytes = 0


def make_server(listen, tachyon_url, db_path, cors_origin="*"):
    parsed = urllib.parse.urlsplit(tachyon_url)
    server = HintServer(listen, GeocodeProxy)
    server.tachyon = (parsed.hostname or "127.0.0.1", parsed.port or 80)
    try:
        server.cadastre = Cadastre(db_path)
    except (OSError, sqlite3.Error) as exc:
        print(f"staseis geocode: Cadastre hint disabled: {type(exc).__name__}", file=sys.stderr, flush=True)
        server.cadastre = None
    server.hint_slots = threading.BoundedSemaphore(4)
    server.cache = ResponseCache()
    server.backend_local = threading.local()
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
