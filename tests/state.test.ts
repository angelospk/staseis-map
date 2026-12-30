import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PALETTE } from "../src/lib/lineColors";
import { AppState, type TripFollow } from "../src/lib/state.svelte";
import { fetchLines } from "../src/lib/api";
import { busStopCard, routeCard, stationCard } from "../src/lib/legacy";
import type { MetroData } from "../src/lib/metro";

vi.stubGlobal("history", { state: null, replaceState: () => {} });
vi.stubGlobal("location", { pathname: "/", search: "", hash: "" });

describe("AppState line removal", () => {
  it("clears selection and focus when the backend says the line does not exist (404)", () => {
    const app = new AppState();
    app.selected = ["040", "550"];
    app.selectRoute("040", "5512");
    app.setFocus("040", ["5512", "5535"]);
    (app as unknown as { onPollState(id: string, s: string): void }).onPollState("040", "unknown");
    expect(app.selected).toEqual(["550"]);
    expect(app.selection).toBeNull();
    expect(app.focus).toEqual({});
  });
});

describe("AppState city focus (temporary line)", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));   // requests never settle in these tests
  const hook = (app: AppState) => app as unknown as { onData(id: string, d: unknown): void };

  it("shows a clicked city vehicle's line in detail without touching the picks, until unfocus", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.selectCityVehicle("Α1", "5");
    expect(app.tempLine).toBe("Α1");
    expect(app.detailLines).toEqual(["040", "Α1"]);
    expect(app.selected).toEqual(["040"]);
    expect(app.selection).toEqual({ kind: "vehicle", line: "Α1", id: "5" });
    app.clearSelection();
    expect(app.tempLine).toBeNull();
    expect(app.detailLines).toEqual(["040"]);
  });

  it("uses no temporary line for a picked line, and replaces it on the next click", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.selectCityVehicle("040", "1");
    expect(app.tempLine).toBeNull();
    app.selectCityVehicle("Α1", "5");
    app.selectCityVehicle("550", "7");
    expect(app.tempLine).toBe("550");
    app.selectVehicle("040", "1");
    expect(app.tempLine).toBeNull();
  });

  it("keeps the line when the user picks it", () => {
    const app = new AppState();
    app.selectCityVehicle("Α1", "5");
    app.toggleLine("Α1");
    expect(app.selected).toEqual(["Α1"]);
    expect(app.tempLine).toBeNull();
    expect(app.selection).toEqual({ kind: "vehicle", line: "Α1", id: "5" });
  });

  it("keeps a pinned line on the map after its card is closed, and unpins it with the same button", () => {
    const app = new AppState();
    app.selectCityVehicle("Α1", "5");
    app.toggleLine("Α1");   // the card's pin
    app.clearSelection();   // the card's ×
    expect(app.selected).toEqual(["Α1"]);
    expect(app.tempLine).toBeNull();
    app.selectVehicle("Α1", "5");
    app.toggleLine("Α1");   // pressed again
    expect(app.selected).toEqual([]);
    expect(app.selection).toBeNull();
  });

  it("unfocuses when the vehicle leaves its line's data or the city layer is turned off", () => {
    const app = new AppState();
    app.selectCityVehicle("Α1", "5");
    hook(app).onData("Α1", { line: "Α1", updated_at: 1, next_update_at: 31, vehicles: [] });
    expect(app.selection).toBeNull();
    expect(app.tempLine).toBeNull();
    app.selectCityVehicle("Α1", "5");
    app.setCityOn(false);
    expect(app.tempLine).toBeNull();
    expect(app.cityOn).toBe(false);
  });

  it("drops the temporary line when a picked line's vehicle is clicked on the city layer", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.selectCityVehicle("Α1", "5");
    app.selectCityVehicle("040", "1");
    expect(app.tempLine).toBeNull();
    expect(app.detailLines).toEqual(["040"]);
  });

  it("forgets a closed line's data, so a reopened line stays on the city layer until fresh data", () => {
    const app = new AppState();
    app.selectCityVehicle("Α1", "5");
    hook(app).onData("Α1", { line: "Α1", updated_at: 1, next_update_at: 31, vehicles: [{ id: "5" }] });
    expect(app.cityExclude.has("Α1")).toBe(true);
    app.clearSelection();
    expect(app.live["Α1"]).toBeUndefined();
    app.selectCityVehicle("Α1", "5");
    expect(app.cityExclude.has("Α1")).toBe(false);
  });

  it("keeps the selected vehicle when its trip leaves the focused direction (the bus turned at the terminus)", () => {
    const app = new AppState();
    app.statics = { ...app.statics, "Α7": { variants: { "2085": {}, "2086": {} } } as never };
    app.openLineAt("Α7", ["2085"], "61195");   // the stop card's arrival: the line focused on its direction
    app.selectCityVehicle("Α7", "61195");
    const feed = (variant: string) => hook(app).onData("Α7", { line: "Α7", updated_at: 1, next_update_at: 31,
      vehicles: [{ id: "61195", variant }, { id: "61219", variant: "2086" }] });
    feed("2086");
    expect(app.selectedVehicle?.v.id).toBe("61195");
    expect(app.vehicles.map(p => p.v.id)).toEqual(["61195"]);   // the other 2086 bus stays hidden
    // The user focusing the other direction still lets go of the vehicle.
    feed("2085");
    app.setFocus("Α7", ["2086"]);
    expect(app.selection).toBeNull();
  });

  it("forgets a deselected pick's data too", () => {
    const app = new AppState();
    app.toggleLine("040");
    hook(app).onData("040", { line: "040", updated_at: 1, next_update_at: 31, vehicles: [] });
    app.toggleLine("040");
    expect(app.live["040"]).toBeUndefined();
  });
});

describe("AppState line colours", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));

  it("gives each detail line its own palette colour, kept while it stays", () => {
    const app = new AppState();
    app.selected = ["040", "550"];
    const c550 = app.lineColor("550");
    expect(app.lineColor("040")).toEqual(PALETTE[0]);
    expect(c550).toEqual(PALETTE[1]);
    app.selected = ["550"];
    expect(app.lineColor("550")).toEqual(c550);
  });

  it("keeps the colour of a line shown from the city layer when the user picks it", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.selectCityVehicle("Α1", "5");
    const c = app.lineColor("Α1");
    expect(c).toEqual(PALETTE[1]);
    app.toggleLine("Α1");
    expect(app.selected).toEqual(["040", "Α1"]);
    expect(app.lineColor("Α1")).toEqual(c);
  });

  it("uses the operator colour for a line not on the map", () => {
    const app = new AppState();
    app.lines = [{ id: "040", name: "x", color: "#153ce0", text_color: "#ffffff" } as never];
    expect(app.lineColor("040")).toEqual({ bg: "#153ce0", fg: "#ffffff" });
  });
});

