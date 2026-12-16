// The page's push API over HTTP (bot/main.ts serves it on 127.0.0.1, behind the Cloudflare tunnel):
// GET /key, and the bot's web() for /alerts. A browser's request (it has an Origin) must come from the map;
// one without an Origin (the iPhone app, web#82) may only start an APNs alert ({apns}) or stop an alert by its
// id. Small JSON bodies; a few new alerts per IP (Cloudflare's CF-Connecting-IP) in 10 minutes.
// Without a VAPID key (APNs alone, bot/main.ts) web push is off: GET /key and a subscription ({sub}) get 503.

import type { IncomingMessage, ServerResponse } from "node:http";
import { disruptionPath } from "./disruptions";

type Web = (req: { method: string; path: string; authorization?: string; body: unknown }) => Promise<{ status: number; body?: unknown }>;
export interface ApiOpts { key?: string; origins: string[]; rate?: number; rateMs?: number; maxBody?: number }

export function pushApi(bot: { web: Web }, o: ApiOpts, after: () => void = () => {}) {
  const rate = o.rate ?? 20, rateMs = o.rateMs ?? 600_000, maxBody = o.maxBody ?? 4096;
  const posts = new Map<string, number[]>();
  return (req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin ?? "";
    const allowed = o.origins.includes(origin);
    const send = (status: number, body?: unknown, extra: Record<string, string> = {}) => {
      if (res.headersSent) return;
      res.writeHead(status, {
        "cache-control": "no-store", vary: "Origin", ...extra,
        ...(allowed ? { "access-control-allow-origin": origin } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const path = (req.url ?? "/").split("?")[0];
    const disruption = path === disruptionPath;
    if (disruption && origin) return send(403, { error: "origin" });
    if (req.method === "OPTIONS")
      return send(204, undefined, { "access-control-allow-methods": "GET, POST, DELETE", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" });
    if (req.method === "GET" && path === "/key") return o.key ? send(200, { key: o.key }) : send(503, { error: "push_disabled" });
    if (req.method !== "POST" && req.method !== "DELETE") return send(405, { error: "method" });
    // No Origin: not a browser's page. A web push subscription still needs the map's own (below, once parsed).
    if (origin ? !allowed : req.method === "DELETE" && !disruption && !/^\/alerts\/[^/]+$/.test(path)) return send(403, { error: "origin" });
    if (req.method === "POST" || disruption) {
      const ip = req.method + ":" + String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "");
      const now = Date.now(), recent = (posts.get(ip) ?? []).filter(t => now - t < rateMs);
      if (recent.length >= rate) return send(429, { error: "rate" });
      posts.set(ip, [...recent, now]);
      if (posts.size > 10_000) for (const [k, v] of posts) if (v.every(t => now - t >= rateMs)) posts.delete(k);
    }
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBody) { send(413, { error: "size" }, { connection: "close" }); req.destroy(); } else chunks.push(c);
    });
    req.on("end", () => {
      if (size > maxBody) return;
      let body: unknown = null;
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null; } catch { return send(400, { error: "json" }); }
      if (!origin && req.method === "POST" && (body as { apns?: unknown } | null)?.apns === undefined) return send(403, { error: "origin" });
      if (!o.key && req.method === "POST" && (body as { sub?: unknown } | null)?.sub !== undefined) return send(503, { error: "push_disabled" });
      bot.web({ method: req.method!, path, body, ...(disruption && { authorization: req.headers.authorization }) }).then(r => { send(r.status, r.body); after(); },
        e => { console.error("web:", (e as Error).message); send(500, { error: "server" }); });
    });
  };
}

// Several cities in one process (bot/main.ts), one bot each. A new alert goes to the city its body names;
// no city is the first one (pages from before there were cities). Rail alerts exist only there. A DELETE
// goes to every city: the ids are random, and each bot knows only its own.
export function byCity(bots: Record<string, { web: Web }>, first: string): { web: Web } {
  return {
    async web(req) {
      if (req.method === "POST" && req.path === "/alerts") {
        const b = req.body as { city?: unknown; rail?: unknown } | null;
        const city = b?.city ?? first;
        if (typeof city !== "string" || !Object.hasOwn(bots, city)) return { status: 400, body: { error: "city" } };
        if (city !== first && b?.rail !== undefined) return { status: 400, body: { error: "bad" } };
        return bots[city].web(req);
      }
      if (req.method === "DELETE") {
        const all = await Promise.all(Object.values(bots).map(b => b.web(req)));
        return all.find(r => r.status !== 204) ?? { status: 204 };
      }
      return bots[first].web(req);
    },
  };
}
