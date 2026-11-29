import { describe, expect, it } from "vitest";
import { contentTokens, styleOnlyEdit } from "./constrained-edit";

describe("contentTokens", () => {
  it("keeps characters, drops punctuation and sentence particles", () => {
    expect(contentTokens("在吃呀！真的吗？")).toEqual(["在", "吃", "真", "的", "吗"]);
  });

  it("keeps digits and latin letters as content", () => {
    expect(contentTokens("我考了 98 分 ok！")).toEqual(["我", "考", "了", "9", "8", "分", "o", "k"]);
  });
});

describe("styleOnlyEdit", () => {
  it("accepts punctuation-only edits", () => {
    expect(styleOnlyEdit("在吃", "在吃。").ok).toBe(true);
    expect(styleOnlyEdit("在吃。", "在吃").ok).toBe(true);
    expect(styleOnlyEdit("在吃", "在吃～").ok).toBe(true);
    expect(styleOnlyEdit("在吃，你呢", "在吃 你呢").ok).toBe(true);
  });

  it("accepts particle edits", () => {
    expect(styleOnlyEdit("在吃", "在吃呀").ok).toBe(true);
    expect(styleOnlyEdit("在吃呀", "在吃").ok).toBe(true);
    expect(styleOnlyEdit("好", "好嘛").ok).toBe(true);
    // A whole laugh run is a lot of characters to add to a two-character
    // line; the distance cap keeps the guard from accepting a rewritten line.
    expect(styleOnlyEdit("在吃", "在吃哈哈哈哈")).toEqual({ ok: false, reason: "too_far" });
    expect(styleOnlyEdit("在吃呢", "在吃呢哈哈哈").ok).toBe(true);
  });

  it("accepts line-break and emoji changes because they are symbols", () => {
    expect(styleOnlyEdit("在吃呢刚到家", "在吃呢\n刚到家").ok).toBe(true);
    expect(styleOnlyEdit("在吃", "在吃😊").ok).toBe(true);
  });

  it("rejects added, dropped, replaced, or reordered content", () => {
    expect(styleOnlyEdit("在吃", "在吃饭")).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect(styleOnlyEdit("在吃饭", "在吃")).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect(styleOnlyEdit("在吃", "在喝")).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect(styleOnlyEdit("我在吃", "吃我在")).toEqual({
      ok: false,
      reason: "content_changed",
    });
  });

  it("rejects an empty edit", () => {
    expect(styleOnlyEdit("在吃", "   ")).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects a punctuation-padded rewrite that is far too long", () => {
    const padded = `在吃${"。".repeat(80)}`;
    expect(styleOnlyEdit("在吃", padded)).toMatchObject({ ok: false });
  });

  it("reports the measured edit distance on an accepted edit", () => {
    const result = styleOnlyEdit("在吃", "在吃。");
    expect(result.ok).toBe(true);
    expect(result.distance).toBe(1);
    expect(result.ratio).toBeCloseTo(1 / 3, 5);
  });

  it("does not treat one long paragraph as a style edit of another", () => {
    const original = "今天下班路上堵了很久，到家已经八点多了，随便煮了碗面吃";
    const rewritten = "刚到家，路上堵得厉害，八点多才吃上饭，就煮了面";
    expect(styleOnlyEdit(original, rewritten)).toMatchObject({ ok: false });
  });
});