describe("AppState rail and favourites", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  });
  const fresh = () => { mem.clear(); return new AppState(); };

  it("shows one rail line at a time, in place of any other card", () => {
    const app = fresh();
    app.selectStation("ΟΜΟΝΟΙΑ");
    app.selectRailLine({ kind: "metro", id: "M2" });
    expect(app.railLine).toEqual({ kind: "metro", id: "M2" });
    expect(app.metroStation).toBeNull();
    app.selectTrain({ kind: "metro", id: "t1" });
    expect(app.railLine).toBeNull();
    app.selectRailLine({ kind: "suburban", id: "c1" });
    expect(app.train).toBeNull();
    app.selectCityVehicle("040", "1");
    expect(app.railLine).toBeNull();
  });

  it("a tapped station and a selected vehicle exclude each other", () => {
    const app = fresh();
    app.selectStation("ΟΜΟΝΟΙΑ");
    expect(app.metroStation).toBe("ΟΜΟΝΟΙΑ");
    app.selectCityVehicle("040", "1");
    expect(app.metroStation).toBeNull();
    app.selectStation("ΟΜΟΝΟΙΑ");
    expect(app.selection).toBeNull();
  });

  it("turning the trains off closes every rail card, and is remembered", () => {
    mem.clear();
    const app = fresh();
    expect(app.trainsOn).toBe(true);
    app.selectRailLine({ kind: "metro", id: "M1" });
    app.setTrainsOn(false);
    expect(app.railLine).toBeNull();
    app.selectStation("ΟΜΟΝΟΙΑ");
    app.setTrainsOn(false);
    expect(app.metroStation).toBeNull();
    expect(new AppState().trainsOn).toBe(false);
  });

  it("stars and unstars lines, and remembers them", () => {
    const app = fresh();
    app.toggleFavorite("040");
    app.toggleFavorite("550");
    app.toggleFavorite("040");
    expect(app.favorites).toEqual(["550"]);
    expect(new AppState().favorites).toEqual(["550"]);
  });

  it("shows all favourites at once, up to the line limit, keeping the picks", () => {
    const app = fresh();
    app.lines = ["1", "2", "3", "4", "5", "6"].map(id => ({ id, name: id, color: "#000", text_color: "#fff" })) as never;
    app.selected = ["1"];
    for (const id of ["2", "3", "4", "5", "6"]) app.toggleFavorite(id);
    app.showFavorites();
    expect(app.selected).toEqual(["1", "2", "3", "4", "5"]);
    expect(app.notice).toMatch(/4 από τις 5/);
  });

  it("frames all the added favourites at once", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const app = fresh();
    // Line ids no other test used: fetchLineStatic keeps one request per line for the whole run.
    app.lines = ["F1", "F2"].map(id => ({ id, name: id, color: "#000", text_color: "#fff" })) as never;
    const fits: string[][] = [];
    app.fit = ids => fits.push(ids);
    app.toggleFavorite("F1");
    app.toggleFavorite("F2");
    app.showFavorites();
    await new Promise(r => setTimeout(r, 0));
    expect(fits).toEqual([["F1", "F2"]]);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });
});

describe("AppState line card framing", () => {
  it("frames the whole line when its route card opens from a vehicle's card (variant known)", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ line: "R7", variants: { v1: { stops: [] } }, stops: {} }))));
    const app = new AppState();
    const fits: string[][] = [];
    app.fit = ids => fits.push(ids);
    const c = routeCard("R7", "v1");
    app.stack = [c];
    (app as unknown as { show(c: unknown): void }).show(c);
    expect(app.selection).toEqual({ kind: "route", line: "R7", variant: "v1" });
    await new Promise(r => setTimeout(r, 0));
    expect(fits).toEqual([["R7"]]);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });
});

describe("AppState trip", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const trip = (...ids: string[]) => ids.map(id => ({ id, variants: [`${id}-v`] }));

  it("replaces the picks with the trip's lines, each focused on its serving variants", () => {
    const app = new AppState();
    app.selected = ["040", "550"];
    app.setFocus("550", ["x"]);
    app.selectRoute("040", "5512");
    app.selectCityVehicle("Α1", "5");
    app.metroStation = "ΟΜΟΝΟΙΑ";
    const left = app.showTrip(trip("550", "Β2"));
    expect(left).toEqual([]);
    expect(app.selected).toEqual(["550", "Β2"]);
    expect(app.focus).toEqual({ "550": ["550-v"], "Β2": ["Β2-v"] });
    expect(app.tempLine).toBeNull();
    expect(app.selection).toBeNull();
    expect(app.metroStation).toBeNull();
  });

  it("keeps the first 5 lines and returns the rest", () => {
    const app = new AppState();
    expect(app.showTrip(trip("1", "2", "3", "4", "5", "6", "7"))).toEqual(["6", "7"]);
    expect(app.selected).toEqual(["1", "2", "3", "4", "5"]);
    expect(app.notice).toMatch(/6, 7/);
  });

  it("keeps a temporary line that the trip uses, now as a pick", () => {
    const app = new AppState();
    app.selectCityVehicle("Α1", "5");
    app.showTrip(trip("Α1"));
    expect(app.selected).toEqual(["Α1"]);
    expect(app.tempLine).toBeNull();
  });

  it("changes nothing for a trip with no lines", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.showTrip([]);
    expect(app.selected).toEqual(["040"]);
  });

  it("frames only the latest trip's lines", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const app = new AppState();
    const fits: string[][] = [];
    app.fit = ids => fits.push(ids);
    app.showTrip(trip("T1"));
    app.showTrip(trip("T2"));
    await new Promise(r => setTimeout(r, 0));
    expect(fits).toEqual([["T2"]]);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("a planner line that the rider toggles by hand is theirs: dropTripLines leaves it", () => {
    const app = new AppState();
    app.showTrip(trip("550", "Β2"));
    app.toggleLine("550");
    app.toggleLine("550");
    app.dropTripLines();
    expect(app.selected).toEqual(["550"]);
  });

  it("clearTrip removes a timed trip, its ends, stops and planner-chosen lines from the map", () => {
    const app = new AppState();
    app.tripEnds = { from: [37.98, 23.73], to: [38.07, 23.8] };
    app.showPlan({ type: "FeatureCollection", features: [] });
    app.tripStops = [{ name: "Σύνταγμα", at: [37.975, 23.735] }];
    app.tripPreviewLeg = 1;
    app.clearTrip();
    expect(app.tripPlan).toBeNull();
    expect(app.tripEnds).toBeNull();
    expect(app.tripStops).toEqual([]);
    expect(app.tripPreviewLeg).toBeNull();
    expect(app.tripFocus).toBe(false);
  });

  it("clearTrip removes the lines that the planner put on the map", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.tripEnds = { from: [37.98, 23.73], to: [38.07, 23.8] };
    app.showTrip(trip("550", "Β2"));
    app.tripStops = [{ name: "Α", at: [37.98, 23.73] }];
    app.clearTrip();
    expect(app.selected).toEqual([]);
    expect(app.focus).toEqual({});
    expect(app.tripStops).toEqual([]);
    expect(app.tripEnds).toBeNull();
    expect(app.tripLineFocus).toBe(false);
  });

  it("stopTripFollow clears the followed route as well as polling and live data", () => {
    const app = new AppState();
    app.tripEnds = { from: [37.97, 23.7], to: [37.98, 23.7] };
    app.showPlan({ type: "FeatureCollection", features: [] });
    app.tripStops = [{ name: "Α", at: [37.97, 23.7] }];
    app.startTripFollow({
      it: { depart_at: 0, arrive_at: 600, duration_s: 600, transfers: 0, walk_m: 0, modes: ["bus"],
        legs: [{ kind: "ride", line: "oasa:040", mode: "bus", depart_at: 0, arrive_at: 600,
          from: { stop: "oasa:a", lat: 37.97, lon: 23.7 }, to: { stop: "oasa:b", lat: 37.98, lon: 23.7 },
          shape: [[37.97, 23.7], [37.98, 23.7]] }] },
      steps: [], r: {}, itKey: "k", from: "A", to: "B", share: {}, shareText: "", remindKey: "k", remindAt: 0, remindText: "",
    } as unknown as Omit<TripFollow, "active" | "preview" | "camera">);
    expect(app.tripFocus).toBe(true);
    app.stopTripFollow();
    expect(app.tripFollow).toBeNull();
    expect(app.tripPlan).toBeNull();
    expect(app.tripEnds).toBeNull();
    expect(app.tripStops).toEqual([]);
    expect(app.tripFocus).toBe(false);
  });
});

