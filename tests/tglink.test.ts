import { describe, expect, it } from "vitest";
import { decodeAlert, encodeAlert, encodeLeave, MAX_PAYLOAD, repDaysLabel, repDaysPhrase, repText, tgStart, tgStartLeave } from "../src/lib/tglink";
import type { TripIndex } from "../src/lib/trip";

const ix: TripIndex = {
  v: "2026-07-08",
  s: Array.from({ length: 60 }, (_, k) => [`S${k}`, 38, 23.7]),
  l: { "622": { "5433": [0, 1, 2, 3], "5432": [3, 2, 1, 0] }, "Α1": { "10": Array.from({ length: 50 }, (_, k) => k) }, "040": { "1": [5, 6] } },
};
const pick = (line: string, id: string, i: number) => ({ line, variants: [{ id, i }] });

describe("encodeAlert / decodeAlert", () => {
  it("shares the iOS suspension version and rejects links across closures", () => {
    const plain = { ...ix, v: "2026-11-18", l: { "622": { "5433": [0, 1, 2] } } };
    const closed = { ...plain, v: "2026-11-18-closed-400507" };
    const lines = [pick("622", "5433", 2)];
    const p = encodeAlert(closed, 3, lines)!;
    expect(p).toBe("11xt-NDAwNTA3_300002");
    expect(decodeAlert(closed, p)).toEqual({ ok: true, n: 3, lines });
    expect(decodeAlert(plain, p)).toEqual({ ok: false, why: "old" });
    expect(decodeAlert(closed, encodeAlert(plain, 3, lines)!)).toEqual({ ok: false, why: "old" });
    expect(decodeAlert({ ...closed, v: closed.v + ",400508" }, p)).toEqual({ ok: false, why: "old" });
    const rep = { days: 31, start: 480, len: 60 };
    const link = tgStart("athens", closed, 3, Array(20).fill(lines[0]), rep)!;
    expect(link.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    expect(decodeAlert(closed, link)).toMatchObject({ ok: true, n: 3, rep });
  });

  it("round-trips lines, variants, boarding positions and n, in the link alphabet", () => {
    const lines = [{ line: "622", variants: [{ id: "5433", i: 2 }, { id: "5432", i: 1 }] }, pick("Α1", "10", 45)];
    const p = encodeAlert(ix, 3, lines)!;
    expect(p).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(p.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    expect(decodeAlert(ix, p)).toEqual({ ok: true, n: 3, lines });
  });

  it("keeps the first entries that fit 64 characters", () => {
    const many = Array.from({ length: 20 }, (_, k) => ({ id: "10", i: k }));
    const p = encodeAlert(ix, 2, [{ line: "Α1", variants: many }])!;
    expect(p.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    const d = decodeAlert(ix, p);
    expect(d.ok && d.lines[0].variants.map(v => v.i)).toEqual(Array.from({ length: 11 }, (_, k) => k));
  });

  it("gives null when nothing can be encoded", () => {
    expect(encodeAlert(ix, 3, [pick("999", "1", 0)])).toBeNull();
    expect(encodeAlert(ix, 3, [pick("622", "5433", 9)])).toBeNull();   // no stop 9
    expect(encodeAlert(ix, 9, [pick("622", "5433", 1)])).toBeNull();   // n out of range
    expect(encodeAlert(ix, 8, [pick("622", "5433", 1)])).toBeNull();
  });

  it("carries up to 7 stops ahead", () => {
    const p = encodeAlert(ix, 7, [pick("622", "5433", 2)])!;
    expect(decodeAlert(ix, p)).toMatchObject({ ok: true, n: 7 });
  });

  it("refuses links from other stop data and broken links", () => {
    const p = encodeAlert(ix, 3, [pick("622", "5433", 2)])!;
    expect(decodeAlert({ ...ix, v: "2026-10-08" }, p)).toEqual({ ok: false, why: "old" });
    for (const bad of ["", "x", p + "a", p.slice(0, -1), p.replace(/^1/, "2"), "1" + p.slice(1, 4) + "0" + p.slice(5), p + "!!!!!"])
      expect(decodeAlert(ix, bad).ok).toBe(false);
    const far = p.slice(0, 5) + "zz" + p.slice(7);   // line index out of range
    expect(decodeAlert(ix, far)).toEqual({ ok: false, why: "bad" });
  });

  it("merges entries of one line in order", () => {
    const p = encodeAlert(ix, 1, [pick("040", "1", 0), pick("622", "5432", 1)])!;
    const d = decodeAlert(ix, p);
    expect(d.ok && d.lines.map(l => l.line)).toEqual(["040", "622"]);
  });
});

describe("repText", () => {
  const table: [number, string, string][] = [
    [127, "Κάθε μέρα", "κάθε μέρα"],
    [31, "Καθημερινές", "τις καθημερινές"],
    [96, "Σαββατοκύριακο", "κάθε Σαββατοκύριακο"],
    [1, "Κάθε Δευτέρα", "κάθε Δευτέρα"],
    [2, "Κάθε Τρίτη", "κάθε Τρίτη"],
    [4, "Κάθε Τετάρτη", "κάθε Τετάρτη"],
    [8, "Κάθε Πέμπτη", "κάθε Πέμπτη"],
    [16, "Κάθε Παρασκευή", "κάθε Παρασκευή"],
    [32, "Κάθε Σάββατο", "κάθε Σάββατο"],
    [64, "Κάθε Κυριακή", "κάθε Κυριακή"],
    [21, "Δευ, Τετ, Παρ", "κάθε Δευ, Τετ, Παρ"],
  ];

  it("names every set of days as a label and in a phrase", () => {
    for (const [days, label, phrase] of table) {
      expect(repDaysLabel(days)).toBe(label);
      expect(repDaysPhrase(days)).toBe(phrase);
    }
  });

  it("names no wrong period and keeps the 127 labels apart", () => {
    const labels = new Set<string>();
    for (let days = 1; days <= 127; days++) {
      const label = repDaysLabel(days), phrase = repDaysPhrase(days);
      for (const text of [label, phrase]) expect(text).not.toMatch(/εβδομάδα|undefined/);
      expect(label === "Κάθε μέρα").toBe(days === 127);
      labels.add(label);
    }
    expect(labels.size).toBe(127);
  });

  it("names the days and Athens hours in Greek", () => {
    expect(repText({ days: 31, start: 630, len: 60 })).toBe("Καθημερινές 10:30–11:30");
    expect(repText({ days: 127, start: 0, len: 30 })).toBe("Κάθε μέρα 00:00–00:30");
    expect(repText({ days: 96, start: 1380, len: 60 })).toBe("Σαββατοκύριακο 23:00–24:00");
    expect(repText({ days: 1 | 4, start: 450, len: 90 })).toBe("Δευ, Τετ 07:30–09:00");
  });
});

describe("recurring alerts in the link", () => {
  const lines = [pick("622", "5433", 2)];
  const rep = { days: 31, start: 450, len: 60 };   // weekdays 07:30, for an hour

  it("round-trips days, start and length after a \"2\"", () => {
    const p = encodeAlert(ix, 2, lines, rep)!;
    expect(p[0]).toBe("2");
    expect(p).toMatch(/^[0-9a-z]+$/);
    expect(decodeAlert(ix, p)).toEqual({ ok: true, n: 2, lines, rep });
    expect(decodeAlert(ix, encodeAlert(ix, 2, lines)!)).toEqual({ ok: true, n: 2, lines });   // one-off: no rep
  });

  it("keeps the entries that fit next to the longer head", () => {
    const many = Array.from({ length: 20 }, (_, k) => ({ id: "10", i: k }));
    const p = encodeAlert(ix, 2, [{ line: "Α1", variants: many }], rep)!;
    expect(p.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    const d = decodeAlert(ix, p);
    expect(d.ok && d.lines[0].variants).toHaveLength(10);
  });

  it("refuses a schedule it cannot keep", () => {
    for (const r of [{ days: 0, start: 450, len: 60 }, { days: 128, start: 450, len: 60 }, { days: 31, start: 452, len: 60 },
      { days: 31, start: 450, len: 50 }, { days: 31, start: 450, len: 0 }, { days: 31, start: 450, len: 255 }, { days: 31, start: 1410, len: 60 }])
      expect(encodeAlert(ix, 2, lines, r)).toBeNull();
    const p = encodeAlert(ix, 2, lines, rep)!;
    expect(decodeAlert(ix, p.slice(0, 5) + "00" + p.slice(7)).ok).toBe(false);   // no days
  });
});

describe("leave alerts in the link", () => {
  const lines = [pick("622", "5433", 2)];
  const rep = { days: 31, start: 450, len: 60 };
  const plain = { ...ix, v: "2026-11-18", l: { "622": { "5433": [0, 1, 2] } } };
  const closed = { ...plain, v: "2026-11-18-closed-400507" };
  const pick2 = [pick("622", "5433", 2)];

  it("round-trips walk and margin as kinds 5–8, one-off or weekly, plain or closed", () => {
    const one = encodeLeave(plain, 6, 3, pick2)!;
    expect(one[0]).toBe("5");
    expect(decodeAlert(plain, one)).toEqual({ ok: true, n: 9, lines: pick2, leave: { walkMin: 6, marginMin: 3 } });
    const weekly = encodeLeave(plain, 6, 3, pick2, rep)!;
    expect(weekly[0]).toBe("6");
    expect(decodeAlert(plain, weekly)).toEqual({ ok: true, n: 9, lines: pick2, rep, leave: { walkMin: 6, marginMin: 3 } });
    const cOne = encodeLeave(closed, 60, 10, pick2)!;
    expect(cOne[0]).toBe("7");
    expect(decodeAlert(closed, cOne)).toEqual({ ok: true, n: 70, lines: pick2, leave: { walkMin: 60, marginMin: 10 } });
    const cWeekly = encodeLeave(closed, 1, 1, pick2, rep)!;
    expect(cWeekly[0]).toBe("8");
    expect(decodeAlert(closed, cWeekly)).toEqual({ ok: true, n: 2, lines: pick2, rep, leave: { walkMin: 1, marginMin: 1 } });
    expect(cOne.length).toBeLessThanOrEqual(MAX_PAYLOAD);
  });

  it("rejects links from other data and cross-version links", () => {
    const p = encodeLeave(plain, 6, 3, pick2)!;
    expect(decodeAlert(closed, p)).toEqual({ ok: false, why: "old" });
    expect(decodeAlert(plain, encodeLeave(closed, 6, 3, pick2)!)).toEqual({ ok: false, why: "old" });
    expect(decodeAlert(plain, p + "!!!!!").ok).toBe(false);
  });

  it("validates walk 1..60, margin 1..10, schedule and the 64-character room", () => {
    for (const [w, m] of [[0, 3], [61, 3], [6, 0], [6, 11], [2.5, 3], [6, 3.5]])
      expect(encodeLeave(plain, w, m, pick2)).toBeNull();
    expect(encodeLeave(plain, 6, 3, pick2, { days: 0, start: 450, len: 60 })).toBeNull();
    expect(encodeLeave(plain, 6, 3, [pick("999", "1", 0)])).toBeNull();
    const many = Array.from({ length: 20 }, (_, k) => ({ id: "5433", i: k % 3 }));
    const p = encodeLeave(plain, 6, 3, [{ line: "622", variants: many }])!;
    expect(p.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    const d = decodeAlert(plain, p);
    expect(d.ok && d.lines[0].variants).toHaveLength(11);
    // Bad walk/margin in a hand-made payload.
    expect(decodeAlert(plain, p.slice(0, 4) + "00" + p.slice(6)).ok).toBe(false);
  });

  it("adds the city prefix for Telegram", () => {
    expect(tgStartLeave("athens", plain, 6, 3, pick2)).toBe(encodeLeave(plain, 6, 3, pick2));
    const pat = tgStartLeave("patras", plain, 6, 3, pick2)!;
    expect(pat.startsWith("pat_")).toBe(true);
    expect(decodeAlert(plain, pat.slice(4))).toMatchObject({ ok: true, n: 9, leave: { walkMin: 6, marginMin: 3 } });
    expect(tgStartLeave("nowhere", plain, 6, 3, pick2)).toBeNull();
  });
});
