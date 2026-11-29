import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  /**
   * The automatic JSX transform.
   *
   * Without it the component tests need `import React from "react"` in
   * every file, because the classic transform puts `React` in scope.
   */
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    /**
     * Database tests share one database, so they cannot run side by side.
     *
     * Several DB test files truncate or clean the whole schema
     * (`server/backup-db.test.ts` runs a real backup round trip), and with
     * file parallelism on a file's cleanup could delete another file's
     * fixture mid-test: CI reproduced "Persona not found" in db-search when
     * backup-db's TRUNCATE landed inside it. The CLI's
     * `--no-file-parallelism` did not reach the runner through `pnpm test`
     * in CI, so the setting is derived from the environment instead: when a
     * DATABASE_URL is present the database tests run one file at a time,
     * and without it (the common local/CI gate path) the suite keeps its
     * parallelism.
     */
    fileParallelism: !process.env.DATABASE_URL,
    /**
     * How long one test may take.
     *
     * Some tests are CPU-heavy on purpose: they measure the 5126-line
     * fixture three times, scan every source file for an unused copy key,
     * or run a layered distillation over the whole fixture. In isolation
     * they take one to three seconds; under the full suite's parallelism
     * the same work can take eight or ten — the default 5s limit then
     * fails them for being slow, not for being wrong. The limit is only a
     * ceiling: no assertion is relaxed, and a test that really hangs
     * still fails after it.
     */
    testTimeout: 30_000,
    /**
     * The component tests need a DOM.
     *
     * The interface had none, because there was nowhere to run them. Now
     * there is: the `.test.tsx` files get a browser-shaped environment,
     * and everything else stays in node.
     *
     * The option that used to do this — `environmentMatchGlobs` — was
     * removed from Vitest, so it had been doing nothing at all: a
     * component test without its own `// @vitest-environment jsdom`
     * line ran in node and failed on `document is not defined`, with
     * nothing pointing at the reason.
     */
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            "server/**/*.test.ts",
            "server/**/*.spec.ts",
            "client/**/*.test.ts",
            "client/**/*.spec.ts",
            // The shared modules are read by both sides, and they carry rules of
            // their own — the graduation mode, the time zones, the copy tables.
            // They deserve tests that actually run.
            "shared/**/*.test.ts",
            "shared/**/*.spec.ts",
            // The command line's own test (C9.6): the manual names
            // `scripts/mirrai.test.ts`, and the script is not inside the
            // three app directories.
            "scripts/**/*.test.ts",
            "scripts/**/*.spec.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "browser",
          environment: "jsdom",
          include: [
            "client/**/*.test.tsx",
            "client/**/*.spec.tsx",
          ],
        },
      },
    ],
    setupFiles: ["client/src/test/setup.ts"],
    /**
     * `streamdown` is loaded into the test process rather than left to
     * Node.
     *
     * It imports KaTeX's stylesheet, and Node cannot load a `.css` file
     * — so an externalised `streamdown` fails at import time and the test
     * that renders the real markdown pipeline cannot run. Letting Vite
     * handle it means the stylesheet is stubbed, which is all a test
     * needs.
     */
    server: {
      deps: {
        inline: ["streamdown"],
      },
    },
  },
});
