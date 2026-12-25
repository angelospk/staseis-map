import { describe, expect, it } from "vitest";
import { Bot, type BotDeps, type Fetched } from "../bot/bot";

// A planned trip shared from the page: kept under a t… payload, sent as a message on /start.
const URL_TRIP = "https://staseis.gr/athens/?from=37.97625,23.73625&fn=%CE%A3&to=38.07375,23.80875&tn=%CE%9A";
const trip = {
  from: "Σύνταγμα", to: "Κηφισιά", depart: "21:27", arrive: "22:05", mins: 38, transfers: 0, city: "athens", url: URL_TRIP,
  rides: [{ line: "stasy:M1", from: "Μοναστηράκι", to: "Κηφισιά", headsign: "Κηφισιά", at: "21:31" }],
};

function setup() {
  const sent: Record<string, unknown>[] = [];
  const deps: BotDeps = {
    urls: { trips: "https://t/trips.json", static: "https://s", api: "https://a" },
    now: () => 0, sleep: async () => {}, save: () => {},
    tg: async (_m, body) => { sent.push(body); return { ok: true }; },
    push: async () => 201,
    get: async (url): Promise<Fetched> => url === `https://a/v2/lines/${encodeURIComponent("stasy:M1")}`
      ? { status: 200, body: { line: { label: "M1" }, patterns: [{ headsign: "Κηφισιά" }], stops: { a: { name: "Μοναστηράκι" }, b: { name: "Κηφισιά" } } } }
      : { status: 404, body: null },
  };
  const bot = new Bot(deps);
  const share = (t: unknown) => bot.web({ method: "POST", path: "/alerts", body: { trip: t, tg: true } });
  const start = async (p: string) => { await bot.handle([{ update_id: 1, message: { chat: { id: 7, type: "private" }, text: `/start ${p}` } }]); await bot.settle(); await bot.flush(); };
  return { sent, share, start };
}

describe("Bot shared trips", () => {
  it("sends each ride with its line, stops, head sign and time, and the trip's own link", async () => {
    const t = setup();
    const r = await t.share(trip);
    expect(r.status).toBe(201);
    await t.start((r.body as { p: string }).p);
    expect(t.sent.at(-1)).toMatchObject({
      chat_id: 7,
      text: "Διαδρομή: Μοναστηράκι → Κηφισιά\n21:27 → 22:05 · 38′ · χωρίς αλλαγή\n\n21:31 M1: Μοναστηράκι → Κηφισιά (προς Κηφισιά)\n\nΤα δεδομένα μπορεί να έχουν καθυστέρηση.",
      reply_markup: { inline_keyboard: [[{ text: "Άνοιξε τη διαδρομή", url: URL_TRIP }]] },
    });
  });
  it("takes a ride without a time, and refuses one that is not a clock time", async () => {
    const t = setup();
    const { at, ...ride } = trip.rides[0];
    expect((await t.share({ ...trip, rides: [ride] })).status).toBe(201);
    expect((await t.share({ ...trip, rides: [{ ...ride, at: "πέρνα από εδώ" }] })).status).toBe(400);
  });
});
