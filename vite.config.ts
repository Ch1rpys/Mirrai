import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { serviceWorkerCacheVersion as computeCacheVersion } from "./client/src/lib/sw-cache-version";

/**
 * The repository root, found from wherever this config is running.
 *
 * The config is loaded two ways: by Vite itself (`vite build`, `vite dev`)
 * and inlined into the server bundle by esbuild (the hand-rolled dev server
 * in `server/_core/vite.ts` imports it). In the first case
 * `import.meta.dirname` is this file's directory — the repository root. In
 * the second case esbuild rewrites `import.meta.dirname` to the bundle's
 * output directory (`dist/mirrai-<name>/`), so every path below would point
 * into a directory that does not exist: Vite's root became
 * `dist/mirrai-<name>/client`, `/src/main.tsx` fell through to the SPA
 * fallback and the page loaded HTML where it expected JavaScript. The
 * candidates are tried in order and the first one that actually contains
 * the client entry wins; production (`cwd` = repo root) and tsx both pass
 * the first candidate, the bundle passes the second.
 */
const projectRoot = (() => {
  const candidates = [
    import.meta.dirname,
    process.cwd(),
    path.resolve(import.meta.dirname, "..", ".."),
  ];
  return (
    candidates.find((candidate) => {
      try {
        return fs.existsSync(path.resolve(candidate, "client", "index.html"));
      } catch {
        return false;
      }
    }) ?? import.meta.dirname
  );
})();

/**
 * The service worker's cache is named after the release.
 *
 * The name is the whole invalidation mechanism: the activate step
 * deletes every cache whose name is not this one. It was a constant
 * that a human had to remember to change — and the files in the cache
 * that the build does not hash (the manifest, the icons, the font)
 * stayed at the version from the very first install for ever.
 *
 * The name is now the hash of those files, so it changes exactly when
 * they change.
 */
function serviceWorkerCacheVersion(): Plugin {
  return {
    name: "mirrai-service-worker-cache-version",
    apply: "build",
    /**
     * The service worker lives in the public directory, so it is copied
     * rather than bundled — and the copy is rewritten afterwards.
     */
    closeBundle() {
      const publicDir = path.resolve(projectRoot, "client", "public");
      const version = computeCacheVersion(publicDir);
      for (const outDir of [
        path.resolve(projectRoot, "dist", "public"),
      ]) {
        const sw = path.join(outDir, "sw.js");
        if (!fs.existsSync(sw)) continue;
        const source = fs.readFileSync(sw, "utf-8");
        fs.writeFileSync(
          sw,
          source.replace(
            /const CACHE_VERSION = "[^"]*"/,
            `const CACHE_VERSION = "${version}"`,
          ),
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorkerCacheVersion()],
  resolve: {
    alias: {
      "@": path.resolve(projectRoot, "client", "src"),
      "@shared": path.resolve(projectRoot, "shared"),
    },
  },
  envDir: projectRoot,
  root: path.resolve(projectRoot, "client"),
  publicDir: path.resolve(projectRoot, "client", "public"),
  build: {
    outDir: path.resolve(projectRoot, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom"],
          motion: ["framer-motion"],
          charts: ["recharts"],
        },
      },
    },
  },
  server: {
    host: true,
    allowedHosts: ["localhost", "127.0.0.1"],
  },
});
