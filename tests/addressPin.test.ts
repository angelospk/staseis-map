import { describe, expect, it } from "vitest";
import { confirmAddressPin, needsAddressPin, type Place } from "../src/lib/geo";

const draft: Place = {
  label: "Πανεπιστημίου",
  hint: "Δεν επιβεβαιώθηκε ο αριθμός 30 · Αθήνα",
  address: "unconfirmed",
  requested: "Πανεπιστημίου 30",
  pts: [[37.98, 23.73]],
  lines: [],
  kind: "street",
};

describe("address pin", () => {
  it("needs a pin only for an unconfirmed number or an ambiguous match", () => {
    expect(needsAddressPin(draft)).toBe(true);
    expect(needsAddressPin({ ...draft, address: "ambiguous" })).toBe(true);
    expect(needsAddressPin({ ...draft, address: "matched" })).toBe(false);
    expect(needsAddressPin({ ...draft, address: undefined })).toBe(false);
  });
  it("turns the chosen map point into a confirmed destination with the requested address", () => {
    const picked = confirmAddressPin(draft, [37.985, 23.735]);
    expect(picked).toMatchObject({
      label: "Πανεπιστημίου 30",
      hint: "Αθήνα · Επιλεγμένο σημείο",
      pts: [[37.985, 23.735]],
      kind: "street",
    });
    expect(picked.address).toBeUndefined();
    expect(picked.requested).toBeUndefined();
    expect(needsAddressPin(picked)).toBe(false);
  });
  it("keeps an already complete label when the search did not stash one", () => {
    const picked = confirmAddressPin({ ...draft, label: "Σταδίου 10", requested: undefined }, [37.99, 23.74]);
    expect(picked.label).toBe("Σταδίου 10");
    expect(picked.hint).toBe("Αθήνα · Επιλεγμένο σημείο");
  });
});