describe("AppState followed rides with device GPS", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const hook = (app: AppState) => app as unknown as { onData(id: string, d: unknown): void };
  const feed = (line: string) => ({
    line, updated_at: 100, next_update_at: 130,
    vehicles: [{ id: "1", line, lat: 37.971, lon: 23.7, bearing: 0, position_at: 100, route_code: "v", variant: "v",
      trip_id: "t", trip_label: "040", delay_s: 0, next_stop_id: null, speed: 5, path: null, path_beyond: null,
      path_stops: null, path_speeds: null, along_m: null }],
  });
  const follow = (line = "oasa:040") => ({
    it: { depart_at: 0, arrive_at: 600, duration_s: 600, transfers: 0, walk_m: 0, modes: ["bus"],
      legs: [{ kind: "ride", line, mode: "bus", depart_at: 0, arrive_at: 600,
        from: { stop: "oasa:a", lat: 37.97, lon: 23.7 }, to: { stop: "oasa:b", lat: 37.98, lon: 23.7 },
        shape: [[37.97, 23.7], [37.98, 23.7]] }] },
    steps: [], r: {}, itKey: "k", from: "A", to: "B", share: {}, shareText: "", remindKey: "k", remindAt: 0, remindText: "",
  }) as unknown as Omit<TripFollow, "active" | "preview" | "camera">;

  it("keeps a followed bus line live when its pick closes, and closes it when follow ends", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.startTripFollow(follow());
    hook(app).onData("040", feed("040"));
    expect(app.live["040"]).toBeDefined();
    app.toggleLine("040");
    expect(app.selected).toEqual([]);
    expect(app.live["040"]).toBeDefined();
    app.stopTripFollow();
    expect(app.live["040"]).toBeUndefined();
  });

  it("keeps a followed bus line live when a temporary city-vehicle card closes, then closes it", () => {
    const app = new AppState();
    app.startTripFollow(follow());
    hook(app).onData("040", feed("040"));
    app.selectCityVehicle("040", "1");
    expect(app.tempLine).toBe("040");
    app.clearSelection();
    expect(app.tempLine).toBeNull();
    expect(app.live["040"]).toBeDefined();
    app.stopTripFollow();
    expect(app.live["040"]).toBeUndefined();
  });

  it("clears a line's direction filter when unpicking a followed bus, and keeps it live", () => {
    const app = new AppState();
    app.selected = ["040"];
    app.statics = { "040": { id: "040", variants: {
      v: { headsign: "B", direction: 0, stops: ["a", "b"], shape: [[37.97, 23.7], [37.98, 23.7]] },
      x: { headsign: "A", direction: 0, stops: ["b", "a"], shape: [[37.98, 23.7], [37.97, 23.7]] },
    }, stops: { a: { name: "A", lat: 37.97, lon: 23.7 }, b: { name: "B", lat: 37.98, lon: 23.7 } } } } as never;
    app.startTripFollow(follow());
    hook(app).onData("040", feed("040"));
    app.setFocus("040", ["x"]);
    expect(app.vehicles).toEqual([]);
    app.toggleLine("040");
    expect(app.selected).toEqual([]);
    expect(app.focus).toEqual({});
    expect(app.live["040"]).toBeDefined();
    expect(app.vehicles.map(p => p.v.id)).toEqual(["1"]);
  });

  it("measures GPS fix freshness with the device clock, not corrected server clock skew", () => {
    const app = new AppState();
    app.statics = { "040": { id: "040", variants: { v: { headsign: "B", direction: 0, stops: ["a", "b"],
      shape: [[37.97, 23.7], [37.98, 23.7]] } }, stops: { a: { name: "A", lat: 37.97, lon: 23.7 }, b: { name: "B", lat: 37.98, lon: 23.7 } } } } as never;
    const clock = (app as unknown as { clock: { observe(...args: number[]): void } }).clock;
    clock.observe(1090, 1060, 1_000_000, 1_000_000);   // server clock sits 60 s ahead of the device
    expect(app.serverMs()).toBeGreaterThan(Date.now() + 50_000);
    const fix = { pos: [23.7, 37.9705] as [number, number], acc: 8, at: Date.now(), speed: 5, heading: 0 };
    expect(app.riderProgress("040", "v", fix, 0, 1)).not.toBeNull();
    expect(app.riderProgress("040", "v", { ...fix, at: Date.now() - 31_000 }, 0, 1)).toBeNull();
  });
});

describe("trip result buttons", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const t = (line: string) => ({ line, walk: 0, stops: 1, min: 0, variants: [{ id: `${line}-v`, i: 0, j: 1, from: 0, to: 1, walk: 0, stops: 1, ride: 0, min: 0 }] });

  it("shows a line again in the trip's direction, and hides it", async () => {
    const { toggleTripLine } = await import("../src/lib/trip");
    const app = new AppState();
    app.showTrip([{ id: "R1", variants: ["R1-v"] }]);
    toggleTripLine(app, t("R1"));
    expect(app.selected).toEqual([]);
    toggleTripLine(app, t("R1"));
    expect(app.selected).toEqual(["R1"]);
    expect(app.focus).toEqual({ R1: ["R1-v"] });
  });

  it("leaves the picks and focus alone when the line limit is reached", async () => {
    const { toggleTripLine } = await import("../src/lib/trip");
    const app = new AppState();
    app.showTrip(["1", "2", "3", "4", "5"].map(id => ({ id, variants: [] })));
    toggleTripLine(app, t("6"));
    expect(app.selected).toHaveLength(5);
    expect(app.focus["6"]).toBeUndefined();
  });
});

describe("AppState stop alert", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const spec = (...lines: string[]) => ({ n: 3, until: Date.now() / 1000 + 7200, label: "ΑΓΟΡΑ", lines: lines.map(line => ({ line, variants: [] })) });

  it("watches only the alert's lines that are still picked, none once all are gone", () => {
    const app = new AppState();
    app.selected = ["622", "550"];
    app.setAlert(spec("622", "550"));
    app.toggleLine("550");
    expect(app.alert?.lines.map(l => l.line)).toEqual(["622"]);
    app.toggleLine("622");
    expect(app.alert).toBeNull();
  });

  it("is gone once its time is over", () => {
    const app = new AppState();
    app.selected = ["622"];
    app.setAlert({ ...spec("622"), until: Date.now() / 1000 - 1 });
    expect(app.alert).toBeNull();
  });

  it("ends when a new trip is shown", () => {
    const app = new AppState();
    app.setAlert(spec("622"));
    app.showTrip([{ id: "622", variants: ["x"] }]);
    expect(app.alert).toBeNull();
  });

  it("keeps hits until dismissed", () => {
    const app = new AppState();
    app.alertHit({ line: "622", vehicle: "1", left: 2, stop: "s", delay_s: 120 }, "ΑΓΟΡΑ");
    expect(app.hits.map(h => h.text)).toEqual(["Το 622 είναι 2 στάσεις πριν από ΑΓΟΡΑ (καθυστέρηση 2′)."]);
    app.dismissHit(app.hits[0].id);
    expect(app.hits).toEqual([]);
  });
});

