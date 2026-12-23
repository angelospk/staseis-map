// «Υπάρχει και εφαρμογή»: a one-time note that Στάσεις is in the App Store and Google Play. It shows once per browser
// (SEEN in localStorage), a little after the page opens, over the bare map only; a tap anywhere on it counts as seen.

export const APP_STORE = "https://apps.apple.com/gr/app/staseis-live-transit/id6834789305";
export const PLAY_STORE = "https://play.google.com/store/apps/details?id=gr.staseis.app";
export const SEEN = "appPromoSeen";
export const DELAY_MS = 60_000;

export type Store = "ios" | "android";

/** The store of this device, from its user agent; null on a computer (both stores are offered). iPadOS asks for the
 *  desktop site: a Mac with a touch screen is an iPad. */
export function storeFor(ua: string, touchPoints = 0): Store | null {
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && touchPoints > 1)) return "ios";
  return null;
}

/** The stores to offer: this device's, else both. */
export const storesFor = (s: Store | null): Store[] => (s ? [s] : ["ios", "android"]);

export function seen(): boolean {
  try { return localStorage.getItem(SEEN) != null; } catch { return true; }   // no storage: never nag on every visit
}

export function markSeen() {
  try { localStorage.setItem(SEEN, "1"); } catch { /* private mode */ }
}
