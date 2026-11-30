import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { generateChatExportHTML, generateCounselorSummaryHTML, generateManualHTML } from "./_core/export-html";

/**
 * The keepsake.
 *
 * The HTML export was hardcoded Chinese whatever the interface was, so
 * an English-speaking user downloaded a keepsake they could not read.
 * The headings were swapped for a lookup table while the strings they
 * replaced stayed where they were — the table existed and nothing used
 * it. A test is the only thing that catches that.
 */
const params = {
  persona: {
    name: "小A",
    relationshipDesc: "ex-girlfriend",
    createdAt: new Date("2024-01-01T00:00:00Z"),
    farewellLetter: "Thank you for everything.",
    graduatedAt: new Date("2024-02-01T00:00:00Z"),
  },
  messages: [
    {
      role: "user",
      content: "在吗",
      emotionalState: null,
      messageType: "text",
      createdAt: new Date("2024-01-01T10:00:00Z"),
    },
    {
      role: "assistant",
      content: "在的。",
      emotionalState: "warm",
      messageType: "text",
      createdAt: new Date("2024-01-01T10:00:05Z"),
    },
  ],
  memories: [
    {
      title: "第一次见面",
      description: "在图书馆门口",
      category: "milestone",
      date: "2019-05-20",
      createdAt: new Date("2019-05-20T00:00:00Z"),
    },
  ],
  emotionSnapshots: [
    { emotionalState: "warm", messageCount: 3, date: "2024-01-01", createdAt: new Date("2024-01-01T00:00:00Z") },
  ],
  diaryEntries: [
    { date: "2024-01-01", summary: "今天聊了聊。", reflection: "有点想她。" },
  ],
  letters: [
    {
      body: "有件事我一直没说。",
      kind: "letter",
      status: "answered",
      replyText: "我知道。",
      repliedAt: new Date("2024-02-02T00:00:00Z"),
      createdAt: new Date("2024-02-01T00:00:00Z"),
    },
  ],
  intimacy: { score: 720, level: "intimate" },
};

describe("the HTML export", () => {
  it("follows the language it is asked for", () => {
    const zh = generateChatExportHTML(params, "zh");
    const en = generateChatExportHTML(params, "en");

    expect(zh).toContain("<h2>记忆里程碑</h2>");
    expect(en).toContain("<h2>Milestones</h2>");
    expect(en).toContain("<h2>Diaries</h2>");
    expect(en).toContain("<h2>Letters</h2>");
    expect(en).toContain("<h2>The farewell letter</h2>");
  });

  it("does not leave Chinese in the English export", () => {
    const en = generateChatExportHTML(params, "en");
    const han = /[一-鿿]/g;
    const found = en.match(han);
    // The content itself is Chinese — that is the user's own writing. What
    // must not be there is the app's own wording.
    const withoutContent = en
      // The persona's name is the user's own content, not the app's.
      .replace(/小A/g, "")
      .replace(/<p class="mem-title">[^<]*<\/p>/g, "")
      .replace(/<p class="mem-desc">[^<]*<\/p>/g, "")
      .replace(/<p>[^<]*<\/p>/g, "")
      .replace(/<p class="reflection">[^<]*<\/p>/g, "")
      .replace(/<div class="bubble [^"]*">[^<]*<\/div>/g, "");
    expect(withoutContent.match(han)).toBeNull();
  });

  it("says which language it is in", () => {
    expect(generateChatExportHTML(params, "en")).toContain('<html lang="en">');
    expect(generateChatExportHTML(params, "zh")).toContain('<html lang="zh-CN">');
  });

  it("carries the letters, which are the artefact worth keeping", () => {
    const html = generateChatExportHTML(params, "zh");
    expect(html).toContain("有件事我一直没说。");
    expect(html).toContain("我知道。");
  });

  it("names the intimacy level in words, not in a key", () => {
    expect(generateChatExportHTML(params, "zh")).toContain("亲密");
    expect(generateChatExportHTML(params, "en")).toContain("Intimate");
  });
});

