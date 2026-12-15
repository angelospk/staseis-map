import { expect, test } from "@playwright/test";
import { APP_STORE, PLAY_STORE } from "../../src/lib/appPromo";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("Android redirects /app/ to Google Play", async ({ page }) => {
  await page.route("https://play.google.com/**", route =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Google Play</body></html>" }),
  );
  await page.goto("/app/");
  await page.waitForURL(PLAY_STORE);
  expect(page.url()).toBe(PLAY_STORE);
});

test("iPhone redirects /app/ to the App Store", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ userAgent: IPHONE_UA, baseURL });
  const page = await ctx.newPage();
  await page.route("https://apps.apple.com/**", route =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>App Store</body></html>" }),
  );
  await page.goto("/app/");
  await page.waitForURL(APP_STORE);
  expect(page.url()).toBe(APP_STORE);
  await ctx.close();
});

test("Desktop stays on /app/ and shows both store links", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ userAgent: DESKTOP_UA, hasTouch: false, baseURL });
  const page = await ctx.newPage();
  await page.goto("/app/");
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.getByRole("link", { name: /App Store/ })).toHaveAttribute("href", APP_STORE);
  await expect(page.getByRole("link", { name: /Google Play/ })).toHaveAttribute("href", PLAY_STORE);
  await expect(page.getByRole("link", { name: /staseis\.gr/ })).toHaveAttribute("href", "/");
  await ctx.close();
});
