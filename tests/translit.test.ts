import { describe, expect, it } from "vitest";
import { stopEnglishName, transliterateStop } from "../src/lib/translit";

describe("transliterateStop", () => {
  it("writes common Athens station names in readable ELOT-743 title-case", () => {
    expect(transliterateStop("Σύνταγμα")).toBe("Syntagma");
    expect(transliterateStop("Ομόνοια")).toBe("Omonoia");
    expect(transliterateStop("Μοναστηράκι")).toBe("Monastiraki");
    expect(transliterateStop("Κηφισιά")).toBe("Kifisia");
    expect(transliterateStop("Πειραιάς")).toBe("Peiraias");
    expect(transliterateStop("Ευαγγελισμός")).toBe("Evangelismos");
    expect(transliterateStop("Αθήνα")).toBe("Athina");
    expect(transliterateStop("Θεσσαλονίκη")).toBe("Thessaloniki");
    expect(transliterateStop("Άγιος Δημήτριος")).toBe("Agios Dimitrios");
    expect(transliterateStop("Νέα Ιωνία")).toBe("Nea Ionia");
    expect(transliterateStop("Άνω Πατήσια")).toBe("Ano Patisia");
    expect(transliterateStop("Κάτω Πατήσια")).toBe("Kato Patisia");
    expect(transliterateStop("Μεταξουργείο")).toBe("Metaxourgeio");
    expect(transliterateStop("Θησείο")).toBe("Thiseio");
    expect(transliterateStop("Ηλιούπολη")).toBe("Ilioupoli");
  });

  it("uses σ/ς, ξ, ψ and the χ/θ digraphs", () => {
    expect(transliterateStop("Ανάληψη")).toBe("Analipsi");
    expect(transliterateStop("Βύρωνας")).toBe("Vyronas");
    expect(transliterateStop("Ζωγράφου")).toBe("Zografou");
    expect(transliterateStop("Χαλάνδρι")).toBe("Chalandri");
    expect(transliterateStop("Μαρούσι")).toBe("Marousi");
    expect(transliterateStop("Ψυχικό")).toBe("Psychiko");
    expect(transliterateStop("Ξάνθη")).toBe("Xanthi");
    expect(transliterateStop("Καλλιθέα")).toBe("Kallithea");
    expect(transliterateStop("Μοσχάτο")).toBe("Moschato");
    expect(transliterateStop("Κολυμβάρι")).toBe("Kolymvari");
    expect(transliterateStop("Ασπρόπυργος")).toBe("Aspropyrgos");
  });

  it("applies αυ/ευ/ηυ and ου by the following sound", () => {
    expect(transliterateStop("Αυλών")).toBe("Avlon");
    expect(transliterateStop("Παύλος")).toBe("Pavlos");
    expect(transliterateStop("Εύοσμος")).toBe("Evosmos");
    expect(transliterateStop("Ελευσίνα")).toBe("Elefsina");
    expect(transliterateStop("Ευκαρπία")).toBe("Efkarpia");
    expect(transliterateStop("Ευθύμιος")).toBe("Efthymios");
    expect(transliterateStop("Ηύρα")).toBe("Ivra");
    expect(transliterateStop("Ουρανός")).toBe("Ouranos");
    expect(transliterateStop("Ηλιούπολη")).toBe("Ilioupoli");
  });

  it("transliterates μπ, ντ, γκ, γγ, τσ and τζ at and inside words", () => {
    expect(transliterateStop("Μπραχάμι")).toBe("Brachami");
    expect(transliterateStop("Αμπελόκηποι")).toBe("Ampelokipoi");
    expect(transliterateStop("Νταλάρας")).toBe("Dalaras");
    expect(transliterateStop("Κωνσταντίνος")).toBe("Konstantinos");
    expect(transliterateStop("Γκύζη")).toBe("Gyzi");
    expect(transliterateStop("Αγγελική")).toBe("Angeliki");
    expect(transliterateStop("Τσάτσου")).toBe("Tsatsou");
    expect(transliterateStop("Τζαβέλλα")).toBe("Tzavella");
  });

  it("strips accents and diaeresis, title-cases uppercase names and handles punctuation", () => {
    expect(transliterateStop("ΣΥΝΤΑΓΜΑ")).toBe("Syntagma");
    expect(transliterateStop("σύνταγμα")).toBe("Syntagma");
    expect(transliterateStop("ΣΎΝΤΑΓΜΑ")).toBe("Syntagma");
    expect(transliterateStop("ΠΛΑΤΕΙΑ ΣΥΝΤΑΓΜΑΤΟΣ")).toBe("Plateia Syntagmatos");
    expect(transliterateStop("Χαϊδάρι")).toBe("Chaidari");
    expect(transliterateStop("Αγ. Κωνσταντίνος")).toBe("Ag. Konstantinos");
    expect(transliterateStop("Στάση 4")).toBe("Stasi 4");
    expect(transliterateStop("Αθήνα-Πειραιάς")).toBe("Athina-Peiraias");
    expect(transliterateStop("Όμορφη Πόλη")).toBe("Omorfi Poli");
    expect(transliterateStop("  Σύνταγμα  ")).toBe("Syntagma");
  });

  it("leaves empty and non-Greek names as they are", () => {
    expect(transliterateStop("")).toBe("");
    expect(transliterateStop("   ")).toBe("");
    expect(transliterateStop("Syntagma")).toBe("Syntagma");
    expect(transliterateStop("Stop 4")).toBe("Stop 4");
  });
});

describe("stopEnglishName", () => {
  it("prefers a distinct server name_en, trimmed", () => {
    expect(stopEnglishName("Σύνταγμα", "Syntagma")).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", "  Syntagma  ")).toBe("Syntagma");
    expect(stopEnglishName("Ομόνοια", "Omonia")).toBe("Omonia");
    expect(stopEnglishName("Κηφισιά", "Kifisia")).toBe("Kifisia");
  });

  it("falls back to the transliteration when name_en is missing, blank or repeats the Greek name", () => {
    expect(stopEnglishName("Σύνταγμα")).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", null)).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", undefined)).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", "")).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", "   ")).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", "Σύνταγμα")).toBe("Syntagma");
    expect(stopEnglishName("Σύνταγμα", "ΣΥΝΤΑΓΜΑ")).toBe("Syntagma");
    expect(stopEnglishName("Ομόνοια", "Ομόνοια")).toBe("Omonoia");
  });
});
