// Trip follow with device GPS (#127/#128) on a synthetic bus ride built from the recorded 040 static
// line and /v1/lines/040 live answer (athens-line). The page clock starts at the recording time.
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, geocoder, test } from "./net";

const PLAN = /transit\.haroldpoi\.dev\/v2\/plan\?/;
const REC = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "recorded/athens-line.json"), "utf8")) as {
  recordedAt: number; answers: Record<string, { body: string }>;
};
const STATIC = JSON.parse(REC.answers["https://angelospk.github.io/staseis-rt/static/v1/lines/040.json"].body) as {
  stops: Record<string, { name: string; lat: number; lon: number }>;
  variants: Record<string, { headsign: string; shape: [number, number][]; stops: string[] }>;
};
const VARIANT_ID = "3922";
const VARIANT = STATIC.variants[VARIANT_ID];

type Pt = [number, number];   // [lat, lon]
const distM = (a: Pt, b: Pt) => {
  const rad = Math.PI / 180, R = 6_371_000;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};
const stopPt = (id: string): Pt => {
  const s = STATIC.stops[id];
  return [s.lat, s.lon];
};
const nearestShapeIdx = (p: Pt) => {
  let best = 0, bestD = Infinity;
  VARIANT.shape.forEach((q, i) => { const d = distM(p, q); if (d < bestD) { best = i; bestD = d; } });
  return best;
};
const pointBack = (from: Pt, backM: number): Pt => {
  let i = nearestShapeIdx(from), left = backM;
  while (i > 0) {
    const a = VARIANT.shape[i - 1], b = VARIANT.shape[i], d = distM(a, b);
    if (d >= left) {
      const k = left / d;
      return [b[0] + (a[0] - b[0]) * k, b[1] + (a[1] - b[1]) * k];
    }
    left -= d;
    i--;
  }
  return VARIANT.shape[0];
};
// The point on the shape at distance `s` metres from the start.
const pointAtAlong = (s: number): Pt => {
  let left = s;
  for (let i = 1; i < VARIANT.shape.length; i++) {
    const a = VARIANT.shape[i - 1], b = VARIANT.shape[i], d = distM(a, b);
    if (d >= left) {
      const k = left / d;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    }
    left -= d;
  }
  return VARIANT.shape[VARIANT.shape.length - 1];
};
// Along-distance of the shape point nearest to a stop (the stop may stand between shape vertices).
const alongOfStop = (id: string): number => {
  const p = stopPt(id), kx = Math.cos(p[0] * Math.PI / 180);
  let best = 0, bestD = Infinity, acc = 0;
  for (let i = 1; i < VARIANT.shape.length; i++) {
    const a = VARIANT.shape[i - 1], b = VARIANT.shape[i];
    const ax = (a[1] - p[1]) * kx, ay = a[0] - p[0], dx = (b[1] - a[1]) * kx, dy = b[0] - a[0];
    const d2 = dx * dx + dy * dy;
    const t = d2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / d2)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy) * 111_320;
    const d = distM(a, b);
    if (off < bestD) { bestD = off; best = acc + t * d; }
    acc += d;
  }
  return best;
};

