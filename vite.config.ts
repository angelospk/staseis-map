/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import pkg from "./package.json" with { type: "json" };
import { parseTimetable } from "./src/lib/muniTimes";

// Strip unused MapLibre control SVG icon data-URIs (geolocate, compass, fullscreen, shrink, globe,
// terrain, logo, attrib-button — ~55 KB of inline SVGs) while keeping valid CSS and zoom-in/out intact.
const UNUSED_ML_SEL = /\.maplibregl-ctrl-(?:geolocate|compass|fullscreen|shrink|globe|terrain|logo|attrib-button)\b/;
function trimMaplibreCss(): Plugin {
  return {
    name: "trim-maplibre-css",
    transform(code, id) {
      if (!id.endsWith("maplibre-gl/dist/maplibre-gl.css")) return null;
      // Match simple CSS declaration blocks (no nested braces) and strip data:image/svg+xml inside unused selectors.
      const trimmed = code.replace(/([^{}@]+)\{([^{}]+)\}/g, (full, sel: string, body: string) => {
        if (!UNUSED_ML_SEL.test(sel) || !body.includes("data:image/svg+xml")) return full;
        return `${sel}{${body.replace(/url\((?:"data:image\/svg\+xml[^"]*"|'data:image\/svg\+xml[^']*'|data:image\/svg\+xml[^)]*)\)/g, "none")}}`;
      });
      return { code: trimmed, map: null };
    },
  };
}

// The version shown in the ⓘ sheet: package version, build day (Athens) and commit.
const commit = () => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try { return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; }
};
const built = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Athens" }).format(new Date());

// `import workerUrl from "virtual:maplibre-worker"`. In the build, MapLibre's worker is an
// extra chunk of the main bundle, so it shares the maplibre-gl-shared chunk (a `?worker`
// import would bundle that ~150 KB gzip chunk a second time) and gets a content hash.
function maplibreWorker(): Plugin {
  const id = "\0maplibre-worker";
  let build = false;
  return {
    name: "maplibre-worker",
    configResolved: c => void (build = c.command === "build"),
    resolveId: s => (s === "virtual:maplibre-worker" ? id : undefined),
    load(i) {
      if (i !== id) return;
      if (!build) return `export default "/node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs";`;
      const ref = this.emitFile({ type: "chunk", id: "maplibre-gl/dist/maplibre-gl-worker.mjs", name: "maplibre-worker" });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
}

// /municipal-times.json for both the web and the app: every hand-transcribed timetable
// (data/municipal) that passes parseTimetable, without the watch list.
function buildMunicipalTimesJson(): string {
  const dir = "data/municipal";
  const tables = readdirSync(dir).filter(f => f.endsWith(".json")).sort()
    .map(f => parseTimetable(JSON.parse(readFileSync(`${dir}/${f}`, "utf8"))))
    .filter(t => t !== null)
    .map(({ watch: _, ...t }) => t);
  return JSON.stringify({ v: 1, tables });
}

function municipalTimes(): Plugin {
  return {
    name: "municipal-times",
    configureServer(server) {
      const base = server.config.base.endsWith("/") ? server.config.base : `${server.config.base}/`;
      const paths = new Set(["/municipal-times.json", `${base}municipal-times.json`]);
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0];
        if (!url || !paths.has(url)) { next(); return; }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(buildMunicipalTimesJson());
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "municipal-times.json", source: buildMunicipalTimesJson() });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), maplibreWorker(), trimMaplibreCss(), municipalTimes()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILT__: JSON.stringify(built),
    __APP_COMMIT__: JSON.stringify(commit()),
  },
  build: {
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // Keep maplibre-gl and maplibre-gl-shared in separate vendor chunks so app edits never bust
        // MapLibre's cache AND the Web Worker only imports maplibre-gl-shared (no window dependency).
        codeSplitting: {
          groups: [
            { name: "maplibre-gl-shared", test: /node_modules\/maplibre-gl\/dist\/maplibre-gl-shared\.mjs/ },
            { name: "maplibre-gl", test: /node_modules\/maplibre-gl\/dist\/maplibre-gl\.mjs/ },
          ],
        },
      },
    },
  },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
