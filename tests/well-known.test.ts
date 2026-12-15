// Verifies Android App Links (/.well-known/assetlinks.json) and iOS Universal Links
// (/.well-known/apple-app-site-association) stay valid JSON and keep legal/static pages excluded.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe(".well-known app link files", () => {
  it("assetlinks.json binds release and dev packages to the signing certificate", () => {
    const raw = readFileSync("public/.well-known/assetlinks.json", "utf8");
    const list = JSON.parse(raw) as Array<{
      relation: string[];
      target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
    }>;
    expect(list.map(e => e.target.package_name)).toEqual(["gr.staseis.app", "gr.staseis.app.dev"]);
    for (const entry of list) {
      expect(entry.relation).toContain("delegate_permission/common.handle_all_urls");
      expect(entry.target.namespace).toBe("android_app");
      expect(entry.target.sha256_cert_fingerprints.length).toBeGreaterThanOrEqual(1);
      for (const fp of entry.target.sha256_cert_fingerprints) {
        expect(fp).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      }
    }
  });

  it("apple-app-site-association binds T8G399L95P.gr.staseis.app and excludes legal/static paths", () => {
    const raw = readFileSync("public/.well-known/apple-app-site-association", "utf8");
    const doc = JSON.parse(raw) as {
      applinks: { details: Array<{ appIDs: string[]; components: Array<{ "/": string; exclude?: boolean }> }> };
    };
    expect(doc.applinks.details).toHaveLength(1);
    const d = doc.applinks.details[0];
    expect(d.appIDs).toEqual(["T8G399L95P.gr.staseis.app"]);
    const excluded = d.components.filter(c => c.exclude).map(c => c["/"]);
    expect(excluded).toContain("/app");
    expect(excluded).toContain("/app/*");
    expect(excluded).toContain("/privacy/*");
    expect(excluded).toContain("/terms/*");
    expect(excluded).toContain("/support/*");
    expect(excluded).toContain("/*/stats/*");
    const included = d.components.filter(c => !c.exclude).map(c => c["/"]);
    expect(included).toEqual(["/", "/*"]);
  });
});
