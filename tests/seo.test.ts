import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appPage, build, fetchSeoJson, fetchSeoText, fileOf, homePage, homePath, linePage, linePath, linesPage, linesPath, movedPage, robots, sitemap, slug, statsSource, stopPage, stopPath, SITE, type GetJson, type LineDetail, type SeoLine, type StopEntry } from "../scripts/seo";
import type { CityId } from "../src/lib/cities";

const l040: SeoLine = { id: "oasa:040", mode: "bus", label: "040", name: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", color: "#153ce0", text_color: "#ffffff" };
const lB12: SeoLine = { id: "oasa:Β12", mode: "bus", label: "Β12", name: "ΑΝΩ ΛΙΟΣΙΑ - ΚΑΜΑΤΕΡΟ", color: "#153ce0", text_color: "#ffffff" };
const m2: SeoLine = { id: "stasy:M2", mode: "metro", label: "M2", name: "Ανθούπολη - Ελληνικό", color: "#e30613", text_color: "#ffffff" };

const s1: StopEntry = ["oasa:100001", "14η ΝΤΑΜΑΡΙΑ", 38.06593, 23.71307, ["bus"], ["oasa:040", "oasa:Β12", "oasa:missing"]];
const sMetro: StopEntry = ["stasy:αγια-βαρβαρα-metro", "Αγία Βαρβάρα", 37.98995, 23.65934, ["metro"], ["stasy:M2"]];

const detail040: LineDetail = {
  line: l040,
  patterns: [
    { id: "oasa:1", headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", direction: 0, stops: ["oasa:100001", "oasa:100002"] },
    { id: "oasa:2", headsign: "ΣΥΝΤΑΓΜΑ - ΠΕΙΡΑΙΑΣ", direction: 1, stops: ["oasa:100002", "oasa:100001"] },
    { id: "oasa:3", headsign: "ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ", direction: 0, stops: ["oasa:100001"] },
  ],
  stops: {
    "oasa:100001": { id: "oasa:100001", name: "14η ΝΤΑΜΑΡΙΑ" },
    "oasa:100002": { id: "oasa:100002", name: "ΓΕΦΥΡΑ ΑΤΤΙΚΗΣ ΟΔΟΥ" },
  },
};

// The built index.html, cut down: the prerendered pages are this shell with their own head and content (web#47).
const SHELL = readFileSync(join(__dirname, "..", "index.html"), "utf8");

describe("paths (web#47: every city on its own path)", () => {
  it("slug turns every ':' into '-'", () => {
    expect(slug("oasa:100001")).toBe("oasa-100001");
    expect(slug("stasy:αγ.-δημητριοσ-metro")).toBe("stasy-αγ.-δημητριοσ-metro");
  });
  it("stop, line, home and all-lines paths carry the city and no .html", () => {
    expect(stopPath("athens", "oasa:100001")).toBe("/athens/stop/oasa-100001");
    expect(linePath("thessaloniki", "oasa:01A")).toBe("/thessaloniki/line/oasa-01A");
    expect(homePath("athens")).toBe("/athens/");
    expect(linesPath("thessaloniki")).toBe("/thessaloniki/lines");
  });
  it("fileOf: the file that serves a path (GitHub Pages and Cloudflare Pages serve /x from x.html)", () => {
    expect(fileOf("/athens/stop/oasa-100001")).toBe("athens/stop/oasa-100001.html");
    expect(fileOf("/athens/")).toBe("athens/index.html");
    expect(fileOf("/athens/lines")).toBe("athens/lines.html");
  });
});

describe("appPage: the map's shell with a page's own head and content", () => {
  const html = appPage(SHELL, { title: "Τ <1>", description: "Δ & ε", canonical: `${SITE}/athens/x`, body: "<h1>Γεια</h1>", ld: { "@type": "BusStop" } });
  it("replaces title, description, canonical and the Open Graph tags, once each", () => {
    expect(html.match(/<title>/g)!.length).toBe(1);
    expect(html).toContain("<title>Τ &lt;1&gt;</title>");
    expect(html).toContain('<meta name="description" content="Δ &amp; ε">');
    expect(html).toContain(`<link rel="canonical" href="${SITE}/athens/x">`);
    expect(html).toContain(`<meta property="og:url" content="${SITE}/athens/x">`);
    expect(html).toContain('<meta property="og:title" content="Τ &lt;1&gt;">');
    expect(html).toContain('<meta property="og:description" content="Δ &amp; ε">');
    expect(html).not.toContain(`href="${SITE}/"`);
  });
  it("keeps the app: its script and the #app mount point, which holds the content until the map mounts", () => {
    expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
    expect(html).toMatch(/<div id="app"><div class="seo">[\s\S]*<h1>Γεια<\/h1>[\s\S]*<\/div><\/div>/);
    expect(html).toContain('<script type="application/ld+json">{"@type":"BusStop"}</script>');
  });
  it("hides the content from a visitor with scripts, so the text does not flash before the map", () => {
    expect(html).toContain("html.js .seo{display:none}");
    // index.html marks scripts on in its head, before the body is drawn.
    const shell = readFileSync(join(__dirname, "..", "index.html"), "utf8");
    const head = shell.slice(0, shell.indexOf("</head>"));
    expect(head).toContain('document.documentElement.classList.add("js")');
  });
  it("refuses a shell it cannot fill, so a deploy never ships pages without the map", () => {
    expect(() => appPage("<html><body></body></html>", { title: "a", description: "b", canonical: "c", body: "d" })).toThrow();
  });
});

describe("stopPage", () => {
  const html = stopPage("athens", s1, [l040, lB12], SHELL);
  it("has the name in the title and h1", () => {
    expect(html).toMatch(/<title>[^<]*14η ΝΤΑΜΑΡΙΑ[^<]*<\/title>/);
    expect(html).toMatch(/<h1[^>]*>[^<]*14η ΝΤΑΜΑΡΙΑ/);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('lang="el"');
  });
  it("has a meta description naming its lines", () => {
    const m = html.match(/<meta name="description" content="([^"]*)"/);
    expect(m![1]).toContain("040");
    expect(m![1]).toContain("Β12");
  });
  it("is served from staseis.gr (bus.haroldpoi.dev only redirects there)", () => {
    expect(SITE).toBe("https://staseis.gr");
  });
  it("has an absolute canonical URL on the city's path, percent-encoded", () => {
    expect(html).toContain(`<link rel="canonical" href="${SITE}/athens/stop/oasa-100001">`);
    expect(html).toContain(`<meta property="og:url" content="${SITE}/athens/stop/oasa-100001">`);
    const metro = stopPage("athens", sMetro, [m2], SHELL);
    expect(metro).toContain(`<link rel="canonical" href="${SITE}${encodeURI("/athens/stop/stasy-αγια-βαρβαρα-metro")}">`);
  });
  it("is the map itself (no «Δες στον χάρτη» link) and links each known line page", () => {
    expect(html).not.toContain("?stop=");
    expect(html).toContain(`href="${encodeURI("/athens/line/oasa-040")}"`);
    expect(html).toContain(`href="${encodeURI("/athens/line/oasa-Β12")}"`);
    expect(html).not.toContain("missing");
  });
  it("carries JSON-LD with the place type and coordinates", () => {
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]);
    expect(ld["@type"]).toBe("BusStop");
    expect(ld.geo.latitude).toBe(38.06593);
    expect(ld.geo.longitude).toBe(23.71307);
  });
  it("escapes HTML in names, also inside JSON-LD", () => {
    const evil: StopEntry = ["oasa:9", 'Α & Β <x> "q" </script>', 38, 23, ["bus"], []];
    const out = stopPage("athens", evil, [], SHELL);
    expect(out).toContain("Α &amp; Β &lt;x&gt;");
    expect(out).not.toContain("<x>");
    expect(out).not.toContain('"q" </script>');
  });
  it("a Thessaloniki stop names its own city and links its own pages", () => {
    const t: StopEntry = ["oasa:1011", "ΠΛΑΤΕΙΑ ΑΝΤΙΓΟΝΙΔΩΝ", 40.64, 22.94, ["bus"], ["oasa:16"]];
    const l16: SeoLine = { id: "oasa:16", mode: "bus", label: "16", name: "Α - Β", color: "#000080", text_color: "#fff" };
    const out = stopPage("thessaloniki", t, [l16], SHELL);
    expect(out).toContain(`<link rel="canonical" href="${SITE}/thessaloniki/stop/oasa-1011">`);
    expect(out).toContain('href="/thessaloniki/line/oasa-16"');
    expect(out).toContain("Θεσσαλονίκη");
    expect(out).not.toContain("Αθήνα");
    expect(out).toContain('<a href="/thessaloniki/lines">Όλες οι γραμμές</a>');
  });
});

