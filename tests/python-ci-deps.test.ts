import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// lab/segspeed/build.py imports numpy, so its runner must install it before the tests.
const WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/deploy.yml"];

describe("CI Python data-tool tests", () => {
  for (const file of WORKFLOWS) {
    it(`${file} installs numpy before running the segspeed tests`, () => {
      const yml = readFileSync(file, "utf8");
      const tests = yml.indexOf("lab/segspeed/test_build.py");
      expect(tests, "workflow runs the segspeed tests").toBeGreaterThan(-1);
      const install = /pip3?\s+install[^\n]*\bnumpy\b/.exec(yml);
      expect(install, "workflow installs numpy").not.toBeNull();
      expect(install!.index, "numpy is installed before the test step").toBeLessThan(tests);
    });
  }
});
