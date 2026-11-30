import { describe, expect, it, vi } from "vitest";
import {
  collectLexiconCandidates,
  dropLexiconFragments,
  groupLexiconEntries,
  isLexiconGrammarForm,
  mergeLexicon,
  renderLexicon,
  type LexiconEntry,
} from "@shared/lexicon";
import { buildXiaomanRecords } from "../test-fixtures/xiaoman";
import { mineLexicon } from "./lexicon";

/**
 * Private words, counted off the record before a model is asked.
 *
 * Everyday language has to stay off the list the model sees, and a
 * term the model invents has to stay off the persona.
 */

function termsSentToModel(invoke: ReturnType<typeof vi.fn>): string[] {
  const messages = invoke.mock.calls[0]?.[0] as Array<{ role: string; content: string }>;
  const body = messages?.find((row) => row.role === "user")?.content ?? "";
  const jsonStart = body.indexOf("[");
  const jsonEnd = body.lastIndexOf("]");
  if (jsonStart < 0 || jsonEnd < jsonStart) return [];
  const parsed = JSON.parse(body.slice(jsonStart, jsonEnd + 1)) as Array<{ term?: string }>;
  return parsed.map((row) => row.term).filter((term): term is string => typeof term === "string");
}

function guguRows() {
  const first = new Date("2022-03-12T04:00:00.000Z");
  const gugu = Array.from({ length: 15 }, (_, i) => ({
    role: "assistant" as const,
    content: "又咕咕了",
    kind: "text",
    timestamp: new Date(first.getTime() + i * 60_000),
  }));
  const today = Array.from({ length: 20 }, (_, i) => ({
    role: "user" as const,
    content: "今天天气不错",
    kind: "text",
    timestamp: new Date(first.getTime() + i * 90_000),
  }));
  return [...gugu, ...today];
}