function planFor(fromIdx: number, toIdx: number, nowS: number, withWalk: boolean) {
  const fromId = VARIANT.stops[fromIdx], toId = VARIANT.stops[toIdx];
  const from = stopPt(fromId), to = stopPt(toId);
  const point = (id: string, pt: Pt) => ({ stop: `oasa:${id}`, lat: pt[0], lon: pt[1] });
  const ride = {
    kind: "ride", line: "oasa:040", mode: "bus", headsign: VARIANT.headsign, run: "e2e-040",
    from: point(fromId, from), to: point(toId, to), depart_at: nowS - 10, arrive_at: nowS + 3600,
    hops: toIdx - fromIdx, source: "live", shape: VARIANT.shape,
  };
  const walk = {
    kind: "walk", from: { stop: null, lat: from[0], lon: from[1] }, to: ride.from,
    depart_at: nowS - 40, arrive_at: nowS - 15, distance_m: 80,
    shape: [[from[0], from[1]], [from[0], from[1]]],
  };
  const legs = withWalk ? [walk, ride] : [ride];
  return {
    service_day: "", from: { lat: from[0], lon: from[1] }, to: { lat: to[0], lon: to[1] }, after: nowS, last: true,
    itineraries: [{
      depart_at: legs[0].depart_at, arrive_at: ride.arrive_at, duration_s: ride.arrive_at - legs[0].depart_at,
      transfers: 0, walk_m: withWalk ? 80 : 0, modes: ["bus"], legs,
    }],
    walk_only: null,
    lines: { "oasa:040": { id: "oasa:040", mode: "bus", label: "040", name: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", name_en: null, color: "#153ce0", text_color: "#ffffff", source: "oasa" } },
    stops: {
      [`oasa:${fromId}`]: { id: `oasa:${fromId}`, name: STATIC.stops[fromId].name, name_en: null, lat: from[0], lon: from[1], modes: ["bus"], lines: ["oasa:040"], source: "oasa" },
      [`oasa:${toId}`]: { id: `oasa:${toId}`, name: STATIC.stops[toId].name, name_en: null, lat: to[0], lon: to[1], modes: ["bus"], lines: ["oasa:040"], source: "oasa" },
    },
    sources: [{ id: "oasa", state: "ok", updated_at: nowS }],
  };
}

type GeoFix = { lat: number; lon: number; acc?: number; speed?: number };
async function geoStub(page: Page, initial: GeoFix) {
  await page.addInitScript((fix: GeoFix) => {
    let cur = fix;
    const w = window as unknown as { __geo: { set: (f: GeoFix) => void } };
    w.__geo = { set: (f: GeoFix) => { cur = f; } };
    navigator.permissions.query = async () => ({ state: "granted" }) as PermissionStatus;
    navigator.geolocation.getCurrentPosition = ok => {
      ok({
        coords: { latitude: cur.lat, longitude: cur.lon, accuracy: cur.acc ?? 8, heading: 0, speed: cur.speed ?? 5 },
        timestamp: Date.now(),
      } as GeolocationPosition);
    };
  }, initial);
}
async function setFix(page: Page, fix: GeoFix) {
  await page.evaluate(f => (window as unknown as { __geo: { set: (x: GeoFix) => void } }).__geo.set(f), fix);
  await page.clock.fastForward(5000);   // due the next 5 s Locator poll in one step (cheap under fake time)
}

async function plan(page: Page) {
  await page.goto("/athens/");
  await page.getByRole("button", { name: "Διαδρομή: ποιες γραμμές με πάνε" }).click();
  for (const [field, name] of [["Από", "Σύνταγμα"], ["Προς", "Κηφισιά"]] as const) {
    const input = page.getByRole("combobox", { name: field });
    await input.click();
    await input.fill(name);
    await expect(page.getByRole("option").first()).toContainText(/M\d/);
    await input.press("Enter");
  }
}

async function startFollow(page: Page) {
  await expect(page.locator(".cards .card").first()).toBeVisible();
  await page.locator(".cards .card").first().click();
  await page.getByRole("button", { name: /Ακολούθησέ τη/ }).click();
  await expect(page.locator(".follow-card")).toBeVisible();
}

async function markerGap(page: Page) {
  const me = await page.locator(".me").boundingBox();
  const bus = await page.locator(".bus").first().boundingBox();
  if (!me || !bus) return Infinity;
  return Math.hypot((me.x + me.width / 2) - (bus.x + bus.width / 2), (me.y + me.height / 2) - (bus.y + bus.height / 2));
}

test.beforeEach(({ net }) => net.answer(geocoder, { type: "FeatureCollection", features: [] }));

test("#127 device GPS reports the next stop, stops left and ETA on the followed ride and fires get-off prompts", async ({ page, net }) => {
  await net.replay("athens-line");
  const nowS = Math.floor(REC.recordedAt / 1000);
  const fromIdx = 20, toIdx = 26;
  const startStop = VARIANT.stops[22], laterStop = VARIANT.stops[24];
  const start = stopPt(startStop), later = stopPt(laterStop), target = stopPt(VARIANT.stops[toIdx]);
  await geoStub(page, { lat: start[0], lon: start[1], acc: 8, speed: 5 });
  net.answer(PLAN, planFor(fromIdx, toIdx, nowS, false));
  await plan(page);
  await startFollow(page);

  const box = page.locator(".follow-card");
  const progress = box.locator(".rprogress");
  await expect(progress).toBeVisible();
  await expect(progress).toContainText("Επόμενη στάση:");
  await expect(progress).toContainText("στάσεις ακόμη");
  await expect(progress).toContainText(/~\d+′/);
  const before = await progress.innerText();
  const beforeLeft = Number((before.match(/(\d+) στάσεις ακόμη/) ?? [])[1]);
  expect(beforeLeft).toBeGreaterThan(1);

  // A forward fix reduces stops left and moves the next stop.
  await setFix(page, { lat: later[0], lon: later[1], acc: 8, speed: 5 });
  await expect(progress).not.toHaveText(before);
  const after = await progress.innerText();
  const afterLeft = Number((after.match(/(\d+) στάσεις ακόμη/) ?? [])[1]);
  expect(afterLeft).toBeLessThan(beforeLeft);

  // An inaccurate fix is rejected: no device progress.
  await setFix(page, { lat: later[0], lon: later[1], acc: 70, speed: 5 });
  await expect(progress).toHaveCount(0);

  // One stop before the alighting stop: get-off-next.
  const almost = pointAtAlong(alongOfStop(VARIANT.stops[toIdx]) - 90);
  await setFix(page, { lat: almost[0], lon: almost[1], acc: 8, speed: 5 });
  await expect(progress).toBeVisible();
  await expect(progress).toContainText("1 στάση ακόμη");
  const nextAlert = box.locator(".alight");
  await expect(nextAlert).toHaveAttribute("role", "alert");
  await expect(nextAlert).toContainText("Επόμενη στάση:");

  // At the alighting stop: get-off-now.
  await setFix(page, { lat: target[0], lon: target[1], acc: 8, speed: 5 });
  await expect(box.locator(".alight.now")).toContainText("Κατέβα τώρα:");
  expect(net.missing.filter(u => !/fonts|sprites|vehicles\/tiles|v2\/stops\//.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});

test("#128 the onboard bus marker fuses with the rider's device fix and keeps the backend marker otherwise", async ({ page, net }) => {
  await net.replay("athens-line");
  const nowS = Math.floor(REC.recordedAt / 1000);
  const fromIdx = 27, toIdx = 35, riderIdx = 29;
  const rider = stopPt(VARIANT.stops[riderIdx]), backend = pointBack(rider, 300);
  // The recorded 040 feed names a temporary pattern id (5512) while route_code keeps the static variant (3922).
  const vehicle = {
    id: "e2e-bus", lat: backend[0], lon: backend[1], bearing: 0, position_at: nowS - 120, route_code: VARIANT_ID,
    variant: "5512", trip_id: "e2e-trip", trip_label: "040", delay_s: 0, next_stop_id: null, speed: 0,
    path: null, path_beyond: null, path_stops: null, path_speeds: null, along_m: null,
  };
  net.edit(/\/v1\/lines\/040$/, b => ({ ...b, updated_at: nowS, next_update_at: nowS + 30, vehicles: [vehicle] }));
  await geoStub(page, { lat: rider[0], lon: rider[1], acc: 8, speed: 5 });
  net.answer(PLAN, planFor(fromIdx, toIdx, nowS, true));
  await plan(page);
  await startFollow(page);
  await expect(page.locator(".bus")).toHaveCount(1);
  await page.clock.runFor(1000);

  // Step 1 is the walk: not onboard, so the bus marker stays at its backend place, far from the rider.
  await expect(page.locator(".rprogress")).toHaveCount(0);
  expect(await markerGap(page)).toBeGreaterThan(35);

  // Step 2 is the ride: with the rider on the route, the stale marker fuses to the rider.
  await page.locator(".follow-card").getByRole("button", { name: /Επόμενο βήμα/ }).click();
  await expect(page.locator(".rprogress")).toBeVisible();
  await page.clock.runFor(500);
  await expect.poll(() => markerGap(page)).toBeLessThan(20);

  // An off-route fix keeps the normal backend marker (and drops device progress).
  await setFix(page, { lat: rider[0] + 0.02, lon: rider[1], acc: 8, speed: 5 });
  await expect(page.locator(".rprogress")).toHaveCount(0);
  await page.clock.runFor(500);
  await expect.poll(() => markerGap(page)).toBeGreaterThan(35);
  expect(net.missing.filter(u => !/fonts|sprites|vehicles\/tiles|v2\/stops\//.test(u))).toEqual([]);
  expect(net.errors.filter(e => !e.includes("404"))).toEqual([]);
});
