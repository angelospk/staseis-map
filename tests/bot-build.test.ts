// The deployed bot is a node bundle: vitest defines import.meta.env, node does not (web#138).
import { execFileSync, spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("the built bot starts and asks for its token", () => {
  execFileSync("bun", ["run", "bot:build"], { stdio: "pipe" });
  const run = spawnSync("node", ["dist-bot/oasa-bus-bot.mjs"], { env: { PATH: process.env.PATH }, encoding: "utf8", timeout: 15_000 });
  expect(run.stderr).toContain("TELEGRAM_TOKEN is not set");
  expect(run.status).toBe(2);
}, 60_000);
