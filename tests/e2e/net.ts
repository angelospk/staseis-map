// The test fixture of the end-to-end tests: every request off localhost is answered from a recording
// (tests/e2e/recorded/<name>.json), never from the network, and the page clock starts at the time of that
// recording, so the vehicles and arrivals in it are fresh. A spec changes single answers on top of it
// (`answer`, `edit`, `fail`) to stage a case: a warming backend, no network, a bus with a guessed run.
//
// E2E_RECORD=1 records the answers again from the live servers (`bun run e2e:record`). Map tiles are never
// recorded. Tests use a tiny synthetic vector tile so MapLibre gets real geometry even offline; films fetch
// the live street tiles once (falling back to the synthetic tile offline) so the map is visible to watch.
import { test as base, expect, type Route } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "recorded");
const RECORD = process.env.E2E_RECORD === "1";
const VIDEO = process.env.E2E_VIDEO === "1";
export const geocoder = /(?:photon\.komoot\.io\/api|minipc\.tail11f3d4\.ts\.net:10466\/api|geocode\.haroldpoi\.dev\/api)/;
const TILE = /tiles\.openfreemap\.org\/planet\/.+\/\d+\/\d+\/\d+/;
const LIVE_FILM = /tiles\.openfreemap\.org\/(?:planet\/.+|fonts\/.+)/;

// A single square lake in the water layer, encoded as a Mapbox vector tile.
export const mapTile = { contentType: "application/vnd.mapbox-vector-tile",
  body: Buffer.from("GjN4AgoFd2F0ZXIogCASFhICAAAYAyIOCQAAGoBAAACAQP8/AA8aBWNsYXNzIgYKBGxha2U=", "base64") };

type Answer = { status: number; type: string; body: string; base64?: boolean };
type Recording = { recordedAt: number; answers: Record<string, Answer> };

type Net = {
  // Replay tests/e2e/recorded/<name>.json; the page clock starts at its recording time.
  replay(name: string): Promise<void>;
  // Requests whose URL matches get this JSON (status 200 unless given).
  answer(match: RegExp, body: unknown, status?: number): void;
  // A recorded JSON answer, changed before the page gets it.
  edit(match: RegExp, change: (body: any) => any): void;
  // Requests whose URL matches fail as if there were no network.
  fail(match: RegExp): void;
  // Requests whose URL matches wait for the returned release() before getting their recorded answer.
  hold(match: RegExp): () => void;
  missing: string[]; // off-site URLs the recording has no answer for (answered 404)
  errors: string[]; // console errors and uncaught exceptions of the page
};

type Rule = { match: RegExp; run: (r: Route, recorded: Answer | undefined) => Promise<void> };

const jsonAnswer = (body: unknown, status = 200): Answer => ({ status, type: "application/json", body: JSON.stringify(body) });
const fulfill = (r: Route, a: Answer) =>
  r.fulfill({ status: a.status, contentType: a.type, body: a.base64 ? Buffer.from(a.body, "base64") : a.body });

export const test = base.extend<{ net: Net }>({
  net: async ({ page, context }, use) => {
    const errors: string[] = [], pageErrors: string[] = [], missing: string[] = [], rules: Rule[] = [];
    page.on("pageerror", e => { const error = String(e); pageErrors.push(error); errors.push(error); });
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    // «Υπάρχει και εφαρμογή» shows once per browser (appPromo.ts): seen already at the first load, so it covers no other
    // test. Only the first load of the tab: a test of it removes the key and reloads (tests/e2e/promo.spec.ts).
    await context.addInitScript(() => {
      try {
        if (sessionStorage.getItem("e2e")) return;
        sessionStorage.setItem("e2e", "1");
        localStorage.setItem("appPromoSeen", "1");
      } catch { /* no storage */ }
    });
    let file = "";
    let rec: Recording = { recordedAt: Date.now(), answers: {} };
    await context.route(u => u.hostname !== "localhost", async r => {
      const url = r.request().url();
      if (VIDEO && LIVE_FILM.test(url)) {
        try { return r.fulfill({ response: await r.fetch() }); } catch { /* offline: use recording or synthetic tile */ }
      }
      if (TILE.test(url)) return r.fulfill(mapTile);
      if (RECORD && !rec.answers[url]) {
        try {
          const res = await r.fetch();
          const type = res.headers()["content-type"] ?? "application/octet-stream";
          const text = /json|text|javascript|xml/.test(type);
          const buf = await res.body();
          rec.answers[url] = { status: res.status(), type, body: text ? buf.toString("utf8") : buf.toString("base64"), ...(text ? {} : { base64: true }) };
        } catch { /* no answer: not recorded */ }
      }
      // A recording from before `modes` answers for it too, as a server that does not know the parameter would.
      const plain = url.replace(/&modes=[a-z,]+/, "");
      const recorded = rec.answers[url] ?? rec.answers[plain] ?? rec.answers[plain.replace(/([?&])n=5(?=&|$)/, "$1n=3")];
      const rule = [...rules].reverse().find(x => x.match.test(url)); // the last rule a spec added wins
      if (rule) return rule.run(r, recorded);
      if (recorded) return fulfill(r, recorded);
      // Long-term statistics are an optional enhancement. Older recordings do not include
      // the stats branch, so answer an empty index for every city: the component stays
      // empty and the browser does not log a 404 console error.
      if (/\/angelospk\/staseis-rt\/stats\/v1\/(?:[a-z]+\/)?index\.json$/.test(url)) {
        return r.fulfill({ status: 200, contentType: "application/json", body: '{"version":1,"days":[]}' });
      }
      // Nor do they include the lines' reliability (web#149): a valid file with no line, so nothing shows.
      if (/\/angelospk\/staseis-rt\/stats\/v1\/reliability\.json$/.test(url)) {
        return fulfill(r, jsonAnswer({ version: 1, city: "athens", window: { from: "2026-12-01", to: "2026-12-01", used_days: 0 }, lines: [] }));
      }
      missing.push(url);
      return r.fulfill({ status: 404, contentType: "application/json", body: '{"error":"not_recorded"}' });
    });
    const net: Net = {
      errors,
      missing,
      async replay(name) {
        file = join(dir, `${name}.json`);
        if (!RECORD) {
          if (!existsSync(file)) throw new Error(`no recording ${file}: run bun run e2e:record`);
          rec = JSON.parse(readFileSync(file, "utf8")) as Recording;
        }
        await page.clock.install({ time: rec.recordedAt });
      },
      answer(match, body, status = 200) {
        rules.push({ match, run: r => fulfill(r, jsonAnswer(body, status)) });
      },
      edit(match, change) {
        rules.push({
          match,
          run: (r, a) => (a ? fulfill(r, { ...a, body: JSON.stringify(change(JSON.parse(a.body))) }) : r.fulfill({ status: 404, body: "" })),
        });
      },
      fail(match) {
        rules.push({ match, run: r => r.abort("internetdisconnected") });
      },
      hold(match) {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        rules.push({ match, run: async (r, recorded) => {
          await gate;
          if (recorded) return fulfill(r, recorded);
          return r.fulfill({ status: 404, contentType: "application/json", body: '{"error":"not_recorded"}' });
        } });
        return release;
      },
    };
    await use(net);
    if (VIDEO) await page.waitForTimeout(2500); // the film ends on the result, not on the last step
    // Every scenario must finish without an uncaught browser exception. Individual specs may
    // still inspect console errors in `net.errors`, but a page crash is always a failure.
    if (pageErrors.length) throw new Error(`uncaught page error(s):\n${pageErrors.join("\n")}`);
    if (RECORD && file) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(rec) + "\n");
    }
  },
});

export { expect };