describe("AppState lines without vehicles", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const hook = (app: AppState) => app as unknown as { onData(id: string, d: unknown): void };
  const feed = (line: string, updated_at: number, vehicles: unknown[] = []) =>
    ({ line, updated_at, next_update_at: updated_at + 30, vehicles });
  const car = [{ id: "1", variant: null }];

  it("removes a picked line after two updates with no vehicles, with its focus and selection, and says so", () => {
    const app = new AppState();
    app.selected = ["040", "550"];
    app.setFocus("040", ["5513"]);
    hook(app).onData("040", feed("040", 100));
    expect(app.selected).toEqual(["040", "550"]);
    hook(app).onData("040", feed("040", 130));
    expect(app.selected).toEqual(["550"]);
    expect(app.focus).toEqual({});
    expect(app.live["040"]).toBeUndefined();
    expect(app.notice).toContain("040");
  });

  it("needs two empty updates in a row: one with vehicles in between starts over", () => {
    const app = new AppState();
    app.selected = ["040"];
    hook(app).onData("040", feed("040", 100));
    hook(app).onData("040", feed("040", 130, car));
    hook(app).onData("040", feed("040", 160));
    expect(app.selected).toEqual(["040"]);
  });

  it("counts an update once: the same data again, or older, is not a second one", () => {
    const app = new AppState();
    app.selected = ["040"];
    hook(app).onData("040", feed("040", 100));
    hook(app).onData("040", feed("040", 100));
    hook(app).onData("040", feed("040", 90));
    expect(app.selected).toEqual(["040"]);
  });

  it("a line taken off and picked again starts counting from zero", () => {
    const app = new AppState();
    app.toggleLine("040");
    hook(app).onData("040", feed("040", 100));
    app.toggleLine("040");
    app.toggleLine("040");
    hook(app).onData("040", feed("040", 130));
    expect(app.selected).toEqual(["040"]);
  });

  it("leaves the line shown from a city vehicle alone: it goes with its selection, with no count kept", () => {
    const app = new AppState();
    app.selectCityVehicle("Α1", "5");
    hook(app).onData("Α1", feed("Α1", 100));
    expect(app.tempLine).toBeNull();
    expect(app.selected).toEqual([]);
    expect(app.notice).toBeNull();
    app.toggleLine("Α1");   // picked later: no count from before
    hook(app).onData("Α1", feed("Α1", 130));
    expect(app.selected).toEqual(["Α1"]);
  });

  it("an older copy of the feed arriving late is not counted, with or without vehicles", () => {
    const app = new AppState();
    app.selected = ["040"];
    hook(app).onData("040", feed("040", 200, car));
    hook(app).onData("040", feed("040", 100));
    hook(app).onData("040", feed("040", 130));
    expect(app.selected).toEqual(["040"]);
    hook(app).onData("040", feed("040", 230));
    hook(app).onData("040", feed("040", 260));
    expect(app.selected).toEqual([]);
  });

  it("a late answer for a line that is no longer picked changes nothing", () => {
    const app = new AppState();
    app.selected = ["550"];
    hook(app).onData("040", feed("040", 100));
    hook(app).onData("040", feed("040", 130));
    expect(app.selected).toEqual(["550"]);
    expect(app.notice).toBeNull();
  });

  it("stops the stop alert of a removed line, and ends it when none is left", () => {
    const app = new AppState();
    app.selected = ["040", "550"];
    (app as unknown as { alertSpec: unknown }).alertSpec = { n: 2, until: Date.now() / 1000 + 3600, label: "Χ",
      lines: [{ line: "040", variants: [] }, { line: "550", variants: [] }] };
    expect(app.alert?.lines.map(l => l.line)).toEqual(["040", "550"]);
    hook(app).onData("040", feed("040", 100));
    hook(app).onData("040", feed("040", 130));
    expect(app.alert?.lines.map(l => l.line)).toEqual(["550"]);
    hook(app).onData("550", feed("550", 100));
    hook(app).onData("550", feed("550", 130));
    expect(app.alert).toBeNull();
  });

  it("two lines going empty together give one notice naming both", () => {
    const app = new AppState();
    app.selected = ["040", "550"];
    for (const t of [100, 130]) for (const l of app.selected.slice()) hook(app).onData(l, feed(l, t));
    expect(app.selected).toEqual([]);
    expect(app.notice).toContain("040");
    expect(app.notice).toContain("550");
  });
});

describe("AppState theme", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  // In beforeEach: a stub made while the file is collected would replace the one of the tests above.
  const mem = new Map<string, string>();
  beforeEach(() => vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  }));

  it("follows the device by default, and remembers a choice", () => {
    mem.clear();
    const app = new AppState();
    expect(app.theme).toBe("system");
    app.setTheme("dark");
    expect(app.theme).toBe("dark");
    expect(new AppState().theme).toBe("dark");
  });

  it("ignores a stored value that is not a theme", () => {
    mem.clear();
    mem.set("theme", '"sepia"');
    expect(new AppState().theme).toBe("system");
  });
});

describe("AppState other vehicles while one is selected", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const mem = new Map<string, string>();
  beforeEach(() => vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  }));

  it("dims them by default, and keeps a choice made before", () => {
    mem.clear();
    expect(new AppState().others).toBe("dim");
    mem.set("others", '"dim"');
    expect(new AppState().others).toBe("dim");
  });
});

describe("AppState canonical station links", () => {
  const metro = JSON.parse(readFileSync(resolve(process.cwd(), "public/metro.json"), "utf8")) as MetroData;

  it("resolves a canonical transfer id from a shared link", () => {
    const app = new AppState();
    app.metro = {
      source: "", lines: [], stations: [
        { name: "Νέος Κόσμος", lat: 37.9576, lon: 23.7285, lines: ["T6", "M2"] },
      ],
    };
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    const c = { kind: "stop", id: "stasy:νεοσ-κοσμοσ-tram" } as const;
    app.stack = [c];
    (app as unknown as { show(c: unknown): void }).show(c);
    expect(app.metroStation).toBe("Νέος Κόσμος");
    expect(back).not.toHaveBeenCalled();
  });

  it("resolves multi-word/hyphenated STASY stations and all 4 mode collisions without not-found", () => {
    const app = new AppState();
    app.metro = metro;
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    const show = (id: string) => {
      app.notice = null;
      const c = { kind: "stop", id } as const;
      app.stack = [c];
      (app as unknown as { show(c: unknown): void }).show(c);
    };

    // Specific user-reported stations
    show("stasy:δ.-πλακεντιασ-metro");
    expect(app.metroStation).toBe("Δ. ΠΛΑΚΕΝΤΙΑΣ");
    expect(app.notice).toBeNull();
    show("stasy:μηδειασ-μυκαλησ-tram");
    expect(app.metroStation).toBe("Μηδείας - Μυκάλης");
    expect(app.notice).toBeNull();
    // Multi-mode interchange station (M2/M3/T6) also resolves tram links
    show("stasy:συνταγμα-tram");
    expect(app.metroStation).toBe("ΣΥΝΤΑΓΜΑ");
    expect(app.notice).toBeNull();

    // All 4 metro/tram name collisions resolve to their exact mode's station
    const collisions: [string, string, string][] = [
      ["ελληνικο", "ΕΛΛΗΝΙΚΟ", "Ελληνικό"],
      ["αγια-παρασκευη", "ΑΓΙΑ ΠΑΡΑΣΚΕΥΗ", "Αγία Παρασκευή"],
      ["μοσχατο", "ΜΟΣΧΑΤΟ", "Μοσχάτο"],
      ["καλλιθεα", "ΚΑΛΛΙΘΕΑ", "Καλλιθέα"],
    ];
    for (const [base, metroName, tramName] of collisions) {
      show(`stasy:${base}-metro`);
      expect(app.metroStation).toBe(metroName);
      expect(app.notice).toBeNull();
      show(`stasy:${base}-tram`);
      expect(app.metroStation).toBe(tramName);
      expect(app.notice).toBeNull();
    }

    // All 126 STASY stops from backend stasy_stops.json (when available), else all metro.json stations
    const rtPath = resolve(process.cwd(), "../athens-transit-rt/internal/railgeo/stasy_stops.json");
    const ids = existsSync(rtPath)
      ? Object.keys((JSON.parse(readFileSync(rtPath, "utf8")) as { stops: Record<string, unknown> }).stops)
      : metro.stations.map(s => stationCard(s.name, s.lines).id);
    if (existsSync(rtPath)) expect(ids).toHaveLength(126);
    for (const id of ids) {
      show(id);
      expect(app.metroStation, id).not.toBeNull();
      expect(app.notice, id).toBeNull();
    }
    expect(back).not.toHaveBeenCalled();
  });
});

