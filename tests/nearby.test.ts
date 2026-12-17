import { beforeAll, describe, expect, it } from "vitest";
import { nearbyGroups, nearbyPlatforms, focusLines, onOpen, elsewhere, distText, loadAccents, titleCase, walkMin, foldRows, rowNote } from "../src/lib/nearby";
import type { TripIndex } from "../src/lib/trip";

// 0 and 1: one stop on both sides of a street (~44 m apart), 2: the same name 1.1 km away,
// 3: another name ~14 m from 0, 4: a stop with no GTFS id, 5: far away (~11 km).
const ix: TripIndex = {
  v: "t",
  s: [
    ["Άγιος Νικόλαος", 37.98, 23.7, "100"],
    ["ΑΓΙΟΣ ΝΙΚΟΛΑΟΣ", 37.9804, 23.7, "101"],
    ["Άγιος Νικόλαος", 37.99, 23.7, "102"],
    ["Πλατεία", 37.9801, 23.7001, "103"],
    ["Χωρίς id", 37.981, 23.7, undefined],
    ["Μακριά", 38.08, 23.7, "105"],
  ],
  l: {
    "040": { a: [0, 3], b: [1] },
    "10": { c: [3, 0, 2] },
    "Α1": { d: [2] },
    "B2": { e: [4] },
  },
};
const at: [number, number] = [37.98, 23.7];   // [lat, lon], on stop 0

describe("nearbyGroups", () => {
  it("merges stops of one name close together (both sides of the street), nearest first", () => {
    const g = nearbyGroups(ix, at, { radiusM: 2000 });
    expect(g.map(x => x.ids)).toEqual([["100", "101"], ["103"], ["102"]]);
    expect(g[0].name).toBe("Άγιος Νικόλαος");   // the nearest stop's spelling
    expect(g[0].m).toBe(0);
    expect(g[1].m).toBe(14);                    // whole metres to the nearest stop of the group
  });

  it("lists the lines of every stop in the group, once each, in Greek numeric order", () => {
    const g = nearbyGroups(ix, at, { radiusM: 2000 });
    expect(g[0].lines).toEqual(["10", "040"]);
    expect(g[2].lines).toEqual(["10", "Α1"]);
  });

  it("keeps only stops within the radius and only the first max groups", () => {
    expect(nearbyGroups(ix, at, { radiusM: 500 }).map(x => x.ids)).toEqual([["100", "101"], ["103"]]);
    expect(nearbyGroups(ix, at, { radiusM: 2000, max: 1 }).map(x => x.ids)).toEqual([["100", "101"]]);
  });

  it("leaves out stops with no GTFS id (their card cannot open)", () => {
    expect(nearbyGroups(ix, at, { radiusM: 2000 }).flatMap(x => x.ids)).not.toContain(undefined);
  });

  it("does not merge the same name further apart than mergeM", () => {
    const g = nearbyGroups(ix, at, { radiusM: 2000, mergeM: 30 });
    expect(g.map(x => x.ids)).toEqual([["100"], ["103"], ["101"], ["102"]]);
  });

  it("defaults: 1000 m, 5 groups", () => {
    expect(nearbyGroups(ix, at).map(x => x.ids)).toEqual([["100", "101"], ["103"]]);
  });

  it("is empty far from every stop", () => {
    expect(nearbyGroups(ix, [40.6, 22.9])).toEqual([]);
  });
});

it("keeps the geographic group budget but orders and labels each boarding point separately", () => {
  const groups = nearbyGroups(ix, at, { max: 2 });
  expect(nearbyPlatforms(ix, at, groups)).toEqual([
    { id: "100", name: "Άγιος Νικόλαος", m: 0, lines: ["10", "040"] },
    { id: "103", name: "Πλατεία", m: 14, lines: ["10", "040"] },
    { id: "101", name: "ΑΓΙΟΣ ΝΙΚΟΛΑΟΣ", m: 44, lines: ["040"] },
  ]);
});

describe("focusLines", () => {
  it("the lines of the first n groups, once each", () => {
    const g = nearbyGroups(ix, at, { radiusM: 2000 });
    expect(focusLines(g, 2).sort()).toEqual(["040", "10"]);
    expect(focusLines(g, 3).sort()).toEqual(["040", "10", "Α1"]);
    expect(focusLines([], 3)).toEqual([]);
  });
});

