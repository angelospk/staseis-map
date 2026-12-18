// Curated rules for street names that OSM spells in more than one way.
// Only deterministic normalization and reviewed full-street pairs live here. Do not add
// phonetic substitutions, token removal or fuzzy matching: a wrong exact match sends a
// rider to the wrong building. Evidence and verification dates are part of each rule.

import type { CityId } from "./cities";
import { fold, greeklish } from "./search";

export interface AddressRule {
  id: string;
  city: CityId;
  // Accepted street spellings for the query side, as written on official pages or maps.
  accepted: string[];
  // Street name used by the geocoder (OSM/Tachyon).
  canonical: string;
  municipality: string;
  // Place names the geocoder may return for this municipality.
  municipalities: string[];
  // Street extent this rule covers, in words.
  segment: string;
  evidence: string;
  verified: string;
  // True when the alias must be checked even if the literal query matched, so a bare
  // query can show every municipality as a choice instead of one literal street.
  retryAlways?: boolean;
}

const ATHENS = ["Αθήνα", "Δήμος Αθηναίων", "Δημοτική Ενότητα Αθηνών", "1η Κοινότητα Αθηνών"];
const THESSALONIKI = [
  "Θεσσαλονίκη", "Δήμος Θεσσαλονίκης", "Δημοτική Ενότητα Θεσσαλονίκης",
  "Δημοτική Ενότητα Θεσαλονίκης", // Tachyon's spelling for the city district
  "1η Κοινότητα Θεσσαλονίκης", "2η Κοινότητα Θεσσαλονίκης",
];
const CITY_LOCALITIES: Partial<Record<CityId, string[]>> = { athens: ATHENS, thessaloniki: THESSALONIKI };

export const ADDRESS_RULES: AddressRule[] = [
  {
    id: "athens-28is-oktovriou",
    city: "athens",
    accepted: ["28ης Οκτωβρίου"],
    canonical: "Πατησίων",
    municipality: "Δήμος Αθηναίων",
    municipalities: ATHENS,
    segment: "Οδός Πατησίων εντός Δήμου Αθηναίων",
    evidence: "https://www.namuseum.gr/epikoinonia/",
    verified: "2026-12-18",
    retryAlways: true,
  },
  {
    id: "thessaloniki-manoli-andronikou",
    city: "thessaloniki",
    accepted: ["Μανόλη Ανδρόνικου"],
    canonical: "Μανώλη Ανδρόνικου",
    municipality: "Θεσσαλονίκη",
    municipalities: THESSALONIKI,
    segment: "Οδός Μανώλη Ανδρόνικου, Θεσσαλονίκη",
    evidence: "https://www.openstreetmap.org/way/425163714",
    verified: "2026-12-18",
  },
  {
    id: "thessaloniki-tsimiski",
    city: "thessaloniki",
    accepted: ["Τσιμισκή"],
    canonical: "Ιωάννη Τσιμισκή",
    municipality: "Θεσσαλονίκη",
    municipalities: THESSALONIKI,
    segment: "Οδός Ιωάννη Τσιμισκή, Θεσσαλονίκη",
    evidence: "https://www.openstreetmap.org/way/176665188",
    verified: "2026-12-18",
  },
  {
    id: "thessaloniki-vasileos-georgiou-a",
    city: "thessaloniki",
    accepted: ["Βασιλέως Γεωργίου Α’", "Βασιλέως Γεωργίου Α'"],
    canonical: "Βασιλέως Γεωργίου",
    municipality: "Θεσσαλονίκη",
    municipalities: THESSALONIKI,
    segment: "Οδός Βασιλέως Γεωργίου, Θεσσαλονίκη (όχι η οδός Βασιλέως Γεωργίου Β')",
    evidence: "https://www.openstreetmap.org/way/265497603",
    verified: "2026-12-18",
  },
];