describe("AppState map-tap framing", () => {
  it("skips fit() for direct map taps (frame: false) while framing search, links, and planner", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ line: "ZL1", variants: { v1: { stops: [] } }, stops: {} }))));
    const app = new AppState();
    const fits: string[][] = [];
    app.fit = ids => fits.push(ids);
    expect(app.frameSelection).toBe(true);

    // Direct map tap opens the route without hijacking the camera.
    const c = routeCard("ZL1", "v1");
    app.open(c, { frame: false });
    expect(app.frameSelection).toBe(false);
    app.stack = [c];
    (app as unknown as { show(c: unknown): void }).show(c);
    await new Promise(r => setTimeout(r, 0));
    expect(app.selection).toEqual({ kind: "route", line: "ZL1", variant: "v1" });
    expect(fits).toEqual([]);

    // Opening from search/card/link restores normal framing.
    const c2 = routeCard("ZL2", "v1");
    app.open(c2);
    expect(app.frameSelection).toBe(true);
    app.stack = [c2];
    (app as unknown as { show(c: unknown): void }).show(c2);
    await new Promise(r => setTimeout(r, 0));
    expect(fits).toEqual([["ZL2"]]);

    // Planner preview still frames the map.
    app.showTrip([{ id: "ZL3", variants: ["v1"] }]);
    await new Promise(r => setTimeout(r, 0));
    expect(fits).toEqual([["ZL2"], ["ZL3"]]);

    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("does not frame in-card pushes, Back, or direction replacements", () => {
    const app = new AppState();
    const c = routeCard("ZL1", "v1");
    app.push(c);
    expect(app.frameSelection).toBe(false);
    app.replaceTop(routeCard("ZL1", "v2"), { frame: false });
    expect(app.frameSelection).toBe(false);
    app.back();
    expect(app.frameSelection).toBe(false);
  });

  it("autoFrame toggle restores framing for card opens and is stored as a parameter", () => {
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    });
    const app = new AppState();
    expect(app.autoFrame).toBe(false);
    app.open(routeCard("ZL1", "v1"), { frame: false });
    expect(app.frameSelection).toBe(false);

    app.setAutoFrame(true);
    expect(JSON.parse(mem.get("autoFrame")!)).toBe(true);
    app.open(routeCard("ZL1", "v1"), { frame: false });
    expect(app.frameSelection).toBe(true);
    app.push(routeCard("ZL2", "v1"), { frame: false });
    expect(app.frameSelection).toBe(true);
    app.replaceTop(routeCard("ZL2", "v2"), { frame: false });
    expect(app.frameSelection).toBe(true);
    app.back();
    expect(app.frameSelection).toBe(true);

    app.setAutoFrame(false);
    app.push(routeCard("ZL3", "v1"));
    expect(app.frameSelection).toBe(false);

    app.setAutoFrame(true);
    const reloaded = new AppState();
    expect(reloaded.autoFrame).toBe(true);
    reloaded.setAutoFrame(false);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  });

  it("focuses a studied route: a timed trip alone, a line-built planner trip keeps only its lines", () => {
    const app = new AppState();
    expect(app.tripFocus).toBe(false);
    expect(app.tripLineFocus).toBe(false);
    app.tripEnds = { from: [37.98, 23.73], to: [38.07, 23.8] };
    app.showTrip([{ id: "ZL3", variants: ["v1"] }]);
    expect(app.tripFocus).toBe(false);
    expect(app.tripLineFocus).toBe(true);
    app.showPlan({ type: "FeatureCollection", features: [] });
    expect(app.tripEnds).not.toBeNull();
    expect(app.tripFocus).toBe(true);
    expect(app.tripLineFocus).toBe(false);
    app.tripPlan = null;
    app.tripEnds = null;
    expect(app.tripFocus).toBe(false);
    expect(app.tripLineFocus).toBe(false);
  });

  it("clears card focus and restores a trip focus when cards close", () => {
    const app = new AppState();
    app.setFocus("ZL1", ["trip"]);
    app.setCardFocus("ZL1", ["card"]);
    expect(app.focus).toEqual({ ZL1: ["card"] });
    app.closeCards();
    expect(app.focus).toEqual({ ZL1: ["trip"] });
  });
});

describe("AppState metro stations", () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));

  it("can always be tapped, even after the old switch was turned off: its card replaces a route's", () => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "metroStations" ? "false" : null), setItem() {}, removeItem() {} });
    const app = new AppState();
    app.selectRoute("040", "5512");
    app.selectStation("ΟΜΟΝΟΙΑ");
    expect(app.metroStation).toBe("ΟΜΟΝΟΙΑ");
    expect(app.selection).toBeNull();
  });
});

describe("AppState push alert", () => {
  const mem = new Map<string, string>();
  const reqs: string[] = [];
  const spec = (push?: string) => ({ n: 3, until: Date.now() / 1000 + 3600, label: "ΣΤΑΣΗ", lines: [{ line: "622", variants: [{ id: "A", i: 4 }] }], ...(push ? { push } : {}) });
  const fresh = () => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => { reqs.push(`${init.method ?? "GET"} ${url}`); return new Promise(() => {}); });
    return new AppState();
  };

  it("shows a push alert even with its lines off the map, and keeps it through a reload until it ends", () => {
    mem.clear();
    const app = fresh();
    app.setAlert(spec("abc"));
    expect(app.alert?.push).toBe("abc");
    expect(fresh().alert?.push).toBe("abc");
    mem.set("pushAlert", JSON.stringify({ ...spec("old"), until: Date.now() / 1000 - 1 }));
    expect(fresh().alert).toBeNull();
  });

  it("keeps a recurring push alert through a reload and cancels it by id", () => {
    mem.clear();
    reqs.length = 0;
    const app = fresh();
    const rep = { days: 31, start: 630, len: 60 };
    app.setAlert({ ...spec("abc"), until: 0, rep, everyBus: false });
    expect(app.alert).toMatchObject({ push: "abc", rep, everyBus: false });
    expect(fresh().alert).toMatchObject({ push: "abc", rep });
    app.setAlert(null);
    expect(reqs.filter(r => r.startsWith("DELETE"))).toEqual([expect.stringMatching(/\/alerts\/abc$/)]); 
  });

  it("stops the server's alert when cancelled or replaced by a new trip", () => {
    mem.clear();
    reqs.length = 0;
    const app = fresh();
    app.setAlert(spec("abc"));
    app.setAlert(null);
    expect(reqs.filter(r => r.startsWith("DELETE"))).toEqual([expect.stringMatching(/\/alerts\/abc$/)]);
    expect(mem.get("pushAlert") ?? "null").toBe("null");
    app.setAlert(spec("def"));
    app.showTrip([{ id: "550", variants: ["x"] }]);
    expect(reqs.filter(r => r.startsWith("DELETE")).at(-1)).toMatch(/\/alerts\/def$/);
  });

  it("keeps the old rule for an in-page alert: only lines on the map", () => {
    mem.clear();
    const app = fresh();
    app.setAlert(spec());
    expect(app.alert).toBeNull();
  });
});

// A link to a stop or a line that does not exist: a notice, and the card leaves the history, so the URL is not stale.
describe("AppState unknown card from a link", () => {
  const show = (app: AppState, c: unknown) => (app as unknown as { show(c: unknown): void }).show(c);
  const tick = () => new Promise(r => setTimeout(r, 0));

  it("goes Back from a bus stop that is not in the stop index", async () => {
    const app = new AppState();
    app.stopIx = { s: [] } as unknown as AppState["stopIx"];
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    const c = busStopCard("99999999", "");
    app.stack = [c];
    show(app, c);
    await tick();
    expect(app.notice).toContain("Η στάση δεν βρέθηκε");
    expect(back).toHaveBeenCalledOnce();
  });

  it("goes Back from a line route that does not exist", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status: 404 })));
    const app = new AppState();
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    const c = routeCard("QA-NO-LINE", "");
    app.stack = [c];
    show(app, c);
    await tick(); await tick();
    expect(app.notice).toContain("Άγνωστη γραμμή");
    expect(back).toHaveBeenCalledOnce();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  // Offline is not «unknown»: the card stays, and shows its own load error.
  it("keeps a line route's card when the line file fails to load (offline)", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    const app = new AppState();
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    const c = routeCard("QA-OFFLINE-LINE", "");
    app.stack = [c];
    show(app, c);
    await tick(); await tick();
    expect(app.notice ?? "").not.toContain("Άγνωστη γραμμή");
    expect(back).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("keeps a bus stop's card when the stop index fails to load", async () => {
    const app = new AppState();
    app.loadStops = () => Promise.resolve(null);
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    const c = busStopCard("10001", "");
    app.stack = [c];
    show(app, c);
    await tick();
    expect(app.notice ?? "").not.toContain("δεν βρέθηκε");
    expect(back).not.toHaveBeenCalled();
  });
});

