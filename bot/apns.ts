// APNs for the iPhone app (web#82): token auth (an ES256 JWT from the team's .p8 key, renewed every 50 minutes)
// over HTTP/2, one session per host, opened again after it closes. Node's own crypto and http2, no package.
//
// Env (bot/main.ts): APNS_KEY_PATH (the .p8 file) or APNS_KEY_P8 (its PEM text), APNS_KEY_ID, APNS_TEAM_ID.
// Without them the bot answers an `apns` alert 503 apns_disabled; Telegram and web push work on.

import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, type ClientHttp2Session, type ClientHttp2Stream } from "node:http2";

export type ApnsEnv = "prod" | "sandbox";
export const APNS_TOPIC = "gr.staseis.app";
export const APNS_LA_TOPIC = `${APNS_TOPIC}.push-type.liveactivity`;
export const APNS_HOSTS: Record<ApnsEnv, string> = { prod: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
const JWT_MS = 50 * 60_000;     // Apple refuses a token older than an hour, and one renewed more often than every 20 minutes
const TIMEOUT_MS = 15_000;

// One push: to a device token (an alert) or to a Live Activity's push token.
export interface ApnsPush { token: string; env: ApnsEnv; type: "alert" | "liveactivity"; priority: 5 | 10; expires?: number; payload: unknown }
// The HTTP status (0: no answer) and Apple's reason ("BadDeviceToken", "Unregistered", …).
export interface ApnsResult { status: number; reason?: string }
export type ApnsSend = (p: ApnsPush) => Promise<ApnsResult>;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

// The provider token: {alg: ES256, kid} . {iss: team, iat}, signed with the .p8 key (r‖s, as JWS wants).
export function apnsJwt(key: KeyObject, keyId: string, teamId: string, iat: number): string {
  const data = `${b64url(JSON.stringify({ alg: "ES256", kid: keyId }))}.${b64url(JSON.stringify({ iss: teamId, iat }))}`;
  return `${data}.${b64url(sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" }))}`;
}

// The token, made again once it is 50 minutes old (or after reset(): Apple said it expired).
export class JwtCache {
  private jwt = "";
  private at = -Infinity;
  constructor(private key: KeyObject, private keyId: string, private teamId: string, private now: () => number = Date.now) {}
  get(): string {
    const now = this.now();
    if (now - this.at >= JWT_MS) { this.jwt = apnsJwt(this.key, this.keyId, this.teamId, Math.floor(now / 1000)); this.at = now; }
    return this.jwt;
  }
  reset(stale?: string) {
    if (stale === undefined || stale === this.jwt) this.at = -Infinity;
  }
}

// The request of one push: its path and headers (HTTP/2 pseudo-headers included) and its body.
export function apnsRequest(p: ApnsPush, jwt: string): { headers: Record<string, string>; body: string } {
  return {
    headers: {
      ":method": "POST", ":path": `/3/device/${p.token}`,
      authorization: `bearer ${jwt}`, "apns-push-type": p.type, "apns-priority": String(p.priority),
      ...(p.expires !== undefined && { "apns-expiration": String(p.expires) }),
      "apns-topic": p.type === "liveactivity" ? APNS_LA_TOPIC : APNS_TOPIC, "content-type": "application/json",
    },
    body: JSON.stringify(p.payload),
  };
}

export interface ApnsOpts {
  key: KeyObject; keyId: string; teamId: string;
  now?: () => number;
  hosts?: Record<ApnsEnv, string>;   // tests: a local h2c server
}

// The sender: one HTTP/2 session per host, kept open and opened again once it closes or fails.
export function apnsClient(o: ApnsOpts): ApnsSend & { close(): void } {
  const jwt = new JwtCache(o.key, o.keyId, o.teamId, o.now);
  const hosts = o.hosts ?? APNS_HOSTS;
  const sessions = new Map<ApnsEnv, ClientHttp2Session>();
  const session = (env: ApnsEnv) => {
    const s = sessions.get(env);
    if (s && !s.closed && !s.destroyed) return s;
    const c = connect(hosts[env]);
    const drop = () => { if (sessions.get(env) === c) sessions.delete(env); };
    c.on("error", e => { console.error(`apns ${env}:`, e.message); drop(); });
    c.on("close", drop);
    c.on("goaway", drop);
    c.unref();
    sessions.set(env, c);
    return c;
  };
  const once = (p: ApnsPush, token: string) => new Promise<ApnsResult>(resolve => {
    const { headers, body } = apnsRequest(p, token);
    let req: ClientHttp2Stream;
    try { req = session(p.env).request(headers); } catch { return resolve({ status: 0 }); }
    let status = 0;
    const chunks: Buffer[] = [];
    req.setTimeout(TIMEOUT_MS, () => req.close());
    req.on("response", h => { status = Number(h[":status"]) || 0; });
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("error", () => resolve({ status: 0 }));
    req.on("close", () => {
      let reason: string | undefined;
      try { const r = JSON.parse(Buffer.concat(chunks).toString("utf8")).reason; if (typeof r === "string") reason = r; } catch { /* no body */ }
      resolve(reason ? { status, reason } : { status });
    });
    req.end(body);
  });
  const send = async (p: ApnsPush) => {
    const token = jwt.get();
    const r = await once(p, token);
    if (r.status !== 403 || r.reason !== "ExpiredProviderToken") return r;
    jwt.reset(token);   // the clock moved: a new token, once per stale token
    return once(p, jwt.get());
  };
  return Object.assign(send, { close: () => { for (const s of sessions.values()) s.close(); sessions.clear(); } });
}

// From the environment, or null when APNs is not set up.
export function apnsFromEnv(env: Record<string, string | undefined> = process.env): (ApnsSend & { close(): void }) | null {
  const keyId = env.APNS_KEY_ID?.trim(), teamId = env.APNS_TEAM_ID?.trim();
  let pem = env.APNS_KEY_P8?.trim().replace(/\\n/g, "\n");
  if (!pem && env.APNS_KEY_PATH?.trim()) {
    try { pem = readFileSync(env.APNS_KEY_PATH.trim(), "utf8"); } catch (e) { console.error("apns key:", (e as Error).message); return null; }
  }
  if (!keyId || !teamId || !pem) return null;
  try {
    return apnsClient({ key: createPrivateKey(pem), keyId, teamId });
  } catch (e) {
    console.error("apns key:", (e as Error).message);
    return null;
  }
}