describe("onOpen", () => {
  it("a link to a card or lines: the page opens on that, not on «Κοντά σου»", () => {
    expect(onOpen({ linked: true, perm: "granted", asked: false })).toBe("none");
    expect(onOpen({ linked: true, perm: "prompt", asked: false })).toBe("none");
  });
  it("location allowed: load at once", () => {
    expect(onOpen({ linked: false, perm: "granted", asked: true })).toBe("load");
  });
  it("location refused: nothing", () => {
    expect(onOpen({ linked: false, perm: "denied", asked: false })).toBe("none");
  });
  it("not decided yet: ask by itself the first time only, then a button", () => {
    expect(onOpen({ linked: false, perm: "prompt", asked: false })).toBe("ask");
    expect(onOpen({ linked: false, perm: "prompt", asked: true })).toBe("button");
  });
  it("no Permissions API (unknown): the last answer this browser gave decides", () => {
    expect(onOpen({ linked: false, perm: "unknown", asked: true, last: "granted" })).toBe("load");
    expect(onOpen({ linked: false, perm: "unknown", asked: true, last: "denied" })).toBe("none");
    expect(onOpen({ linked: false, perm: "granted", asked: true, last: "denied" })).toBe("load");   // the API wins
  });
  it("no Permissions API (unknown) and no answer yet counts as not decided", () => {
    expect(onOpen({ linked: false, perm: "unknown", asked: false })).toBe("ask");
    expect(onOpen({ linked: false, perm: "unknown", asked: true })).toBe("button");
  });
  it("the page loads after a hand pick of the city: the map of that city, no panel and no question", () => {
    expect(onOpen({ linked: false, perm: "granted", asked: true, picked: true })).toBe("none");
    expect(onOpen({ linked: false, perm: "prompt", asked: true, picked: true })).toBe("none");
    expect(onOpen({ linked: false, perm: "prompt", asked: false, picked: true })).toBe("none");
    expect(onOpen({ linked: false, perm: "unknown", asked: true, last: "granted", picked: true })).toBe("none");
    expect(onOpen({ linked: false, perm: "granted", asked: true, picked: false })).toBe("load");
  });
  it("favourites in this city: the page opens on them, whatever the location answer", () => {
    expect(onOpen({ linked: false, perm: "granted", asked: true, favs: true })).toBe("favs");
    expect(onOpen({ linked: false, perm: "prompt", asked: false, favs: true })).toBe("favs");
    expect(onOpen({ linked: false, perm: "denied", asked: true, favs: true })).toBe("favs");
    expect(onOpen({ linked: false, perm: "unknown", asked: false, favs: true })).toBe("favs");
  });
  it("favourites never override a link or a hand pick of the city", () => {
    expect(onOpen({ linked: true, perm: "granted", asked: true, favs: true })).toBe("none");
    expect(onOpen({ linked: false, perm: "granted", asked: true, favs: true, picked: true })).toBe("none");
  });
  it("no favourites: the location rules as before", () => {
    expect(onOpen({ linked: false, perm: "granted", asked: true, favs: false })).toBe("load");
    expect(onOpen({ linked: false, perm: "prompt", asked: false, favs: false })).toBe("ask");
  });
});

describe("elsewhere", () => {
  it("no fix, or the fix is in the city on show: nothing to say", () => {
    expect(elsewhere({ fixCity: null, cityId: "athens", hasPos: false, locked: false })).toBe(null);
    expect(elsewhere({ fixCity: "athens", cityId: "athens", hasPos: true, locked: false })).toBe(null);
    expect(elsewhere({ fixCity: "athens", cityId: "athens", hasPos: true, locked: true })).toBe(null);
  });
  it("a city the user chose (picker or URL) stays: one tap goes to the fix's city, no picker", () => {
    expect(elsewhere({ fixCity: "athens", cityId: "ioannina", hasPos: true, locked: true })).toBe("go");
  });
  it("a chosen city and a fix in no known city: nothing to say (the list says no stops near)", () => {
    expect(elsewhere({ fixCity: null, cityId: "ioannina", hasPos: true, locked: true })).toBe(null);
  });
  it("no chosen city: the panel asks which one", () => {
    expect(elsewhere({ fixCity: "athens", cityId: "ioannina", hasPos: true, locked: false })).toBe("pick");
    expect(elsewhere({ fixCity: null, cityId: "ioannina", hasPos: true, locked: false })).toBe("pick");
  });
});

describe("distText", () => {
  it("metres in tens under 1 km, then km with one decimal and a Greek comma", () => {
    expect(distText(0)).toBe("0 μ");
    expect(distText(14)).toBe("10 μ");
    expect(distText(126)).toBe("130 μ");
    expect(distText(995)).toBe("1 χλμ");
    expect(distText(1240)).toBe("1,2 χλμ");
  });
});

describe("titleCase before the accents are loaded", () => {
  it("names in capitals as names, no accents yet (accents.json is its own chunk, loaded with the stop index)", () => {
    expect(titleCase("ΑΓΙΑΣ ΤΡΙΑΔΟΣ")).toBe("Αγιας Τριαδος");
  });
});