// The «no connection» notice comes from the status call (every 60 s); data that arrives proves the server is reached.
describe("AppState connection notice", () => {
  it("clears the no-connection flag as soon as a line's data arrives", () => {
    const app = new AppState();
    app.statusFailed = true;
    (app as unknown as { onData(id: string, d: unknown): void }).onData("040", { line: "040", updated_at: 1, next_update_at: 2, vehicles: [] });
    expect(app.statusFailed).toBe(false);
  });

  // Opened offline: the line index and a line's route file failed once. Data coming back asks for them again.
  it("asks again for the line index and a line's static file that failed, once data arrives", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (u: string) => { urls.push(u); return new Promise(() => {}); });
    const app = new AppState();
    app.linesFailed = true;
    (app as unknown as { onData(id: string, d: unknown): void }).onData("QA-RETRY", { line: "QA-RETRY", updated_at: 1, next_update_at: 2, vehicles: [] });
    expect(urls.some(u => u.endsWith("/lines.json"))).toBe(true);
    expect(urls.some(u => u.endsWith("/lines/QA-RETRY.json"))).toBe(true);
  });

  // A status call sent before the data came back, failing after it: old news, not a lost connection.
  it("ignores a status failure from a call sent before data arrived", async () => {
    let fail!: (r: Response) => void;
    vi.stubGlobal("fetch", (u: string) => new Promise<Response>(r => { if (u.endsWith("/v1/status")) fail = r; }));
    const app = new AppState();
    const pending = (app as unknown as { refreshStatus(): Promise<void> }).refreshStatus();
    (app as unknown as { onData(id: string, d: unknown): void }).onData("040", { line: "040", updated_at: 1, next_update_at: 2, vehicles: [] });
    fail(new Response("", { status: 502 }));
    await pending;
    expect(app.statusFailed).toBe(false);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });
});

