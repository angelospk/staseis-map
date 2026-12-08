// End-to-end tests (tests/e2e/*.spec.ts): the production build in Chromium at phone size, with the backend
// replayed from recorded answers (tests/e2e/net.ts). `npm run e2e` builds and runs them; `npm run e2e:record`
// records the answers again from the live servers.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  timeout: 30_000,
  use: {
    baseURL: "http://localhost:4173",
    ...devices["Pixel 7"],
    locale: "el-GR",
    timezoneId: "Europe/Athens",
    serviceWorkers: "block", // answers come from the recording, never from a cache of an earlier run
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
  },
});
