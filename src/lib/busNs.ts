// The bus ids of this page load: its city's namespace (/v2 id prefix). Athens sends "oasa:",
// Thessaloniki sends "oseth:" (accepting legacy "oasa:" links and bookmarks too), and a citybus.gr
// city sends its backend code ("pat:"). A city switch reloads the page, so one namespace per load.
import { CITIES } from "./cities";
import { PAGE_CITY } from "./config";

export const BUS_NS = CITIES[PAGE_CITY].ns;
const BUS_PREFIXES = PAGE_CITY === "thessaloniki"
  ? Array.from(new Set([`${BUS_NS}:`, "oseth:", "oasa:"]))
  : [`${BUS_NS}:`];
export const busId = (native: string) => `${BUS_NS}:${native}`;
export const isBusId = (id: string) => BUS_PREFIXES.some(p => id.startsWith(p));
export const busNative = (id: string) => id.slice(id.indexOf(":") + 1);