describe("AppState static data revalidation", () => {
  const tick = () => new Promise(r => setTimeout(r, 0));
  it("revalidates the line index and already-loaded line files when the status GTFS version changes", async () => {
    let ver = "v1", linesCalls = 0, staticCalls = 0, offline = false, staticDown = false;
    const linesBody = (v: string) => ({ gtfs_version: v, lines: [{ id: "QA-RV", name: `N-${v}`, name_en: "", color: "#000000", text_color: "#ffffff", kind: "bus" }] });
    const staticBody = (v: string) => ({ id: "QA-RV", variants: { v1: { headsign: `H-${v}`, direction: 0, shape: [], stops: [] } }, stops: {} });
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("/lines.json")) {
        linesCalls++;
        if (offline) throw new TypeError("offline");
        return new Response(JSON.stringify(linesBody(ver)), { status: 200 });
      }
      if (u.endsWith("/lines/QA-RV.json")) {
        staticCalls++;
        if (offline || staticDown) return new Response("", { status: 503 });
        return new Response(JSON.stringify(staticBody(ver)), { status: 200 });
      }
      if (u.endsWith("/v1/status")) return new Response(JSON.stringify({ ok: true, gtfs_version: ver, gtfs_expires: "2027-01-01", updated_at: 1, lines_active: 1, budget_rps: 4 }), { status: 200 });
      return new Response("no", { status: 404 });
    });
    await fetchLines(true);   // replace any pending memo left by an earlier test
    const app = new AppState();
    const priv = app as unknown as { loadLines(): void; loadStatic(id: string): void; refreshStatus(): Promise<void> };
    priv.loadLines();
    priv.loadStatic("QA-RV");
    for (let i = 0; i < 6; i++) await tick();
    expect(app.lines[0].name).toBe("N-v1");
    expect(app.statics["QA-RV"].variants.v1.headsign).toBe("H-v1");
    expect([linesCalls, staticCalls]).toEqual([1, 1]);
    // Same GTFS version: nothing is re-fetched.
    await priv.refreshStatus();
    for (let i = 0; i < 6; i++) await tick();
    expect([linesCalls, staticCalls]).toEqual([1, 1]);
    // A new version while offline: the old line index and consumed route file stay.
    ver = "v2"; offline = true;
    await priv.refreshStatus();
    for (let i = 0; i < 6; i++) await tick();
    expect(app.lines[0].name).toBe("N-v1");
    expect(app.statics["QA-RV"].variants.v1.headsign).toBe("H-v1");
    expect(linesCalls).toBe(2);
    // Back online, but the static host is down: the index updates, the old route file stays and retries.
    offline = false; staticDown = true;
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(app.lines[0].name).toBe("N-v2");
    expect(app.statics["QA-RV"].variants.v1.headsign).toBe("H-v1");
    expect([linesCalls, staticCalls]).toEqual([3, 2]);
    expect(app.staticEpoch).toBe(1);
    // The next status check has the same version and retries the pending consumed file.
    staticDown = false;
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(app.statics["QA-RV"].variants.v1.headsign).toBe("H-v2");
    expect([linesCalls, staticCalls]).toEqual([3, 3]);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("retries a stale lines.json on the next status check without an immediate loop", async () => {
    let linesVersion = "v1", linesCalls = 0;
    const linesFor = (ver: string) => ({ gtfs_version: ver, lines: [{ id: "QA-LAG", name: ver === "v2" ? "new" : "old", name_en: "", color: "#000000", text_color: "#ffffff", kind: "bus" }] });
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("/lines.json")) { linesCalls++; return new Response(JSON.stringify(linesFor(linesVersion)), { status: 200 }); }
      if (u.endsWith("/v1/status")) return new Response(JSON.stringify({ ok: true, gtfs_version: "v2", gtfs_expires: "2027-01-01", updated_at: 1, lines_active: 1, budget_rps: 4 }), { status: 200 });
      return new Response("no", { status: 404 });
    });
    await fetchLines(true);
    const app = new AppState();
    const priv = app as unknown as { loadLines(): void; refreshStatus(): Promise<void> };
    priv.loadLines();
    for (let i = 0; i < 6; i++) await tick();
    expect(app.lines[0].name).toBe("old");
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(linesCalls).toBe(2);   // one revalidation; the CDN still returned the old 200
    expect(app.lines[0].name).toBe("old");
    linesVersion = "v2";
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(linesCalls).toBe(3);   // the next status check retried and got the new version
    expect(app.lines[0].name).toBe("new");
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(linesCalls).toBe(3);   // in sync now: no extra fetch
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("keeps a consumed route file on a 404 while the line is still listed, and retries", async () => {
    let ver = "v1", staticStatus = 200, heads = "old", linesCalls = 0, staticCalls = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("/lines.json")) {
        linesCalls++;
        return new Response(JSON.stringify({ gtfs_version: ver, lines: [{ id: "QA-404", name: `N-${ver}`, name_en: "", color: "#000", text_color: "#fff", kind: "bus" }] }), { status: 200 });
      }
      if (u.endsWith("/lines/QA-404.json")) {
        staticCalls++;
        if (staticStatus !== 200) return new Response("", { status: staticStatus });
        return new Response(JSON.stringify({ id: "QA-404", variants: { v: { headsign: heads, direction: 0, shape: [], stops: [] } }, stops: {} }), { status: 200 });
      }
      if (u.endsWith("/v1/status")) return new Response(JSON.stringify({ ok: true, gtfs_version: ver, gtfs_expires: "2027-01-01", updated_at: 1, lines_active: 1, budget_rps: 4 }), { status: 200 });
      return new Response("no", { status: 404 });
    });
    await fetchLines(true);
    const app = new AppState();
    const priv = app as unknown as { loadLines(): void; loadStatic(id: string): void; refreshStatus(): Promise<void> };
    priv.loadLines();
    priv.loadStatic("QA-404");
    for (let i = 0; i < 6; i++) await tick();
    expect(app.statics["QA-404"].variants.v.headsign).toBe("old");
    ver = "v2"; staticStatus = 404; heads = "new";
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(app.lines[0].name).toBe("N-v2");
    expect(app.statics["QA-404"].variants.v.headsign).toBe("old");   // kept while listed
    expect([linesCalls, staticCalls]).toEqual([2, 2]);
    staticStatus = 200;
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(app.statics["QA-404"].variants.v.headsign).toBe("new");
    expect([linesCalls, staticCalls]).toEqual([2, 3]);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("discards a late route response started before the GTFS epoch changed", async () => {
    let calls = 0, resolveOld!: (r: Response) => void;
    const body = (headsign: string) => JSON.stringify({ id: "QA-LATE", variants: { v: { headsign, direction: 0, shape: [], stops: [] } }, stops: {} });
    vi.stubGlobal("fetch", (u: string) => {
      if (u.endsWith("/lines/QA-LATE.json")) {
        calls++;
        if (calls === 1) return new Promise<Response>(r => { resolveOld = r; });
        return Promise.resolve(new Response(body("new"), { status: 200 }));
      }
      return Promise.resolve(new Response("no", { status: 404 }));
    });
    const app = new AppState();
    const priv = app as unknown as { loadStatic(id: string, fresh?: boolean): void };
    priv.loadStatic("QA-LATE");
    app.staticEpoch = 1;
    priv.loadStatic("QA-LATE", true);
    for (let i = 0; i < 6; i++) await tick();
    expect(app.statics["QA-LATE"].variants.v.headsign).toBe("new");
    resolveOld(new Response(body("old"), { status: 200 }));
    for (let i = 0; i < 6; i++) await tick();
    expect(app.statics["QA-LATE"].variants.v.headsign).toBe("new");
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("keeps a pending route retry when the line is reopened offline", async () => {
    let ver = "v1", staticDown = false, staticCalls = 0;
    const lines = (v: string) => ({ gtfs_version: v, lines: [{ id: "QA-PEND", name: `N-${v}`, name_en: "", color: "#000", text_color: "#fff", kind: "bus" }] });
    const stat = (v: string) => ({ id: "QA-PEND", variants: { v1: { headsign: `H-${v}`, direction: 0, shape: [], stops: [] } }, stops: {} });
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("/lines.json")) return new Response(JSON.stringify(lines(ver)), { status: 200 });
      if (u.endsWith("/lines/QA-PEND.json")) {
        staticCalls++;
        return staticDown ? new Response("", { status: 503 }) : new Response(JSON.stringify(stat(ver)), { status: 200 });
      }
      if (u.endsWith("/v1/status")) return new Response(JSON.stringify({ ok: true, gtfs_version: ver, gtfs_expires: "2027-01-01", updated_at: 1, lines_active: 1, budget_rps: 4 }), { status: 200 });
      return new Response("no", { status: 404 });
    });
    await fetchLines(true);
    const app = new AppState();
    const priv = app as unknown as { loadLines(): void; loadStatic(id: string): void; refreshStatus(): Promise<void>; staticPending: Set<string> };
    priv.loadLines();
    priv.loadStatic("QA-PEND");
    for (let i = 0; i < 6; i++) await tick();
    expect(app.statics["QA-PEND"].variants.v1.headsign).toBe("H-v1");
    ver = "v2"; staticDown = true;
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(priv.staticPending.has("QA-PEND")).toBe(true);
    expect(staticCalls).toBe(2);
    // Reopening the line while the host still fails must use the network, not cancel the retry with the old copy.
    priv.loadStatic("QA-PEND");
    for (let i = 0; i < 8; i++) await tick();
    expect(priv.staticPending.has("QA-PEND")).toBe(true);
    expect(app.statics["QA-PEND"].variants.v1.headsign).toBe("H-v1");
    expect(staticCalls).toBe(3);
    staticDown = false;
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(app.statics["QA-PEND"].variants.v1.headsign).toBe("H-v2");
    expect(priv.staticPending.has("QA-PEND")).toBe(false);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("moves stale focus and an open route card to the new file's variants", async () => {
    let ver = "v1";
    const lines = (v: string) => ({ gtfs_version: v, lines: [{ id: "QA-VAR", name: `N-${v}`, name_en: "", color: "#000", text_color: "#fff", kind: "bus" }] });
    const stat = (v: string) => v === "v1"
      ? { id: "QA-VAR", variants: { A: { headsign: "old", direction: 0, shape: [[38, 23], [38, 23.01]], stops: ["S1"] } }, stops: { S1: { name: "Α", lat: 38, lon: 23 } } }
      : { id: "QA-VAR", variants: { B: { headsign: "new", direction: 0, shape: [[38, 23], [38, 23.02]], stops: ["S2"] }, C: { headsign: "other", direction: 1, shape: [[38, 23], [38, 23.03]], stops: ["S3"] } }, stops: { S2: { name: "Β", lat: 38, lon: 23 }, S3: { name: "Γ", lat: 38, lon: 23 } } };
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("/lines.json")) return new Response(JSON.stringify(lines(ver)), { status: 200 });
      if (u.endsWith("/lines/QA-VAR.json")) return new Response(JSON.stringify(stat(ver)), { status: 200 });
      if (u.endsWith("/v1/status")) return new Response(JSON.stringify({ ok: true, gtfs_version: ver, gtfs_expires: "2027-01-01", updated_at: 1, lines_active: 1, budget_rps: 4 }), { status: 200 });
      return new Response("no", { status: 404 });
    });
    await fetchLines(true);
    const app = new AppState();
    const priv = app as unknown as { loadLines(): void; loadStatic(id: string): void; refreshStatus(): Promise<void> };
    priv.loadLines();
    priv.loadStatic("QA-VAR");
    for (let i = 0; i < 6; i++) await tick();
    expect(Object.keys(app.statics["QA-VAR"].variants)).toEqual(["A"]);
    app.focus = { "QA-VAR": ["A"] };
    app.selection = { kind: "route", line: "QA-VAR", variant: "A" };
    app.stack = [routeCard("QA-VAR", "A")];
    (app as unknown as { nav: { replaceTop(c: unknown): void } }).nav = { replaceTop: c => { app.stack = [c as typeof app.stack[number]]; } };
    ver = "v2";
    await priv.refreshStatus();
    for (let i = 0; i < 8; i++) await tick();
    expect(app.focus["QA-VAR"]).toBeUndefined();
    expect(app.selection).toEqual({ kind: "route", line: "QA-VAR", variant: "B" });
    const topCard = app.stack.at(-1);
    expect(topCard?.kind).toBe("line");
    if (topCard?.kind === "line") {
      expect(topCard.pattern).toBeUndefined();
      expect(topCard.dir).toBe(0);
    }
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });

  it("keeps the last trains on malformed rail rows and continues polling after a bad motion", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("document", { hidden: false, visibilityState: "visible", addEventListener: () => {}, querySelector: () => null });
      const rail = JSON.parse(readFileSync(new URL("./fixtures/v2/rail-vehicles.json", import.meta.url), "utf8"));
      const sub = JSON.parse(readFileSync(new URL("./fixtures/v2/suburban-vehicles.json", import.meta.url), "utf8"));
      let railBody: unknown = rail, subBody: unknown = sub;
      vi.stubGlobal("fetch", async (u: string) => {
        if (u.endsWith("/v2/vehicles/rail")) return new Response(JSON.stringify(railBody), { status: 200 });
        if (u.endsWith("/v2/vehicles/suburban")) return new Response(JSON.stringify(subBody), { status: 200 });
        return new Response("{}", { status: 200 });
      });
      const app = new AppState();
      const priv = app as unknown as { startTrains(): void };
      priv.startTrains();
      await vi.advanceTimersByTimeAsync(0);
      expect(app.stasyTrains.length).toBe(5);
      expect(Object.keys(app.stasyMotion).length).toBe(5);
      expect(app.suburbanTrains.length).toBe(3);
      // A warming_up /v2 body is not a genuine empty answer: it must not clear the last snapshot.
      railBody = { sources: [{ id: "stasy", state: "warming_up", updated_at: null }], vehicles: [] };
      subBody = { sources: [{ id: "proastiakos", state: "warming_up", updated_at: null }], vehicles: [] };
      await vi.advanceTimersByTimeAsync(15_000);
      expect(app.stasyTrains.length).toBe(5);
      expect(Object.keys(app.stasyMotion).length).toBe(5);
      expect(app.suburbanTrains.length).toBe(3);
      // Malformed non-empty rows keep the previous snapshot.
      railBody = { vehicles: [{}] };
      subBody = { vehicles: [{}] };
      await vi.advanceTimersByTimeAsync(15_000);
      expect(app.stasyTrains.length).toBe(5);
      expect(Object.keys(app.stasyMotion).length).toBe(5);
      expect(app.suburbanTrains.length).toBe(3);
      // A bad motion path drops that motion but does not stop the metro poll.
      const bad = JSON.parse(JSON.stringify(rail));
      bad.vehicles = bad.vehicles.slice(0, 2);
      bad.vehicles[0].motion.path = {};
      railBody = bad;
      subBody = { vehicles: sub.vehicles.slice(0, 1) };
      await vi.advanceTimersByTimeAsync(15_000);
      expect(app.stasyTrains.length).toBe(2);
      expect(Object.keys(app.stasyMotion).length).toBe(1);
      expect(app.suburbanTrains.length).toBe(1);
      // A genuinely empty array clears the layer.
      railBody = { vehicles: [] };
      subBody = { vehicles: [] };
      await vi.advanceTimersByTimeAsync(15_000);
      expect(app.stasyTrains).toEqual([]);
      expect(app.stasyMotion).toEqual({});
      expect(app.suburbanTrains).toEqual([]);
      app.setTrainsOn(false);
      vi.stubGlobal("fetch", () => new Promise(() => {}));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AppState unknown card while the history moves", () => {
  // The index answers while CardNav is going to another card: that move replaces the card, a Back would close the new one.
  it("does not go Back while a card move is in flight", async () => {
    const app = new AppState();
    app.stopIx = { s: [] } as unknown as AppState["stopIx"];
    const back = vi.spyOn(app, "back").mockImplementation(() => {});
    (app as unknown as { nav: { busy: boolean } }).nav = { busy: true } as never;
    const c = busStopCard("99999999", "");
    app.stack = [c];
    (app as unknown as { show(c: unknown): void }).show(c);
    await new Promise(r => setTimeout(r, 0));
    expect(back).not.toHaveBeenCalled();
  });
});

