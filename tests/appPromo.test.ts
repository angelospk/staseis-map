import { describe, expect, it } from "vitest";
import { DELAY_MS, storeFor, storesFor } from "../src/lib/appPromo";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

describe("app promo timing", () => {
  it("waits at least one minute before becoming due", () => expect(DELAY_MS).toBeGreaterThanOrEqual(60_000));
});

describe("storeFor", () => {
  it("an iPhone gets the App Store, an Android phone Google Play", () => {
    expect(storeFor(IPHONE)).toBe("ios");
    expect(storeFor(PIXEL)).toBe("android");
  });
  it("an iPad asking for the desktop site (a Mac with touch) gets the App Store", () => {
    expect(storeFor(MAC, 5)).toBe("ios");
  });
  it("a computer gets neither: both are offered", () => {
    expect(storeFor(MAC)).toBeNull();
    expect(storesFor(null)).toEqual(["ios", "android"]);
    expect(storesFor("android")).toEqual(["android"]);
  });
});
