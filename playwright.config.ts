// End-to-end tests (tests/e2e/*.spec.ts): the production build in Chromium at phone size, with the backend
// replayed from recorded answers (tests/e2e/net.ts). `bun run e2e` builds and runs them; `bun run e2e:record`
// records the answers again from the live servers. `bun run e2e:video` films each scenario
// (scripts/e2e-video.sh), slowed down so a person can follow it.
import { defineConfig, devices } from "@playwright/test";

const VIDEO = process.env.E2E_VIDEO === "1";
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4173);

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Software WebGL renderers contend badly when many maps run at once on a many-core host; keep local runs modest.
  workers: process.env.CI ? undefined : 4,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  timeout: process.env.CI ? 60_000 : 30_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    ...devices["Pixel 7"],
    locale: "el-GR",
    timezoneId: "Europe/Athens",
    serviceWorkers: "block", // answers come from the recording, never from a cache of an earlier run
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: VIDEO ? { mode: "on", size: devices["Pixel 7"].viewport } : "off",
    launchOptions: VIDEO ? { slowMo: 250 } : {},
  },
  webServer: {
    command: `bunx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
  },
});