describe("AppState route card opened offline", () => {
  // Its route file failed, so no direction was drawn; once the file loads (data came back), the route draws and frames.
  it("draws and frames the route when its file loads after failing", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    const app = new AppState();
    const fits: string[][] = [];
    app.fit = ids => fits.push(ids);
    const c = routeCard("QA-R3", "");
    app.stack = [c];
    (app as unknown as { show(c: unknown): void }).show(c);
    await new Promise(r => setTimeout(r, 0));
    expect(app.selection).toBeNull();
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ id: "QA-R3", variants: { v1: { stops: [] } }, stops: {} }))));
    (app as unknown as { onData(id: string, d: unknown): void }).onData("QA-R3", { line: "QA-R3", updated_at: 1, next_update_at: 2, vehicles: [] });
    for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0));
    expect(app.selection).toEqual({ kind: "route", line: "QA-R3", variant: "v1" });
    expect(fits).toEqual([["QA-R3"]]);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });
});

describe("AppState back online", () => {
  // The live API may still fail while the static host answers: the online event asks for the missing route files itself.
  it("asks again for the route files of the lines on the map that have none", () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (u: string) => { urls.push(u); return new Promise(() => {}); });
    const app = new AppState();
    app.selected = ["QA-ON1"];
    (app as unknown as { backOnline(): void }).backOnline();
    expect(urls.some(u => u.endsWith("/lines/QA-ON1.json"))).toBe(true);
    expect(urls.some(u => u.endsWith("/v1/status"))).toBe(true);
    vi.stubGlobal("fetch", () => new Promise(() => {}));
  });
});

describe("AppState favourites-only keeps the followed lines (QA 2026-11-15 M1, M2)", () => {
  const mem = new Map<string, string>();
  const fresh = () => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const app = new AppState();
    app.lines = ["040", "Α1", "550", "224", "Β5", "3", "021"].map(id => ({ id, name: id, color: "#000", text_color: "#fff" })) as never;
    return app;
  };
  beforeEach(() => mem.clear());

  it("★ on a line adds it to the followed lines; it does not replace them (M1)", () => {
    const app = fresh();
    app.selected = ["040", "Α1"];
    app.applyFavOnly();
    app.toggleFavorite("550");
    app.applyFavOnly();   // the App's effect runs this when the favourites change
    expect(app.selected).toEqual(["040", "Α1", "550"]);
  });

  it("removing the ★ removes only that line", () => {
    const app = fresh();
    app.selected = ["040"];
    app.applyFavOnly();
    app.toggleFavorite("550");
    app.applyFavOnly();
    app.toggleFavorite("224");
    app.applyFavOnly();
    expect(app.selected).toEqual(["040", "550", "224"]);
    app.toggleFavorite("224");
    app.applyFavOnly();
    expect(app.selected).toEqual(["040", "550"]);
  });

  it("removing the last ★ removes its line too, and keeps the others", () => {
    const app = fresh();
    app.selected = ["040"];
    app.applyFavOnly();
    app.toggleFavorite("550");
    app.applyFavOnly();
    expect(app.selected).toEqual(["040", "550"]);
    app.toggleFavorite("550");
    app.applyFavOnly();
    expect(app.selected).toEqual(["040"]);
  });

  it("removing the last ★ of the line of an open card keeps it as the card's line", () => {
    const app = fresh();
    app.applyFavOnly();
    app.toggleFavorite("550");
    app.applyFavOnly();
    app.selectRoute("550", "x");
    app.stack = [{ kind: "line", id: "oasa:550", title: "550" }] as never;
    app.toggleFavorite("550");
    app.applyFavOnly();
    expect(app.selected).toEqual([]);
    expect(app.tempLine).toBe("550");
  });

  it("a shared link with lines wins over the stored favourites (M2)", () => {
    mem.set("fav.v2", JSON.stringify({ stops: [], lines: [{ id: "oasa:550", label: "550" }] }));
    const app = fresh();
    (app as unknown as { linkedLines: boolean }).linkedLines = true;   // init() sets it for a ?l= link
    app.selected = ["040", "Α1"];
    app.applyFavOnly();
    expect(app.selected).toEqual(["040", "Α1"]);
  });

  it("after a link without favourites, the first ★ is added to the linked lines", () => {
    const app = fresh();
    (app as unknown as { linkedLines: boolean }).linkedLines = true;
    app.selected = ["040", "Α1"];
    app.applyFavOnly();
    app.toggleFavorite("550");
    app.applyFavOnly();
    expect(app.selected).toEqual(["040", "Α1", "550"]);
  });

  it("without a link, the stored favourites are shown at start", () => {
    mem.set("fav.v2", JSON.stringify({ stops: [], lines: [{ id: "oasa:550", label: "550" }] }));
    const app = fresh();
    app.applyFavOnly();
    expect(app.selected).toEqual(["550"]);
  });

  it("turning «Αγαπημένα» on by hand still shows the favourite lines only", () => {
    mem.set("fav.v2", JSON.stringify({ stops: [], lines: [{ id: "oasa:550", label: "550" }] }));
    mem.set("favOnly", "false");
    const app = fresh();
    app.selected = ["040"];
    app.applyFavOnly();
    app.setFavOnly(true);
    app.applyFavOnly();
    expect(app.selected).toEqual(["550"]);
  });

  it("a ★ past the cap of 5 keeps the 5 followed lines", () => {
    const app = fresh();
    app.selected = ["040", "Α1", "550", "224", "Β5"];
    app.applyFavOnly();
    app.toggleFavorite("021");
    app.applyFavOnly();
    expect(app.selected).toEqual(["040", "Α1", "550", "224", "Β5"]);
  });
});