const APOSTROPHES = /[’‘`´ʼ′ʹ᾽᾿]/g;
const greekRe = /[α-ω]/, latinRe = /[a-z]/;

// Fold case, accents, final sigma, apostrophe variants and repeated spaces.
export const normStreet = (s: unknown) =>
  typeof s === "string"
    ? fold(s).replace(APOSTROPHES, "'").replace(/\s+/g, " ").trim()
    : "";

const textMatches = (a: string, b: string) =>
  a.length > 0 && b.length > 0 &&
  (a === b || ((greekRe.test(a) && latinRe.test(b) || latinRe.test(a) && greekRe.test(b)) && greeklish(a) === greeklish(b)));

// Mixed Greek/Latin spellings match by their existing Greeklish key (app parity).
export const sameAddressText = (a: unknown, b: unknown) => textMatches(normStreet(a), normStreet(b));

// Explicit city text may name the municipality or municipal unit that Tachyon returns.
export const sameLocality = (city: CityId, a: unknown, b: unknown) => {
  if (sameAddressText(a, b)) return true;
  const names = CITY_LOCALITIES[city];
  if (!names) return false;
  const key = (value: unknown) => names.some(name => sameAddressText(name, value)) ? names[0] : null;
  const ka = key(a), kb = key(b);
  return !!ka && !!kb && ka === kb;
};

type DescriptorKind = "road" | "avenue";
const DESCRIPTORS = new Map<string, DescriptorKind>([
  ["οδοσ", "road"], ["οδ", "road"], ["λεωφοροσ", "avenue"], ["λεωφ", "avenue"],
]);
const descriptorToken = (token: string) => token.replace(/\.+$/, "");

// Remove one leading Οδός/Λεωφόρος (or abbreviation) token. The caller still compares the
// whole remaining street name and keeps conflicting explicit classes apart.
const parseDescriptor = (normalized: string): { kind: DescriptorKind | null; rest: string } => {
  const parts = normalized.split(" ");
  const kind = parts.length >= 2 ? DESCRIPTORS.get(descriptorToken(parts[0])) ?? null : null;
  return kind ? { kind, rest: parts.slice(1).join(" ") } : { kind: null, rest: normalized };
};
export const stripStreetDescriptor = (normalized: string) => parseDescriptor(normalized).rest;

// Same street for canonical checks: allow a one-sided descriptor but never conflict road/avenue.
export const sameStreetName = (a: unknown, b: unknown) => {
  const na = normStreet(a), nb = normStreet(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const da = parseDescriptor(na), db = parseDescriptor(nb);
  if (da.kind && db.kind && da.kind !== db.kind) return false;
  return (da.rest !== na || db.rest !== nb) && da.rest === db.rest;
};

const formKeys = (forms: string[]) =>
  [...new Set(forms.flatMap(form => {
    const n = normStreet(form);
    return [n, stripStreetDescriptor(n)];
  }).filter(Boolean))];

const rulePlaces = (rule: AddressRule) => formKeys(rule.municipalities);

const placeMatches = (rule: AddressRule, places: string[]) => {
  const keys = rulePlaces(rule);
  return places.some(place => {
    const n = normStreet(place);
    return !!n && keys.some(key => textMatches(n, key));
  });
};

export interface StreetMatchContext {
  number: string;
  locality?: string;
  candidatePlaces: string[];
  city: CityId;
}

export interface StreetMatch {
  via: "exact" | "descriptor" | "rule";
  rule?: AddressRule;
}

export const matchStreet = (queryStreet: unknown, candidateStreet: unknown, ctx: StreetMatchContext): StreetMatch | null => {
  const q = normStreet(queryStreet), c = normStreet(candidateStreet);
  if (!q || !c) return null;
  if (textMatches(q, c)) return { via: "exact" };
  const qd = parseDescriptor(q), cd = parseDescriptor(c);
  const qs = qd.rest, cs = cd.rest;
  if ((qs !== q || cs !== c) && textMatches(qs, cs)
    && (!qd.kind || !cd.kind || qd.kind === cd.kind)) return { via: "descriptor" };
  if (qd.kind && cd.kind && qd.kind !== cd.kind) return null;
  for (const rule of ADDRESS_RULES) {
    if (rule.city !== ctx.city) continue;
    if (ctx.locality && !placeMatches(rule, [ctx.locality])) continue;
    if (!placeMatches(rule, ctx.candidatePlaces)) continue;
    const accepted = formKeys(rule.accepted);
    const canonical = normStreet(rule.canonical);
    if (!accepted.some(key => textMatches(q, key) || textMatches(qs, key))) continue;
    if (![c, cs].some(key => textMatches(key, canonical))) continue;
    return { via: "rule", rule };
  }
  return null;
};

// The single permitted retry: replace a curated accepted street with its canonical name,
// keeping the literal number and the explicit locality.
export function retryForQuery(street: string, number: string, locality: string | undefined, city: CityId): { query: string; rule: AddressRule } | null {
  const q = normStreet(street), qs = stripStreetDescriptor(q);
  for (const rule of ADDRESS_RULES) {
    if (rule.city !== city) continue;
    if (locality && !placeMatches(rule, [locality])) continue;
    const accepted = formKeys(rule.accepted);
    if (!accepted.some(key => textMatches(q, key) || textMatches(qs, key))) continue;
    const cleanNumber = number.replace(/\s+/g, "");
    return {
      query: `${rule.canonical} ${cleanNumber}${locality ? `, ${locality}` : ""}`,
      rule,
    };
  }
  return null;
}