describe("linePage", () => {
  const html = linePage("athens", detail040, SHELL);
  it("has label and name in title and h1", () => {
    expect(html).toMatch(/<title>[^<]*040[^<]*ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ[^<]*<\/title>/);
    expect(html).toMatch(/<h1[^>]*>[^<]*040/);
  });
  it("has canonical and description, and is the map itself", () => {
    expect(html).toContain(`<link rel="canonical" href="${SITE}/athens/line/oasa-040">`);
    expect(html).toMatch(/<meta name="description" content="[^"]*040[^"]*"/);
    expect(html).not.toContain("?line=");
  });
  it("lists one stop list per headsign, the longest pattern of each", () => {
    expect(html.match(/<h2[^>]*>[^<]*ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ/g)!.length).toBe(1);
    expect(html.match(/<h2[^>]*>[^<]*ΣΥΝΤΑΓΜΑ - ΠΕΙΡΑΙΑΣ/g)!.length).toBe(1);
    expect(html.match(/href="\/athens\/stop\/oasa-100002"/g)!.length).toBe(2);
  });
  it("keeps a branch of the same headsign that has stops the longest pattern lacks", () => {
    const branch: LineDetail = {
      ...detail040,
      patterns: [
        { id: "oasa:1", headsign: "Α", direction: 0, stops: ["oasa:100001", "oasa:100002"] },
        { id: "oasa:4", headsign: "Α", direction: 0, stops: ["oasa:100003"] },
      ],
      stops: { ...detail040.stops, "oasa:100003": { id: "oasa:100003", name: "ΚΛΑΔΟΣ" } },
    };
    const out = linePage("athens", branch, SHELL);
    expect(out).toContain('href="/athens/stop/oasa-100003"');
    expect(out).toContain("3 στάσεις");
  });
  it("names and links every stop in order", () => {
    const i = html.indexOf("14η ΝΤΑΜΑΡΙΑ");
    const j = html.indexOf("ΓΕΦΥΡΑ ΑΤΤΙΚΗΣ ΟΔΟΥ");
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
  });
});