describe("the printable manual", () => {
  const fingerprint = {
    samples: 100,
    length: { median: 8, p90: 15, p95: 24, histogram: [] },
    turnChars: { median: 12, p95: 30 },
    endings: {
      period: 0.01,
      ellipsis: 0,
      question: 0.1,
      exclaim: 0,
      tilde: 0,
      emoji: 0,
      particle: 0.6,
      other: 0.29,
    },
    particles: { none: 0.4, 呀: 0.5, 呢: 0 },
    punctuation: {
      commaPerChar: 0,
      spaceAsComma: 0,
      ellipsisForms: { unicode: 0, dots: 0, cjkDots: 0 },
      exclaimRuns: [],
      questionRuns: [],
      halfWidthRate: 0,
      markCount: 0,
    },
    laugh: { rate: 0.2, forms: {}, haRuns: [] },
    reduplication: {},
    emoji: { rate: 0, perLine: 0, top: [] },
    kaomoji: { rate: 0 },
    latin: { rate: 0, abbreviations: {} },
    typoFix: { starRate: 0 },
    script: { traditionalRate: 0 },
    address: {},
    perState: { distant: { endings: { period: 0.9 } } },
  };

  const input = {
    persona: {
      name: "小满",
      relationshipDesc: "前任",
      togetherFrom: "2021-05",
      togetherTo: null,
    },
    personaData: {
      microRules: [
        {
          id: "r1",
          trigger: ["哦"],
          meaning: "冷淡",
          rendering: "回得更短",
          confidence: 0.9,
          source: "auto",
          verified: true,
          evidence: [{ snippet: "<script>alert(1)</script>", at: "2022-03-01T00:00:00.000Z" }],
        },
        {
          id: "r2",
          trigger: ["UNCONFIRMED-TRIGGER"],
          meaning: "UNCONFIRMED-MEANING",
          rendering: "UNCONFIRMED-RENDERING",
          confidence: 0.5,
          source: "auto",
          verified: false,
          evidence: [{ snippet: "UNCONFIRMED-EVIDENCE" }],
        },
      ],
      people: [
        {
          id: "p1",
          name: "琪琪",
          aliases: [],
          relation: "室友",
          side: "them",
          mentions: 12,
          evidence: [{ snippet: "琪琪今天不在", at: "2022-03-02T00:00:00.000Z" }],
          source: "auto",
          verified: true,
        },
        {
          id: "p2",
          name: "UNCONFIRMED-PERSON",
          aliases: [],
          relation: "路过的人",
          side: "them",
          mentions: 2,
          evidence: [{ snippet: "UNCONFIRMED-PERSON-EVIDENCE" }],
          source: "auto",
          verified: false,
        },
      ],
      stances: [
        {
          id: "s1",
          topic: "香菜",
          polarity: "dislike",
          statement: "讨厌香菜",
          evidence: [{ snippet: "香菜不行", at: "2022-03-03T00:00:00.000Z" }],
          source: "auto",
          verified: true,
        },
        {
          id: "s2",
          topic: "UNCONFIRMED-TOPIC",
          polarity: "like",
          statement: "UNCONFIRMED-STANCE",
          evidence: [{ snippet: "UNCONFIRMED-STANCE-EVIDENCE" }],
          source: "auto",
          verified: false,
        },
      ],
      lexicon: [
        {
          id: "l1",
          term: "咕咕",
          gloss: "放鸽子",
          who: "both",
          count: 15,
          evidence: [{ snippet: "你又咕咕了", at: "2022-03-04T00:00:00.000Z" }],
          source: "auto",
          verified: true,
        },
        {
          id: "l2",
          term: "UNCONFIRMED-TERM",
          gloss: "UNCONFIRMED-GLOSS",
          who: "both",
          count: 5,
          evidence: [{ snippet: "UNCONFIRMED-LEXICON-EVIDENCE" }],
          source: "auto",
          verified: false,
        },
      ],
    },
    styleProfile: { fingerprint, triggers: null, conflict: null, routine: null },
  };

  it("escapes the record's own words and leaves the unconfirmed candidates out", () => {
    const html = generateManualHTML(input as never, "zh");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("UNCONFIRMED");
    expect(html).toContain("琪琪");
    expect(html).toContain("讨厌香菜");
    expect(html).toContain("咕咕");
  });

  it("escapes the persona's name once, not twice", () => {
    // The name was escaped before being put into the title, and the whole
    // title was escaped again — so 「小A & 朋友」 came out as
    // 「小A &amp;amp; 朋友」 on the printed page.
    const withSymbols = {
      ...input,
      persona: { ...input.persona, name: "小满 & 朋友" },
    };
    const html = generateManualHTML(withSymbols as never, "zh");
    expect(html).toContain("小满 &amp; 朋友");
    expect(html).not.toContain("&amp;amp;");
  });

  it("leaves out the making-up section when no conflict was measured", () => {
    const html = generateManualHTML(input as never, "zh");
    expect(html).not.toContain("怎么和好");
    expect(html).toContain("这份文档是从你导入的记录里整理的");
  });

  it("prints the measured way of speaking and the footer", () => {
    const html = generateManualHTML(input as never, "zh");
    expect(html).toContain("几乎不用句号");
    expect(html).toContain("从不用「呢」");
    expect(html).toContain("小满 的说明书");
  });

  it("puts the name into every place the footer names them", () => {
    // The footer says the document was not written by them and that it is
    // no substitute for asking them. String.replace only replaced the
    // first {{name}}, so the printed page ended "去问 {{name}}。".
    const html = generateManualHTML(input as never, "zh");
    expect(html).not.toContain("{{name}}");
    expect(html).toContain("它不是 小满 本人写的");
    expect(html).toContain("也不能代替去问 小满。");
    const english = generateManualHTML(input as never, "en");
    expect(english).not.toContain("{{name}}");
    expect(english).toContain("no substitute for asking 小满");
  });

  it("does not print an internal user-act key", () => {
    const withTrigger = {
      ...input,
      styleProfile: {
        ...input.styleProfile,
        triggers: [{
          userAct: "acknowledge",
          to: "distant",
          n: 4,
          examples: [{ text: "嗯", at: "2022-03-01T00:00:00.000Z" }],
        }],
      },
    };
    const html = generateManualHTML(withTrigger as never, "zh");
    expect(html).toContain("只应了一声");
    expect(html).not.toContain("acknowledge");
  });

  it("leaves out a who section that has nothing in it", () => {
    const html = generateManualHTML({
      persona: { name: "小满", relationshipDesc: null, togetherFrom: null, togetherTo: null },
      personaData: {},
      styleProfile: {},
    }, "zh");
    expect(html).not.toContain("<h2>是谁</h2>");
  });

  it("prints evidence dates in the couple's calendar, not the UTC one", () => {
    // A line said at 00:49 in Chengdu is stored as 16:49 UTC on the day
    // before. Slicing the ISO string printed the wrong day.
    const lateNight = {
      ...input,
      timeZone: "Asia/Shanghai",
      personaData: {
        ...input.personaData,
        stances: [
          {
            id: "s-late",
            topic: "香菜",
            polarity: "dislike",
            statement: "不要香菜",
            evidence: [{ snippet: "不要香菜哈", at: "2025-04-16T16:49:28.000Z" }],
            source: "auto",
            verified: true,
          },
        ],
      },
    };
    const html = generateManualHTML(lateNight as never, "zh");
    expect(html).toContain("不要香菜哈");
    expect(html).toContain("2025-04-17");
    expect(html).not.toContain("2025-04-16");
  });

  it("keeps the old ISO date when no usable zone is given", () => {
    // Every caller that does not pass a zone must get exactly what it got
    // before: no behaviour change outside the route that passes one.
    const lateNight = {
      ...input,
      personaData: {
        ...input.personaData,
        stances: [
          {
            id: "s-late",
            topic: "香菜",
            polarity: "dislike",
            statement: "不要香菜",
            evidence: [{ snippet: "不要香菜哈", at: "2025-04-16T16:49:28.000Z" }],
            source: "auto",
            verified: true,
          },
        ],
      },
    };
    const html = generateManualHTML(lateNight as never, "zh");
    expect(html).toContain("2025-04-16");
    const invalidZone = generateManualHTML({ ...lateNight, timeZone: "Not/AZone" } as never, "zh");
    expect(invalidZone).toContain("2025-04-16");
  });

  it("has no model import anywhere in the manual's file", () => {
    const source = readFileSync(path.join(__dirname, "_core", "export-html.ts"), "utf-8");
    expect(source).not.toMatch(/from\s+["'][^"']*server\/llm/);
    expect(source).not.toMatch(/from\s+["']\.\.?\/llm/);
  });
});


describe("the counsellor summary (C4.6)", () => {
  const input = {
    range: "30d" as const,
    from: new Date("2026-02-01T00:00:00Z"),
    to: new Date("2026-03-01T00:00:00Z"),
    moods: [
      { date: "2026-02-02", mood: "happy" },
      { date: "2026-02-03", mood: "melancholy" },
    ],
    weeks: [{ start: "2026-02-02", visits: 3, lateNight: 1, messages: 5 }],
    checkins: [{ answer: "worse" }, { answer: "skipped" }, { answer: "worse" }],
    events: [{ happenedAt: new Date("2026-02-10T12:00:00Z"), title: "关系事件" }],
    safetyCounts: { usage: 1 },
    messages: [
      { role: "user", content: "消息里的哨兵串" },
      { role: "assistant", content: "分身回复的哨兵串" },
    ],
    includeThemes: false,
    includeJournal: false,
    journal: [{ entryDate: "2026-02-11", body: "日记里的哨兵串" }],
    timezone: "Asia/Shanghai",
  };

  it("never carries the conversation, the persona's reply, or the diary by default", () => {
    const html = generateCounselorSummaryHTML(input, "zh");
    expect(html).not.toContain("消息里的哨兵串");
    expect(html).not.toContain("分身回复的哨兵串");
    expect(html).not.toContain("日记里的哨兵串");
    expect(html).toContain("心情打卡");
    expect(html).toContain("更难受");
    expect(html).toContain("关系事件");
    expect(html).toContain("深夜 0–5 点来的 1/5 条");
  });

  /**
   * The safety section printed the database's enum ids.
   *
   * The page is for a person to read: it said "crisis: 1", the internal
   * English id of the event type, on a Chinese page. The ids stay in the
   * database; the page prints words.
   */
  it("prints safety-event types in words, not enum ids (C4.6)", () => {
    const safetyCounts = {
      crisis: 1,
      usage: 2,
      dependency: 1,
      graduation_trajectory: 1,
      distress: 1,
    };
    const zhHtml = generateCounselorSummaryHTML({ ...input, safetyCounts }, "zh");
    expect(zhHtml).toContain("危机信号: 1");
    expect(zhHtml).toContain("使用强度: 2");
    expect(zhHtml).toContain("依赖倾向: 1");
    expect(zhHtml).toContain("情感轨迹: 1");
    expect(zhHtml).toContain("状态不好的迹象: 1");
    expect(zhHtml).not.toContain("crisis:");
    expect(zhHtml).not.toContain("graduation_trajectory:");

    const enHtml = generateCounselorSummaryHTML({ ...input, safetyCounts }, "en");
    expect(enHtml).toContain("A crisis signal: 1");
    expect(enHtml).toContain("Conversation intensity: 2");
    expect(enHtml).not.toContain("crisis:");
  });

  /**
   * Every page has to say what it counts, not only an empty one.
   *
   * The summary counts only what happened inside the app; the imported
   * chat records are not in it by design. A section read "没有记录",
   * which a reader could take as "this person has no records" instead of
   * "this page counts a narrower thing".
   *
   * The note used to be printed only when the whole page was empty — so
   * the partly filled page, the one a reader is actually likely to
   * judge, silently lost the sentence. It belongs under the range on
   * every page, in the same words.
   */
  it("says on every page what it does and does not count (C4.6)", () => {
    const empty = {
      ...input,
      moods: [],
      weeks: [],
      checkins: [],
      events: [],
      safetyCounts: {},
      messages: [],
    };
    const noteZh =
      "这一页只统计应用内的打卡、来访、关系事件和安全事件，不包含导入的聊天记录。这里的「没有记录」只说明这些项目为空，不代表你的记录里什么都没有。";
    const emptyZh = generateCounselorSummaryHTML(empty, "zh");
    const filledZh = generateCounselorSummaryHTML(input, "zh");
    for (const html of [emptyZh, filledZh]) {
      // The same honest sentence, whether or not the page has something.
      expect(html).toContain(noteZh);
      expect(html).toContain("它不是诊断");
      expect(html).not.toMatch(/https?:\/\//);
      expect(html).not.toContain("消息里的哨兵串");
      expect(html).not.toContain("crisis:");
    }
    // Once, and right under the range the note is about.
    expect(filledZh.match(/不包含导入的聊天记录/g)?.length).toBe(1);
    const scopeAt = filledZh.indexOf("不包含导入的聊天记录");
    expect(scopeAt).toBeGreaterThan(filledZh.indexOf("时间范围"));
    expect(scopeAt).toBeLessThan(filledZh.indexOf("心情打卡"));

    const noteEn =
      "This page counts only in-app check-ins, visits, relationship events and safety events; imported chat records are not included. “Nothing recorded” here means these sections are empty, not that you have no records at all.";
    for (const html of [
      generateCounselorSummaryHTML(empty, "en"),
      generateCounselorSummaryHTML(input, "en"),
    ]) {
      expect(html).toContain(noteEn);
      expect(html).toContain("not a diagnosis");
      expect(html).not.toMatch(/https?:\/\//);
    }
  });

  it("says when the theme list was capped (C4.6)", () => {
    // Twelve of forty words silently looked like the whole list.
    const words = Array.from({ length: 14 }, (_, index) => `zorblat${String.fromCharCode(97 + index)}`);
    /**
     * Five sightings per word on five different days.
     *
     * The lexicon offers a candidate on evidence a person can confirm, so
     * the same line copied five times is one sighting, not five (B3.7 /
     * R1: 「冰的」 reached the confirm list on one line that said it
     * twice). This fixture gives each word its own days, so the cap is
     * what the test is about.
     */
    const messages = words.flatMap((word) =>
      Array.from({ length: 5 }, (_, day) => ({
        role: "user" as const,
        content: `${word} again, day ${day + 1}`,
        timestamp: new Date(`2026-02-0${day + 1}T10:00:00Z`),
      })),
    );
    const html = generateCounselorSummaryHTML(
      { ...input, messages, includeThemes: true },
      "zh",
    );
    expect(html).toContain("只列了最常用的 12 个");
  });

  it("includes the diary only when asked, and never the persona's reply", () => {
    const html = generateCounselorSummaryHTML(
      { ...input, includeJournal: true, includeThemes: true },
      "zh",
    );
    expect(html).toContain("日记里的哨兵串");
    expect(html).not.toContain("分身回复的哨兵串");
  });

  it("prints an event on the user's own calendar (C4.6, C2.6)", () => {
    // 03:00 UTC on New Year's Day is still New Year's Eve in New York.
    const event = { happenedAt: new Date("2026-01-01T03:00:00.000Z"), title: "跨年" };
    const newYork = generateCounselorSummaryHTML(
      { ...input, timezone: "America/New_York", events: [event] },
      "zh",
    );
    expect(newYork).toContain("2025-12-31 · 跨年");
    expect(newYork).not.toContain("2026-01-01 · 跨年");

    // And it is New Year's Day in Shanghai: the day is the user's, not
    // the UTC slice of the instant.
    const shanghai = generateCounselorSummaryHTML(
      { ...input, timezone: "Asia/Shanghai", events: [event] },
      "zh",
    );
    expect(shanghai).toContain("2026-01-01 · 跨年");
  });

  it("draws the curve of the user's own check-ins, not a flat line (C4.6)", () => {
    // The real user vocabulary (user.setMood). It was not in the score
    // table, so every one of these fell through to the same default and a
    // real export drew one horizontal line.
    const realMoods = [
      { date: "2026-02-02", mood: "great" },
      { date: "2026-02-05", mood: "low" },
      { date: "2026-02-09", mood: "anxious" },
      { date: "2026-02-14", mood: "okay" },
      { date: "2026-02-20", mood: "down" },
      { date: "2026-02-25", mood: "numb" },
    ];
    const html = generateCounselorSummaryHTML({ ...input, moods: realMoods }, "zh");
    const polyline = /<polyline points="([^"]+)"/.exec(html);
    expect(polyline).not.toBeNull();
    const ys = polyline![1]!
      .split(" ")
      .map((pair) => Number(pair.split(",")[1]));
    // All six moods have a position of their own; the line moves.
    expect(new Set(ys).size).toBeGreaterThanOrEqual(5);
    // great is above down on the page (smaller y), and down is not the
    // default position every unknown mood used to share.
    expect(ys[0]).toBeLessThan(ys[4]!);
    expect(ys[0]).toBeLessThan(ys[5]!);
  });

  /**
   * The curve was a shape without a scale.
   *
   * It covered the check-ins and printed nothing else: a reader could see
   * a line move and had no way to tell which days it covered, or what
   * "higher" meant. The axes stay minimal — three labelled rows in the
   * check-in screen's own words, a tick for each check-in, and the first
   * and last dates underneath — so the curve is read, not guessed at.
   */
  it("marks the mood curve's axes in the page's own words (C4.6)", () => {
    const svgOf = (locale: "zh" | "en") => {
      const html = generateCounselorSummaryHTML(input, locale);
      const match = /<svg[^>]*role="img"[^>]*>([\s\S]*?)<\/svg>/.exec(html);
      expect(match).not.toBeNull();
      return match![0]!;
    };
    const zh = svgOf("zh");
    // Both ends of the line are named on the x axis.
    expect(zh).toContain("2026-02-02");
    expect(zh).toContain("2026-02-03");
    // Three reference rows on the y axis, in the check-in vocabulary.
    expect(zh).toContain("很好");
    expect(zh).toContain("说不上来");
    expect(zh).toContain("很难过");
    // They are ticks and an axis, not only words.
    expect((zh.match(/<line /g) ?? []).length).toBeGreaterThanOrEqual(5);

    const en = svgOf("en");
    expect(en).toContain("2026-02-02");
    expect(en).toContain("2026-02-03");
    expect(en).toContain("Great");
    expect(en).toContain("Not sure");
    expect(en).toContain("Really down");
    expect((en.match(/<line /g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(en).not.toMatch(/https?:\/\//);
  });

  /**
   * The curve's accessible name was the English word "mood".
   *
   * A Chinese page whose only aria-label was English is the same defect
   * the visible copy had in the first round, in the one place a screen
   * reader reads it. `zh-Hant` is not a third translation: it reads the
   * Chinese half through the existing content-locale path, like the rest
   * of this page.
   */
  it("names the mood curve in the page's language (C4.6)", () => {
    const zh = generateCounselorSummaryHTML(input, "zh");
    expect(zh).toContain('aria-label="心情曲线"');
    expect(zh).not.toContain('aria-label="mood"');

    const en = generateCounselorSummaryHTML(input, "en");
    expect(en).toContain('aria-label="mood curve"');
    expect(en).not.toContain('aria-label="心情曲线"');

    const hant = generateCounselorSummaryHTML(input, "zh-Hant");
    expect(hant).toContain('aria-label="心情曲线"');
    expect(hant).not.toContain('aria-label="mood"');
  });

  it("prints the same page twice from the same records (C4.6)", () => {
    expect(generateCounselorSummaryHTML(input, "zh")).toBe(
      generateCounselorSummaryHTML(input, "zh"),
    );
  });

  it("has no external resource and escapes what it does print", () => {
    const html = generateCounselorSummaryHTML(
      {
        ...input,
        events: [{ happenedAt: new Date("2026-02-10T12:00:00Z"), title: "<script>alert(1)</script>" }],
        includeJournal: true,
        journal: [{ entryDate: "2026-02-11", body: "<script>alert(2)</script>" }],
      },
      "en",
    );
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("not a diagnosis");
  });

  it("uses no model", () => {
    const source = readFileSync(path.join(__dirname, "_core", "export-html.ts"), "utf-8");
    expect(source).not.toMatch(/from\s+["'][^"']*(?:server\/)?llm/);
  });
});