describe("titleCase", () => {
  beforeAll(() => loadAccents());
  it("OASA's capitals as a name: first letter of each word up, the rest down, final sigma kept", () => {
    expect(titleCase("ΠΛ. ΚΥΨΕΛΗΣ")).toBe("Πλ. Κυψέλης");
  });
  it("puts the accents OASA leaves out back (accents.json), the first letter's too; an unknown word stays as written", () => {
    expect(titleCase("ΑΓΙΑΣ ΤΡΙΑΔΟΣ")).toBe("Αγίας Τριάδος");
    expect(titleCase("ΑΓΙΟΣ ΔΗΜΗΤΡΙΟΣ")).toBe("Άγιος Δημήτριος");
    expect(titleCase("ΠΕΙΡΑΙΑΣ - ΣΥΝΤΑΓΜΑ")).toBe("Πειραιάς - Σύνταγμα");
    expect(titleCase("ΧΩΡΙΣΤΟΝΟΜΑΞΥΖ")).toBe("Χωριστονομαξυζ");
    expect(titleCase("ΠΛ ΚΥΨΕΛΗΣ (ΤΕΡΜΑ 036)")).toBe("Πλ Κυψέλης (Τέρμα 036)");
    expect(titleCase("ΣΤ.ΚΑΤΕΧΑΚΗ-ΓΑΛΑΤΣΙ")).toBe("Στ.Κατεχάκη-Γαλάτσι");
    expect(titleCase("Ήδη γραμμένο")).toBe("Ήδη γραμμένο");   // words not in capitals are left as they are
    expect(titleCase("ΚΑΙΣΑΡΙΑΝΗ (Προσωρινή λόγω έργων)")).toBe("Καισαριανή (Προσωρινή λόγω έργων)");
    expect(titleCase("Α ΚΥΨΕΛΗ")).toBe("Α Κυψέλη");
    expect(titleCase("ΑΣ ΠΑΜΕ")).toBe("Ας Παμε");   // a final sigma in a two-letter word
  });
  it("Athens names the word lists lack, spelled by hand (scripts/accents.py EXTRA)", () => {
    expect(titleCase("ΑΡΓΥΡΟΥΠΟΛΕΩΣ")).toBe("Αργυρουπόλεως");
    expect(titleCase("ΚΑΛΟΓΡΕΖΑΣ")).toBe("Καλογρέζας");
    expect(titleCase("ΘΡΑΚΟΜΑΚΕΔΟΝΩΝ")).toBe("Θρακομακεδόνων");
    expect(titleCase("ΠΑΡΝΗΘΟΣ")).toBe("Πάρνηθος");
  });
  it("acronyms stay in capitals", () => {
    expect(titleCase("ΙΚΑ ΚΥΨΕΛΗΣ")).toBe("ΙΚΑ Κυψέλης");
    expect(titleCase("ΣΤ. ΗΣΑΠ")).toBe("Στ. ΗΣΑΠ");
    expect(titleCase("ΟΤΕ")).toBe("ΟΤΕ");
    expect(titleCase("ΕΡΤ")).toBe("ΕΡΤ");
    expect(titleCase("ΛΑΣΚΑΡΕΩΣ")).toBe("Λασκάρεως");
  });
});

describe("walkMin", () => {
  it("minutes on foot at 80 m a minute, at least 1", () => {
    expect(walkMin(0)).toBe(1);
    expect(walkMin(230)).toBe(3);
    expect(walkMin(1000)).toBe(13);
  });
});

describe("foldRows", () => {
  const r = (line: string) => ({ line });
  it("closed: the first n rows, then the other lines (rows first, then the quiet ones), once each", () => {
    expect(foldRows([r("oasa:1"), r("oasa:2"), r("oasa:3")], ["9"], 2, false)).toEqual({ shown: [r("oasa:1"), r("oasa:2")], rest: ["3", "9"], more: true });
  });
  it("a third bus of a line already shown still needs the toggle", () => {
    expect(foldRows([r("oasa:1"), r("oasa:2"), r("oasa:1")], [], 2, false)).toEqual({ shown: [r("oasa:1"), r("oasa:2")], rest: [], more: true });
  });
  it("nothing more to show: no toggle", () => {
    expect(foldRows([r("oasa:1")], [], 2, false)).toEqual({ shown: [r("oasa:1")], rest: [], more: false });
  });
  it("open: every row, and the toggle to close it", () => {
    expect(foldRows([r("oasa:1"), r("oasa:2"), r("oasa:3")], [], 2, true)).toEqual({ shown: [r("oasa:1"), r("oasa:2"), r("oasa:3")], rest: [], more: true });
  });
});

describe("rowNote", () => {
  it("live and late by 2 minutes or more, live on time, live with no delay known, timetable", () => {
    expect(rowNote({ live: true, delay_s: 180 })).toEqual({ text: "αργεί 3′", tone: "late" });
    expect(rowNote({ live: true, delay_s: 60 })).toEqual({ text: "στην ώρα του", tone: "ok" });
    expect(rowNote({ live: true, delay_s: null })).toEqual({ text: "ζωντανά", tone: "muted" });
    expect(rowNote({ live: false, delay_s: null })).toEqual({ text: "από το πρόγραμμα", tone: "muted" });
  });
});