describe("homePage and linesPage", () => {
  it("the city home is the map, with the city in title and canonical, and links to all lines and the stats", () => {
    const html = homePage("thessaloniki", [l040], SHELL, true);
    expect(html).toContain(`<link rel="canonical" href="${SITE}/thessaloniki/">`);
    expect(html).toMatch(/<title>[^<]*Θεσσαλονίκη[^<]*<\/title>/);
    expect(html).toContain('href="/thessaloniki/lines"');
    expect(html).toContain('href="/thessaloniki/stats/"');
    expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
  });
  it("links the stats only when the city has a stats page", () => {
    expect(homePage("thessaloniki", [l040], SHELL, false)).not.toContain("/stats/");
  });
  it("all lines: a plain page per city, every line linked, grouped by mode, in label order", () => {
    const html = linesPage("athens", [lB12, l040, m2]);
    expect(html).toContain(`<link rel="canonical" href="${SITE}/athens/lines">`);
    expect(html).toContain('href="/athens/line/oasa-040"');
    expect(html).toContain('href="/athens/line/stasy-M2"');
    expect(html.indexOf("/athens/line/oasa-040")).toBeLessThan(html.indexOf(encodeURI("/athens/line/oasa-Β12")));
    expect(html).toMatch(/<h2>Μετρό<\/h2>/);
    expect(html).toContain('href="/athens/"');
    expect(html).not.toContain('src="/src/main.ts"');
    expect(html).toContain('<footer><a href="/athens/">Στάσεις</a>');
    expect(html).toMatch(/<meta name="description" content="Οι 3 γραμμές στην Αθήνα/);
  });
  it("picks WCAG AA badge text colour dynamically for bright rail operator fills", () => {
    const rail: SeoLine[] = [
      { id: "stasy:M1", mode: "metro", label: "M1", name: "Κηφισιά - Πειραιάς", color: "#00a651", text_color: "#ffffff" },
      { id: "stasy:M2", mode: "metro", label: "M2", name: "Ανθούπολη - Ελληνικό", color: "#e30613", text_color: "#ffffff" },
      { id: "stasy:M3", mode: "metro", label: "M3", name: "Δημ. Θέατρο - Αεροδρόμιο", color: "#0072bc", text_color: "#ffffff" },
      { id: "stasy:T6", mode: "tram", label: "T6", name: "Πικροδάφνη - Σύνταγμα", color: "#f39200", text_color: "#ffffff" },
      { id: "stasy:T7", mode: "tram", label: "T7", name: "Ασκληπιείο Βούλας - Αγ. Τριάδα", color: "#f39200", text_color: "#ffffff" },
      { id: "proastiakos:KIATO", mode: "suburban", label: "Κιάτο", name: "Πειραιάς - Κιάτο", color: "#D9822B", text_color: "#ffffff" },
      { id: "proastiakos:CHALKIDA", mode: "suburban", label: "Χαλκίδα", name: "Αθήνα - Χαλκίδα", color: "#00897B", text_color: "#ffffff" },
      { id: "proastiakos:PIRAIR", mode: "suburban", label: "Αεροδρόμιο", name: "Πειραιάς - Αεροδρόμιο", color: "#7E57C2", text_color: "#ffffff" },
    ];
    const html = linesPage("athens", rail);
    expect(html).toContain('style="background:#00a651;color:#000000">M1</span>');
    expect(html).toContain('style="background:#e30613;color:#ffffff">M2</span>');
    expect(html).toContain('style="background:#0072bc;color:#ffffff">M3</span>');
    expect(html).toContain('style="background:#f39200;color:#000000">T6</span>');
    expect(html).toContain('style="background:#f39200;color:#000000">T7</span>');
    expect(html).toContain('style="background:#d9822b;color:#000000">Κιάτο</span>');
    expect(html).toContain('style="background:#00897b;color:#000000">Χαλκίδα</span>');
    expect(html).toContain('style="background:#7e57c2;color:#ffffff">Αεροδρόμιο</span>');
  });
});

describe("movedPage: an old Athens URL (GitHub Pages has no real 301)", () => {
  const html = movedPage("/athens/stop/oasa-100001");
  it("points canonical and an immediate refresh at the new path, with a plain link as well", () => {
    expect(html).toContain(`<link rel="canonical" href="${SITE}/athens/stop/oasa-100001">`);
    expect(html).toContain('<meta http-equiv="refresh" content="0; url=/athens/stop/oasa-100001">');
    expect(html).toContain('href="/athens/stop/oasa-100001"');
    expect(html).toContain('<meta name="robots" content="noindex">');
  });
  it("encodes a Greek path", () => {
    expect(movedPage("/athens/stop/stasy-αγια-βαρβαρα-metro")).toContain(encodeURI("/athens/stop/stasy-αγια-βαρβαρα-metro"));
  });
});

describe("sitemap and robots", () => {
  it("sitemap lists absolute, encoded, XML-escaped URLs", () => {
    const xml = sitemap(["/", "/athens/stop/stasy-αγια-βαρβαρα-metro", "/line/a&b"]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain(`<loc>${SITE}/</loc>`);
    expect(xml).toContain(`<loc>${SITE}${encodeURI("/athens/stop/stasy-αγια-βαρβαρα-metro")}</loc>`);
    expect(xml).toContain(`<loc>${SITE}/line/a&amp;b</loc>`);
    expect(xml.match(/<url>/g)!.length).toBe(3);
  });
  it("robots allows all and names the sitemap", () => {
    expect(robots()).toContain("User-agent: *");
    expect(robots()).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  });
});

describe("SEO API retries", () => {
  const url = "https://example.test/v2/lines/oasa%3A17";
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("waits out two 502s without hiding the outage or losing the line", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ line: { id: "oasa:17" } }));
    vi.stubGlobal("fetch", get);
    const result = fetchSeoJson(url);
    await vi.advanceTimersByTimeAsync(999);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(get).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ line: { id: "oasa:17" } });
    expect(get).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`502 ${url}`));
  });

  it("recovers from a network error with a fresh timeout for each request", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(Response.json({ lines: [] }));
    vi.stubGlobal("fetch", get);
    const result = fetchSeoJson(url);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ lines: [] });
    expect(get.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(get.mock.calls[1][1].signal).not.toBe(get.mock.calls[0][1].signal);
  });

  it("reads a text file through a 503, and a 404 is null", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response("day"))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", get);
    const result = fetchSeoText(url);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe("day");
    await expect(fetchSeoText(url)).resolves.toBeNull();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("waits for Retry-After before retrying a 503", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(new Response("day"));
    vi.stubGlobal("fetch", get);
    const result = fetchSeoText(url);
    await vi.advanceTimersByTimeAsync(1999);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("day");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("waits for an HTTP-date Retry-After before retrying", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T21:30:00Z"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "Retry-After": "Fri, 25 Dec 2026 21:30:05 GMT" } }))
      .mockResolvedValueOnce(new Response("day"));
    vi.stubGlobal("fetch", get);
    const result = fetchSeoText(url);
    await vi.advanceTimersByTimeAsync(4999);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("day");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("propagates a persistent 502 after three attempts", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.fn(async () => new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", get);
    const failed = expect(fetchSeoJson(url)).rejects.toThrow(`502 ${url}`);
    await vi.runAllTimersAsync();
    await failed;
    expect(get).toHaveBeenCalledTimes(3);
  });

  it.each([new Response(null, { status: 404 }), new Response("bad json")])(
    "does not retry a permanent or malformed response (%#)", async response => {
      const get = vi.fn(async () => response);
      vi.stubGlobal("fetch", get);
      await expect(fetchSeoJson(url)).rejects.toThrow();
      expect(get).toHaveBeenCalledTimes(1);
    });

  it("fails fast when Retry-After is longer than the cap", async () => {
    const get = vi.fn(async () => new Response(null, { status: 503, headers: { "Retry-After": "121" } }));
    vi.stubGlobal("fetch", get);
    await expect(fetchSeoJson(url)).rejects.toThrow(/503 .*Retry-After: 121/);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("stats source", () => {
  it("reads a prepared local snapshot and treats a missing day file as null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stats-src-"));
    writeFileSync(join(dir, "index.json"), '{"days":[]}');
    const source = statsSource({ SEO_STATS_DIR: `${dir}/` });
    expect(source.base).toBe(dir);
    await expect(source.get(`${source.base}/index.json`)).resolves.toBe('{"days":[]}');
    await expect(source.get(`${source.base}/days/missing.json`)).resolves.toBeNull();
  });

  it("fails fast when the local snapshot has no v1/index.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "stats-src-empty-"));
    expect(() => statsSource({ SEO_STATS_DIR: dir })).toThrow(/index\.json/);
  });

  it("falls back to the raw stats branch when no local snapshot is set", () => {
    expect(statsSource({}).base).toBe("https://raw.githubusercontent.com/angelospk/staseis-rt/stats/v1");
    expect(statsSource({ VITE_STATS_BASE: "https://mirror.example/v1/" }).base).toBe("https://mirror.example/v1");
  });
});

