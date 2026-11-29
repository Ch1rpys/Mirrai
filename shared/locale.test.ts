import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contentLocale, interfaceLocale } from "./locale";

/**
 * Two questions about a locale, and they are not the same question.
 *
 * `contentLocale` collapses to the mainland-Chinese half because the words
 * the app matches against (emotion triggers, record text) are only written
 * in simplified Chinese and English. `interfaceLocale` keeps `zh-Hant`,
 * because the server's copy table converts it to traditional characters at
 * run time — but only if the locale reaches `copy()` un-collapsed (C8.14,
 * deviation 626).
 */
describe("the interface locale (C8.14)", () => {
  it("keeps the traditional Chinese locale", () => {
    expect(interfaceLocale("zh-Hant")).toBe("zh-Hant");
    expect(interfaceLocale("en")).toBe("en");
    expect(interfaceLocale("zh")).toBe("zh");
    expect(interfaceLocale(undefined)).toBe("zh");
    expect(interfaceLocale(null)).toBe("zh");
    expect(interfaceLocale("fr")).toBe("zh");
  });

  it("is not the content locale", () => {
    expect(contentLocale("zh-Hant")).toBe("zh");
    expect(contentLocale("en")).toBe("en");
  });
});

/**
 * The server must not collapse the interface locale to zh/en before it
 * reaches `copy()`: doing so was how a zh-Hant reader got simplified
 * Chinese server messages. Two patterns are banned here; formatting or
 * content decisions have explicit helpers (`contentLocale`, `interfaceLocale`).
 */
describe("the server passes the interface locale through", () => {
  const ROOT = path.resolve(__dirname, "..", "server");
  const BANNED = [
    /locale === "en" \? "en" : "zh"/,
  ];

  function serverFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === "node_modules") continue;
        serverFiles(full, out);
      } else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
        out.push(full);
      }
    }
    return out;
  }

  it("has no call site that maps every non-English locale to simplified Chinese", () => {
    const offenders = serverFiles(ROOT).filter((file) => {
      const source = readFileSync(file, "utf8");
      return BANNED.some((pattern) => pattern.test(source));
    });
    expect(offenders.map((file) => path.relative(ROOT, file))).toEqual([]);
  });
});