describe("counting the private lexicon", () => {
  it("keeps 咕咕 from the fixture, at about 15, with the first line as evidence", async () => {
    const rows = buildXiaomanRecords().map((row) => ({
      role: row.role,
      content: row.content,
      timestamp: row.timestamp,
      kind: row.kind,
    }));
    const firstLine = rows.find((row) => row.content.includes("咕咕"));
    const invoke = vi.fn(async () => JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]));
    const mined = await mineLexicon({
      personaId: 1,
      userId: 1,
      locale: "zh",
      records: rows,
      invoke,
    });
    const gugu = mined.find((row) => row.term === "咕咕");
    expect(gugu).toBeTruthy();
    expect(gugu?.count).toBeGreaterThanOrEqual(14);
    expect(gugu?.count).toBeLessThanOrEqual(16);
    expect(gugu?.evidence[0]?.snippet).toBe(firstLine?.content);
    expect(gugu?.who).toBe("them");
    expect(gugu?.verified).toBe(false);
    const sent = termsSentToModel(invoke);
    expect(sent).toContain("咕咕");
    expect(sent).not.toContain("今天");
  });

  it("sends two example lines per word, not three (B3.7)", async () => {
    // The manual asks for two examples per word in the material; the
    // stored entry keeps three, but the list going to the model does not.
    let sent: Array<{ term?: string; examples?: string[] }> = [];
    const invoke = vi.fn(async (messages: any[]) => {
      const body = (messages as Array<{ role: string; content: string }>)
        .find((row) => row.role === "user")?.content ?? "";
      sent = JSON.parse(body.slice(body.indexOf("["), body.lastIndexOf("]") + 1)) as typeof sent;
      return JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]);
    });
    const mined = await mineLexicon({ personaId: 1, userId: 1, records: guguRows(), invoke });
    expect(mined.length).toBeGreaterThan(0);
    expect(sent.length).toBeGreaterThan(0);
    for (const row of sent) {
      expect(row.examples?.length ?? 0, row.term).toBeLessThanOrEqual(2);
    }
  });

  it("does not send everyday words to the model", async () => {
    const invoke = vi.fn(async () => JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]));
    await mineLexicon({
      personaId: 1,
      userId: 1,
      records: guguRows(),
      invoke,
    });
    const sent = termsSentToModel(invoke);
    expect(sent).toContain("咕咕");
    expect(sent).not.toContain("今天");
    expect(sent).not.toContain("天气");
    expect(collectLexiconCandidates(guguRows()).map((row) => row.term)).not.toContain("今天");
  });

  it("drops a term the model invented", async () => {
    const invoke = vi.fn(async () =>
      JSON.stringify([
        { term: "咕咕", gloss: "放鸽子" },
        { term: "专属黑话", gloss: "模型自己加的" },
      ]),
    );
    const mined = await mineLexicon({
      personaId: 1,
      userId: 1,
      records: guguRows(),
      invoke,
    });
    expect(mined.map((row) => row.term)).toEqual(["咕咕"]);
  });

  it("keeps the two-character slang and drops the wrapper around it", () => {
    const terms = collectLexiconCandidates(guguRows()).map((row) => row.term);
    expect(terms).toContain("咕咕");
    expect(terms).not.toContain("又咕咕了");
    expect(terms).not.toContain("又咕咕");
  });

  it("does not keep a two-character fragment of a longer term it just dropped", () => {
    // 咕咕了 is dropped as a wrapper around 咕咕; 咕了 only existed
    // inside it, so it must not survive as a word of its own (B3.7).
    const kept = dropLexiconFragments(new Map([
      ["咕咕", 10],
      ["咕了", 6],
      ["咕咕了", 8],
    ]));
    expect(kept).toEqual(["咕咕"]);
  });

  it("counts a word twice when one line says it twice", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({
      role: "assistant" as const,
      content: "今天又咕咕了，明天还咕咕",
      kind: "text",
      timestamp: new Date(Date.UTC(2022, 3, 2, i)),
    }));
    const gugu = collectLexiconCandidates(rows).find((row) => row.term === "咕咕");
    expect(gugu?.count).toBe(30);
  });

  it("drops a truncated fragment that only ever sits inside a longer word (点睡)", async () => {
    /**
     * 顾言's round-10 confirm list held 「点睡」 with two examples:
     * 「昨晚几点睡的」「你也早点睡」. It is not a word — it is what the
     * counter saw between 几/早 and 睡. The candidate is covered by the
     * longer n-grams that actually occur, so it is a fragment (B3.7).
     */
    const lines = [
      "昨晚几点睡的",
      "你几点睡？",
      "早点睡吧",
      "乖宝，早点睡",
      "都说了早点睡",
      "今晚早点睡啊宝",
      "昨晚几点睡的啊",
      "几点睡的啊？",
      "昨晚赶稿几点睡",
      "你也早点睡",
      "早点睡嘛",
      "我几点睡都行",
      "早点睡别熬夜",
      "昨晚几点睡的？",
      "你今晚几点睡",
      "早点睡呀",
    ];
    const rows = lines.map((content, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content,
      kind: "text",
      timestamp: new Date(Date.UTC(2026, 7, 1 + index)),
    }));
    expect(collectLexiconCandidates(rows).map((row) => row.term)).not.toContain("点睡");
    const invoke = vi.fn(async () => JSON.stringify([{ term: "点睡", gloss: "睡觉" }]));
    const mined = await mineLexicon({ personaId: 1, userId: 1, records: rows, invoke });
    expect(mined.map((row) => row.term)).not.toContain("点睡");
    expect(termsSentToModel(invoke)).not.toContain("点睡");
  });

  it("drops a name or pet and the fragments built around it (B3.7)", async () => {
    /**
     * The round-10 list held 张姐 / 张姐又 / 老刘 / 吨吨 / 布丁 / 阿凯 /
     * 煤球 / 王总又改. A name is the people table's job; a piece that
     * starts with a name and keeps a verb or a particle (张姐又, 煤球把,
     * 王总又改) is a fragment of the sentence around it, not a word.
     */
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => ({
        role: "user" as const,
        content: ["烦得很 张姐又加活啊", "忙啊 张姐又塞账", "还没 张姐叫对账"][i % 3]!,
        kind: "text",
        timestamp: new Date(Date.UTC(2026, 3, 1 + i)),
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        role: "user" as const,
        content: ["煤球把我的发圈叼走了 你看见没", "煤球把杯子打翻了", "煤球把逗猫棒拖走了"][i % 3]!,
        kind: "text",
        timestamp: new Date(Date.UTC(2026, 3, 10 + i)),
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        role: "user" as const,
        content: ["三件事：1)王总又改logo了 2)煤球把我杯子打翻了", "王总又改了物料", "王总又改主视觉"][i % 3]!,
        kind: "text",
        timestamp: new Date(Date.UTC(2026, 3, 20 + i)),
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        role: "assistant" as const,
        content: ["吨吨昨晚折腾到好晚", "吨吨把我拖鞋叼走了", "我刚给吨吨称了体重"][i % 3]!,
        kind: "text",
        timestamp: new Date(Date.UTC(2026, 4, 1 + i)),
      })),
    ];
    const invoke = vi.fn(async () =>
      JSON.stringify([
        { term: "张姐", gloss: "上司" },
        { term: "张姐又", gloss: "吐槽上司加活" },
        { term: "煤球把", gloss: "猫把东西弄坏" },
        { term: "王总又改", gloss: "反复改稿" },
        { term: "吨吨", gloss: "猫" },
      ]),
    );
    const mined = await mineLexicon({
      personaId: 1,
      userId: 1,
      records: rows,
      excludeForms: ["张姐", "煤球", "王总", "吨吨"],
      invoke,
    });
    expect(mined).toEqual([]);
    const sent = termsSentToModel(invoke);
    for (const term of ["张姐", "张姐又", "煤球把", "王总又改", "吨吨"]) {
      expect(sent, term).not.toContain(term);
    }
  });

  it("drops a plain workplace word that is not only theirs (工单 / 加活)", async () => {
    /**
     * The human judged 工单 and 加活 ordinary office words, not phrases
     * only these two use. They live in the built-in everyday list with
     * the rest of the office vocabulary (B3.7).
     */
    const rows = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: i % 3 === 0 ? "老刘今天抢我工单 烦死了" : i % 3 === 1 ? "嗯 老刘又抢工单" : "烦得很 张姐又加活啊",
      kind: "text",
      timestamp: new Date(Date.UTC(2026, 5, 1 + i)),
    }));
    expect(collectLexiconCandidates(rows).map((row) => row.term)).not.toContain("工单");
    expect(collectLexiconCandidates(rows).map((row) => row.term)).not.toContain("加活");
    const invoke = vi.fn(async () =>
      JSON.stringify([
        { term: "工单", gloss: "工作单" },
        { term: "加活", gloss: "加工作" },
      ]),
    );
    const mined = await mineLexicon({ personaId: 1, userId: 1, records: rows, invoke });
    expect(mined).toEqual([]);
  });

  it("keeps the phrases the human read as theirs (宝宝 / 要得 / 要得嘛 / 莫得事 / 莫得事咯 / 三件事)", async () => {
    const lines = [
      ...Array.from({ length: 8 }, (_, i) => (i % 2 ? "宝宝 我喜欢你" : "明天见 宝宝")),
      ...Array.from({ length: 10 }, () => "要得 我到了"),
      ...Array.from({ length: 6 }, () => "要得嘛 打游戏不"),
      ...Array.from({ length: 10 }, () => "莫得事 我陪你"),
      ...Array.from({ length: 6 }, () => "莫得事咯 我就在这等你"),
      ...Array.from({ length: 6 }, () => "三件事：1)客户又改物料 2)我在现场等反馈 3)今晚晚一点"),
    ];
    const rows = lines.map((content, index) => ({
      role: "assistant" as const,
      content,
      kind: "text",
      timestamp: new Date(Date.UTC(2026, 6, 1 + index)),
    }));
    const terms = collectLexiconCandidates(rows).map((row) => row.term);
    for (const term of ["宝宝", "要得", "要得嘛", "莫得事", "莫得事咯", "三件事"]) {
      expect(terms, term).toContain(term);
    }
    const invoke = vi.fn(async () =>
      JSON.stringify(
        ["宝宝", "要得", "要得嘛", "莫得事", "莫得事咯", "三件事"].map((term) => ({
          term,
          gloss: "我们的说法",
        })),
      ),
    );
    const mined = await mineLexicon({ personaId: 1, userId: 1, records: rows, invoke });
    expect(mined.map((row) => row.term).sort()).toEqual(
      ["宝宝", "要得", "要得嘛", "莫得事", "莫得事咯", "三件事"].sort(),
    );
  });

  it("drops a word whose only evidence is one line reprinted (B3.7)", async () => {
    /**
     * A word needs two distinct sightings before the confirm list offers
     * it: either two different lines, or the same line on two different
     * occasions. 「冰的」's two example lines were the same line at the
     * same instant, and an import that copies a row must not turn one
     * line into evidence (R1).
     */
    const sameInstant = new Date("2026-03-01T04:00:00.000Z");
    const reprinted = Array.from({ length: 8 }, () => ({
      role: "assistant" as const,
      content: "又咕咕了",
      kind: "text",
      timestamp: sameInstant,
    }));
    expect(
      collectLexiconCandidates(reprinted, { requireDistinctEvidence: true }).map((row) => row.term),
    ).not.toContain("咕咕");
    const invokeReprinted = vi.fn(async () => JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]));
    const minedReprinted = await mineLexicon({
      personaId: 1,
      userId: 1,
      records: reprinted,
      invoke: invokeReprinted,
    });
    expect(minedReprinted).toEqual([]);
    expect(invokeReprinted).not.toHaveBeenCalled();
    // The frequency lists keep counting repeated lines (the year report
    // and the counsellor themes are not confirm lists).
    expect(collectLexiconCandidates(reprinted).map((row) => row.term)).toContain("咕咕");
    // The same line sent on different days is repeated use, not a
    // duplicate: it is still two sightings.
    const repeated = Array.from({ length: 8 }, (_, i) => ({
      role: "assistant" as const,
      content: "又咕咕了",
      kind: "text",
      timestamp: new Date(Date.UTC(2026, 2, 1 + i)),
    }));
    const invokeRepeated = vi.fn(async () => JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]));
    const minedRepeated = await mineLexicon({
      personaId: 1,
      userId: 1,
      records: repeated,
      invoke: invokeRepeated,
    });
    expect(minedRepeated.map((row) => row.term)).toContain("咕咕");
    expect(termsSentToModel(invokeRepeated)).toContain("咕咕");
  });

  it("never shows the same example line twice for a word (B3.7)", () => {
    /**
     * 冰的's stored evidence was two copies of 「冰的 冬天冰的」 at one
     * instant, then 「大冬天喝冰的？」: the line says the word twice and
     * the counter took each occurrence for an example. Two example lines
     * means two lines a person can read as two.
     */
    const lines = [
      "今天又咕咕了，明天还咕咕",
      "又咕咕了 说好的事",
      "你怎么又咕咕了",
      "再咕咕不理你了",
      "周五又要咕咕？",
      "又咕咕了 服了",
    ];
    const rows = lines.map((content, index) => ({
      role: "assistant" as const,
      content,
      kind: "text",
      timestamp: new Date(Date.UTC(2026, 3, 1, index)),
    }));
    const gugu = collectLexiconCandidates(rows).find((row) => row.term === "咕咕");
    expect(gugu).toBeTruthy();
    const snippets = gugu!.examples.map((row) => row.snippet);
    expect(new Set(snippets).size).toBe(snippets.length);
    // The first line says it twice; the count still counts both.
    expect(gugu!.count).toBe(7);
  });

  it("drops 「冰的」 as an ordinary drink word, not a private phrase (B3.7, R1)", async () => {
    /**
     * The second human review (R1) rejected the round-11 reading of 冰的
     * as genuine: its two printed examples were the same duplicated line
     * at one instant, and the word itself is a drink word ("iced"), not a
     * phrase only these two use. It belongs with the ordinary language;
     * the six phrases the human read as theirs are checked above.
     */
    const lines = [
      "冰的 冬天冰的",
      "大冬天喝冰的？",
      "冬天喝冰的 勇的",
      "冰的？",
      "好耶！冰的吗",
      "别喝冰的，胃会不舒服",
      "要！冬天就得喝冰的",
      "冰的，有几分甜就好",
    ];
    const rows = lines.map((content, index) => ({
      role: index % 2 === 0 ? ("assistant" as const) : ("user" as const),
      content,
      kind: "text",
      timestamp: new Date(Date.UTC(2025, 11, 20 + index)),
    }));
    expect(collectLexiconCandidates(rows).map((row) => row.term)).not.toContain("冰的");
    const invoke = vi.fn(async () => JSON.stringify([{ term: "冰的", gloss: "饮品梗" }]));
    const mined = await mineLexicon({ personaId: 1, userId: 1, records: rows, invoke });
    expect(mined.map((row) => row.term)).not.toContain("冰的");
    expect(termsSentToModel(invoke)).not.toContain("冰的");
  });

  it("does not offer a one-character stem plus 的 (你的 / 我的 / 牛的), B3.7 REVIEW3", async () => {
    /**
     * The third review found 你的 / 我的 / 牛的 still in 顾言's candidate
     * list. 的 turns a one-character stem into a modifier — a possessive
     * pronoun (你的 / 我的), or the colloquial 牛的 "awesome" — so the
     * pair is grammar either of these two could say, not a phrase only
     * they use. The counting stage sees it; the confirm-list sieve must
     * not offer it to the model or to the person.
     */
    const lines = [
      "这是你的 别拿错了",
      "你的 放桌上了",
      "对 是你的",
      "那个是我的 别动",
      "我的 在包里",
      "对 是我的",
      "牛的 这波稳",
      "真牛的 笑死",
      "牛的 太牛了",
    ];
    const rows = [
      ...lines.flatMap((content, index) =>
        [0, 1].map((repeat) => ({
          role: (index + repeat) % 2 === 0 ? ("user" as const) : ("assistant" as const),
          content,
          kind: "text",
          timestamp: new Date(Date.UTC(2026, 7, 1 + index * 2 + repeat)),
        })),
      ),
      // A genuine private word is still offered, so the test also shows the
      // material is sent for the rest (the rule is not "drop everything").
      ...Array.from({ length: 6 }, (_, i) => ({
        role: "assistant" as const,
        content: "又咕咕了",
        kind: "text",
        timestamp: new Date(Date.UTC(2026, 7, 1 + i)),
      })),
    ];
    const counted = collectLexiconCandidates(rows).map((row) => row.term);
    for (const term of ["你的", "我的", "牛的"]) expect(counted, term).toContain(term);
    const invoke = vi.fn(async () =>
      JSON.stringify(["你的", "我的", "牛的"].map((term) => ({ term, gloss: "" }))),
    );
    const mined = await mineLexicon({ personaId: 1, userId: 1, records: rows, invoke });
    expect(mined).toEqual([]);
    const sent = termsSentToModel(invoke);
    for (const term of ["你的", "我的", "牛的"]) expect(sent, term).not.toContain(term);
    expect(sent).toContain("咕咕");
  });

  it("treats only a one-character stem as the 的 grammar form (B3.7 REVIEW3)", () => {
    expect(isLexiconGrammarForm("你的")).toBe(true);
    expect(isLexiconGrammarForm("我的")).toBe(true);
    expect(isLexiconGrammarForm("牛的")).toBe(true);
    // 冰的 is a one-character stem too; it is already ordinary through the
    // everyday list and stays out either way.
    expect(isLexiconGrammarForm("冰的")).toBe(true);
    // A two-character stem + 的 can be a lexical phrase, so the human
    // confirm step keeps it rather than this rule.
    expect(isLexiconGrammarForm("要得的")).toBe(false);
    expect(isLexiconGrammarForm("宝宝")).toBe(false);
    expect(isLexiconGrammarForm("要得")).toBe(false);
  });

  it("folds a longer form and the shorter one it contains into one confirm row", () => {
    /**
     * The 8% rule keeps 要得 and 要得嘛 as two entries on purpose — they
     * are two forms. The confirm list still has to read as one line, or
     * the same in-joke asks to be confirmed twice (B3.7).
     */
    const entry = (term: string, count: number, verified = false): LexiconEntry => ({
      id: `id-${term}`,
      term,
      gloss: "我们的说法",
      who: "them",
      count,
      evidence: [],
      source: "auto",
      verified,
    });
    const groups = groupLexiconEntries([
      entry("要得", 184),
      entry("莫得事咯", 39),
      entry("宝宝", 257),
      entry("要得嘛", 124),
      entry("莫得事", 93),
    ]);
    expect(groups.map((group) => group.rows.map((row) => row.term))).toEqual([
      ["宝宝"],
      ["要得", "要得嘛"],
      ["莫得事", "莫得事咯"],
    ]);
  });

  it("keeps a confirmed word across a re-run and leaves a rejected one gone", () => {
    const confirmed = {
      id: "keep",
      term: "咕咕",
      gloss: "放鸽子",
      who: "them" as const,
      count: 15,
      evidence: [{ snippet: "又咕咕了" }],
      source: "auto" as const,
      verified: true,
    };
    const merged = mergeLexicon(
      [confirmed],
      [
        { ...confirmed, id: "auto-new", gloss: "新的解释", verified: false },
        {
          id: "auto-no",
          term: "专属黑话",
          gloss: "不该回来",
          who: "both" as const,
          count: 8,
          evidence: [{ snippet: "专属黑话" }],
          source: "auto" as const,
          verified: false,
        },
      ],
      ["lexicon:专属黑话"],
    );
    expect(merged.map((row) => row.term)).toEqual(["咕咕"]);
    expect(merged[0]?.gloss).toBe("放鸽子");
  });

  it("drops a stale unverified row on a re-mine but keeps one the sieve still offers", () => {
    /**
     * The third review's follow-up: a stored, unverified candidate the
     * current sieve no longer offers must leave the confirm list on the
     * editor's re-mine, not wait for a full re-distillation or a manual
     * reject. A candidate the sieve still offers stays — a model run that
     * tags nothing must not wipe it.
     */
    const row = (term: string, verified: boolean, count: number): LexiconEntry => ({
      id: `id-${term}`,
      term,
      gloss: "我们的说法",
      who: "them",
      count,
      evidence: [],
      source: "auto",
      verified,
    });
    const confirmed = row("宝宝", true, 257);
    const stale = row("冰的", false, 16);
    const stillOffered = row("咕咕", false, 15);
    const merged = mergeLexicon([confirmed, stale, stillOffered], [], [], {
      currentTerms: ["咕咕"],
    });
    expect(merged.map((item) => item.term)).toEqual(["宝宝", "咕咕"]);
    expect(merged[1]).toMatchObject({ count: 15, verified: false });
    // This run's own tags replace the old row's count and evidence.
    const refreshed = mergeLexicon(
      [stillOffered],
      [{ ...stillOffered, id: "auto-new", count: 20, gloss: "重新数出来的" }],
      [],
      { currentTerms: ["咕咕"] },
    );
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]).toMatchObject({ term: "咕咕", count: 20, gloss: "重新数出来的" });
    // The distillation path leaves currentTerms out and keeps its old
    // contract: a re-run keeps only the confirmed rows plus this run's tags.
    expect(mergeLexicon([confirmed, stale, stillOffered], []).map((item) => item.term)).toEqual([
      "宝宝",
    ]);
  });

  it("drops a stored unverified 冰的 on a re-mine and keeps the confirmed 宝宝", async () => {
    /**
     * The exact follow-up the third review left: 顾言's stored list still
     * holds a bare 冰的 (verified: false), and the editor's mine button
     * kept it. Re-mining over the stored list with the current records
     * drops it (the sieve no longer offers it) and keeps a word the user
     * already confirmed, even though this run's records never say it.
     */
    const stored: LexiconEntry[] = [
      {
        id: "auto-baobao",
        term: "宝宝",
        gloss: "互相的昵称",
        who: "them",
        count: 257,
        evidence: [{ snippet: "宝宝 我喜欢你" }],
        source: "auto",
        verified: true,
      },
      {
        id: "auto-bingde",
        term: "冰的",
        gloss: "冬天反复互呛的饮品梗",
        who: "both",
        count: 16,
        firstAt: "2025-12-20T06:42:03.000Z",
        evidence: [{ at: "2025-12-20T06:42:03.000Z", snippet: "冰的 冬天冰的" }],
        source: "auto",
        verified: false,
      },
    ];
    const invoke = vi.fn(async () => JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]));
    const mined = await mineLexicon({
      personaId: 1,
      userId: 1,
      records: guguRows(),
      previous: stored,
      invoke,
    });
    const terms = mined.map((item) => item.term);
    expect(terms).toContain("宝宝");
    expect(terms).toContain("咕咕");
    expect(terms).not.toContain("冰的");
    expect(mined.find((item) => item.term === "宝宝")).toMatchObject({
      gloss: "互相的昵称",
      verified: true,
    });
    // A word the sieve still offers keeps its unverified row even when the
    // model tags nothing this run.
    const quiet = vi.fn(async () => JSON.stringify([]));
    const kept = await mineLexicon({
      personaId: 1,
      userId: 1,
      records: guguRows(),
      previous: [
        {
          ...stored[0]!,
          id: "auto-gugu",
          term: "咕咕",
          verified: false,
        },
      ],
      invoke: quiet,
    });
    expect(kept.map((item) => item.term)).toContain("咕咕");
    expect(kept.find((item) => item.term === "咕咕")?.verified).toBe(false);
  });
});

describe("rendering the private words", () => {
  function entry(overrides: Partial<LexiconEntry>): LexiconEntry {
    return {
      id: "lexicon-1",
      term: "咕咕",
      gloss: "放鸽子",
      who: "them",
      count: 15,
      evidence: [],
      source: "auto",
      verified: true,
      ...overrides,
    };
  }

  it("tells the persona that a them-word is its own phrase", () => {
    // "A phrase between you" left the model unable to tell whose habit it
    // was reading, so a word the person uses to address the user could come
    // back as a word about the user (B3.7).
    expect(renderLexicon([entry({ who: "them" })])).toBe("你平时会这样说：咕咕——放鸽子");
  });

  it("marks a shared word as shared", () => {
    expect(renderLexicon([entry({ who: "both" })])).toBe("你们互相这样说：咕咕——放鸽子");
  });

  it("renders nothing for an unconfirmed word or a user-side word", () => {
    expect(renderLexicon([entry({ verified: false })])).toBe("");
    expect(renderLexicon([entry({ who: "me" })])).toBe("");
  });
});