describe("build", () => {
  const api: Record<string, unknown> = {
    "lines": { lines: [l040, m2] },
    "stops": { stops: [s1, sMetro] },
    "lines/oasa%3A040": detail040,
    "lines/stasy%3AM2": { line: m2, patterns: [{ id: "stasy:M2-0", headsign: "Ελληνικό", direction: 0, stops: ["stasy:αγια-βαρβαρα-metro"] }], stops: { "stasy:αγια-βαρβαρα-metro": { id: "stasy:αγια-βαρβαρα-metro", name: "Αγία Βαρβάρα" } } },
  };
  const l16: SeoLine = { id: "oasa:16", mode: "bus", label: "16", name: "Α - Β", color: "#000080", text_color: "#fff" };
  const thess: Record<string, unknown> = {
    "lines": { lines: [l16] },
    "stops": { stops: [["oasa:1011", "ΑΝΤΙΓΟΝΙΔΩΝ", 40.64, 22.94, ["bus"], ["oasa:16"]]] },
    "lines/oasa%3A16": { line: l16, patterns: [{ id: "oasa:9", headsign: "Β", direction: 0, stops: ["oasa:1011"] }], stops: { "oasa:1011": { id: "oasa:1011", name: "ΑΝΤΙΓΟΝΙΔΩΝ" } } },
  };
  const from = (data: Record<string, unknown>): GetJson => async p => {
    if (!(p in data)) throw new Error(`404 ${p}`);
    return data[p];
  };
  const both = (city: string) => from(city === "athens" ? api : thess);
  const read = (out: string, f: string) => readFileSync(join(out, f), "utf8");
  const TWO: CityId[] = ["athens", "thessaloniki"];
  const l101: SeoLine = { id: "pat:101", mode: "bus", label: "101", name: "ΕΓΛΥΚΑΔΑ", color: "#787878", text_color: "#ffffff" };
  const patras: Record<string, unknown> = {
    "lines": { lines: [l101] },
    "stops": { stops: [["pat:403", "ΑΓΙΟΥ ΑΝΔΡΕΟΥ", 38.24, 21.73, ["bus"], ["pat:101"]]] },
    "lines/pat%3A101": { line: l101, patterns: [{ id: "pat:101-0", headsign: "ΕΓΛΥΚΑΔΑ", direction: 0, stops: ["pat:403"] }], stops: { "pat:403": { id: "pat:403", name: "ΑΓΙΟΥ ΑΝΔΡΕΟΥ" } } },
  };

  it("writes per city a home, an all-lines page and a page per stop and line, plus the sitemap, robots.txt and 404.html", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    const n = await build(out, both, { shell: SHELL, legacy: false, cities: TWO });
    expect(n.cities).toEqual([{ id: "athens", stops: 2, lines: 2 }, { id: "thessaloniki", stops: 1, lines: 1 }]);
    expect(read(out, "athens/stop/oasa-100001.html")).toContain("14η ΝΤΑΜΑΡΙΑ");
    expect(existsSync(join(out, "athens/stop/stasy-αγια-βαρβαρα-metro.html"))).toBe(true);
    expect(read(out, "athens/line/stasy-M2.html")).toContain("Αγία Βαρβάρα");
    expect(read(out, "thessaloniki/stop/oasa-1011.html")).toContain("ΑΝΤΙΓΟΝΙΔΩΝ");
    expect(read(out, "thessaloniki/index.html")).toContain(`${SITE}/thessaloniki/`);
    expect(read(out, "athens/lines.html")).toContain('href="/athens/line/oasa-040"');
    expect(read(out, "404.html")).toContain('<div id="app">');
    const xml = read(out, "sitemap.xml");
    // home + per city (home, all lines, lines, stops): 1 + (2+2+2) + (2+1+1)
    expect(xml.match(/<url>/g)!.length).toBe(11);
    expect(xml).toContain(`<loc>${SITE}/athens/lines</loc>`);
    expect(xml).toContain(`<loc>${SITE}/thessaloniki/stop/oasa-1011</loc>`);
    expect(read(out, "robots.txt")).toContain("Sitemap:");
    expect(existsSync(join(out, "stop/oasa-100001.html"))).toBe(false);
  });

  it("legacy: every old Athens page moves to its new path, not listed in the sitemap", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    await build(out, both, { shell: SHELL, legacy: true, cities: TWO });
    expect(read(out, "stop/oasa-100001.html")).toContain("url=/athens/stop/oasa-100001");
    expect(read(out, "line/oasa-040.html")).toContain("url=/athens/line/oasa-040");
    expect(read(out, "lines.html")).toContain("url=/athens/lines");
    expect(existsSync(join(out, "stop/oasa-1011.html"))).toBe(false);   // Thessaloniki had no old pages
    expect(read(out, "sitemap.xml")).not.toContain(`${SITE}/stop/`);
  });

  it("lists extra pages (the stats pages) in the sitemap", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    await build(out, both, { shell: SHELL, legacy: false, extraPaths: ["/athens/stats/"], cities: TWO });
    expect(read(out, "sitemap.xml")).toContain(`<loc>${SITE}/athens/stats/</loc>`);
    expect(read(out, "athens/index.html")).toContain('href="/athens/stats/"');
    expect(read(out, "thessaloniki/index.html")).not.toContain("/stats/");
  });

  it("fails the build when Athens' API fails, so a deploy never drops its pages", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    const broken = (city: string) => (city === "athens"
      ? async (p: string) => (p === "lines/stasy%3AM2" ? Promise.reject(new Error("503")) : from(api)(p))
      : from(thess));
    await expect(build(out, broken, { shell: SHELL, legacy: false, cities: TWO })).rejects.toThrow();
  });

  it("another city's failure skips only that city: Athens still deploys", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    const down = (city: string) => (city === "athens" ? from(api) : async () => Promise.reject(new Error("503")));
    const n = await build(out, down, { shell: SHELL, legacy: false, cities: TWO });
    expect(n.cities[0]).toEqual({ id: "athens", stops: 2, lines: 2 });
    expect(n.cities[1]).toMatchObject({ id: "thessaloniki", stops: 0, lines: 0 });
    expect(n.cities[1].skipped).toMatch(/503/);
    expect(read(out, "sitemap.xml")).not.toContain("/thessaloniki/");
  });

  it("a write or page error in another city fails the build: only its API may skip it", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    await expect(build(out, both, { shell: "<html></html>", legacy: false, cities: ["thessaloniki"] })).rejects.toThrow(/shell/);
  });

  it("a citybus.gr city (web#54): its own pages under its slug, naming the city", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    const n = await build(out, () => from(patras), { shell: SHELL, legacy: false, cities: ["patras"] });
    expect(n.cities).toEqual([{ id: "patras", stops: 1, lines: 1 }]);
    const stop = read(out, "patras/stop/pat-403.html");
    expect(stop).toContain(`${SITE}/patras/stop/pat-403`);
    expect(stop).toContain("Πάτρα");
    expect(stop).not.toContain("Αθήνα");
    expect(read(out, "patras/index.html")).toContain("λεωφορείων στην Πάτρα");
    expect(read(out, "patras/line/pat-101.html")).toContain('href="/patras/stop/pat-403"');
  });

  it("stopPages: a city can go without stop pages (the preview's file limit); its other pages stay", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    const get = (city: string) => from(city === "patras" ? patras : api);
    const n = await build(out, get, { shell: SHELL, legacy: false, cities: ["athens", "patras"], stopPages: c => c === "athens" });
    expect(n.cities).toEqual([{ id: "athens", stops: 2, lines: 2 }, { id: "patras", stops: 0, lines: 1 }]);
    expect(existsSync(join(out, "athens/stop/oasa-100001.html"))).toBe(true);
    expect(existsSync(join(out, "patras/stop/pat-403.html"))).toBe(false);
    expect(existsSync(join(out, "patras/line/pat-101.html"))).toBe(true);
    expect(existsSync(join(out, "patras/index.html"))).toBe(true);
    const xml = read(out, "sitemap.xml");
    expect(xml).not.toContain("/patras/stop/");
    expect(xml).toContain(`${SITE}/patras/line/pat-101`);
  });

  it("fails while a source is still warming up, so a restart never publishes a short sitemap", async () => {
    const out = mkdtempSync(join(tmpdir(), "seo-"));
    const warming = (city: string) => async (p: string) =>
      city === "athens" && p === "stops" ? { stops: [s1], sources: [{ id: "stasy", state: "warming_up", updated_at: null }] } : both(city)(p);
    await expect(build(out, warming, { shell: SHELL, legacy: false, cities: TWO })).rejects.toThrow(/warming_up/);
  });
});

