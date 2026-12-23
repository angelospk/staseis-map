// Runs the app's stop alert (alerts.ts) on every new line data; loaded with the first alert. Each hit:
// a card in the panel until dismissed, a system notification when allowed (not for a push alert: the bot
// sends that one), a vibration.

import { untrack } from "svelte";
import { AlertWatch, alertHitWording, alertTitle } from "./alerts";
import { PAGE_CITY } from "./config";
import type { AppState } from "./state.svelte";

const USE_SPEED = PAGE_CITY !== "athens" && PAGE_CITY !== "thessaloniki";

export function watchAlerts(app: AppState) {
  const watch = new AlertWatch();
  return $effect.root(() => {
    $effect(() => {
      const a = app.alert, live = app.live, statics = app.statics;
      if (!a || (a.rep && a.push)) return;   // a weekly push alert runs on the server
      for (const h of watch.check(a, live, statics, untrack(app.serverMs) / 1000, USE_SPEED)) {
        const stop = statics[h.line]?.stops[h.stop]?.name.trim() || a.label;
        const w = alertHitWording(h, stop);
        const leave = h.leaveNow || h.leaveDelayS != null;
        void notify(untrack(() => app.alertHit(h, stop)), !!a.push, leave ? w.title : alertTitle(h.line, stop), leave ? w.body : undefined);
      }
    });
  });
}

async function notify(text: string, pushed: boolean, title: string, body?: string) {
  navigator.vibrate?.([200, 100, 200]);
  if (pushed || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const opts = { body: body ?? text, tag: text, icon: `${import.meta.env.BASE_URL}favicon.svg` };
  try {
    // The worker registered with the alert may still be starting: wait for it a little.
    const reg = await navigator.serviceWorker?.getRegistration();
    const ready = reg && (reg.active ? reg : await Promise.race([navigator.serviceWorker.ready, new Promise<null>(r => setTimeout(r, 5000, null))]));
    if (ready) await ready.showNotification(title, opts);
    else if (!reg) new Notification(title, opts);
  } catch { /* the card in the page is still there */ }
}