describe("the map's own page (index.html)", () => {
  it("names its canonical home and carries link-preview tags", () => {
    expect(SHELL).toContain(`<link rel="canonical" href="${SITE}/">`);
    expect(SHELL).toContain(`<meta property="og:url" content="${SITE}/">`);
    expect(SHELL).toContain(`<meta property="og:image" content="${SITE}/icon-512.png">`);
    expect(SHELL).toMatch(/<meta property="og:title" content="[^"]+">/);
    expect(SHELL).toMatch(/<meta property="og:description" content="[^"]+">/);
    expect(SHELL).toContain('<meta name="twitter:card" content="summary">');
  });
});

describe("static page accessibility & contrast semantics", () => {
  const m1: SeoLine = { id: "stasy:M1", mode: "metro", label: "M1", name: "Πειραιάς - Κηφισιά", color: "#00a651", text_color: "#ffffff" };
  const t6: SeoLine = { id: "stasy:T6", mode: "tram", label: "T6", name: "Σύνταγμα - Πικροδάφνη", color: "#f39200", text_color: "#ffffff" };

  it("combines badge and line name into a single anchor and enforces >= 4.5:1 badge contrast", () => {
    const html = linesPage("athens", [m1, t6, l040]);
    expect(html.match(/href="\/athens\/line\/stasy-M1"/g)).toHaveLength(1);
    expect(html.match(/href="\/athens\/line\/stasy-T6"/g)).toHaveLength(1);
    expect(html).toContain('<a class="line-link" href="/athens/line/stasy-M1"><span class="badge" style="background:#00a651;color:#000000">M1</span><span class="ln">Πειραιάς - Κηφισιά</span></a>');
    expect(html).toContain('<a class="line-link" href="/athens/line/stasy-T6"><span class="badge" style="background:#f39200;color:#000000">T6</span><span class="ln">Σύνταγμα - Πικροδάφνη</span></a>');
    expect(html).not.toContain("a{color:inherit}");
    expect(html).toContain("text-decoration: underline");
  });

  it("wraps appPage .seo body in <main> with sibling <footer> and combined line links on stopPage", () => {
    const stop: StopEntry = ["stasy:syntagma", "Σύνταγμα", 37.975, 23.735, ["metro"], ["stasy:M1", "stasy:T6"]];
    const html = stopPage("athens", stop, [m1, t6], SHELL);
    expect(html).toContain('<div class="seo"><main>');
    expect(html).toContain("</main>\n<footer>");
    expect(html.match(/href="\/athens\/line\/stasy-M1"/g)).toHaveLength(1);
    expect(html).toContain("background:#00a651;color:#000000");
  });

  it("preserves feed text_color when it already passes >= 4.5:1 contrast", () => {
    const customLight: SeoLine = { id: "oasa:901", mode: "bus", label: "901", name: "Δοκιμή Α", color: "#153ce0", text_color: "#fff8dc" };
    const customDark: SeoLine = { id: "stasy:T9", mode: "tram", label: "T9", name: "Δοκιμή Β", color: "#f39200", text_color: "#112233" };
    const linesHtml = linesPage("athens", [customLight, customDark]);
    expect(linesHtml).toContain('style="background:#153ce0;color:#fff8dc">901</span>');
    expect(linesHtml).toContain('style="background:#f39200;color:#112233">T9</span>');
    const stop: StopEntry = ["oasa:999", "Δοκιμή", 37.975, 23.735, ["bus", "tram"], ["oasa:901", "stasy:T9"]];
    const stopHtml = stopPage("athens", stop, [customLight, customDark], SHELL);
    expect(stopHtml).toContain('style="background:#153ce0;color:#fff8dc">901</span>');
    expect(stopHtml).toContain('style="background:#f39200;color:#112233">T9</span>');
  });

  it("legal and support pages link the shared /static-page.css stylesheet", () => {
    for (const p of ["public/privacy/index.html", "public/terms/index.html", "public/support/index.html"]) {
      const content = readFileSync(join(__dirname, "..", p), "utf8");
      expect(content).toContain('<link rel="stylesheet" href="/static-page.css">');
      expect(content).not.toContain("<style>");
    }
  });
});
