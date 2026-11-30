import { describe, expect, it } from "vitest";
import {
  aggregateStances,
  mergeStances,
  mentionedStances,
  normalizeStances,
  stanceRejectedKey,
  stanceSide,
} from "./stances";

/**
 * Likes and dislikes counted off the fact cards, then confirmed
 * before they speak.
 *
 * One quoted line is noise. Three "讨厌香菜" is a dislike. The
 * prompt only hears about it on the turn that says 香菜.
 */

function card(topic: string, polarity: string, statement: string) {
  return { claim: statement, payload: { topic, polarity } };
}

describe("counting stances off the fact cards", () => {
  it("keeps cilantro as a dislike with three lines and the sea as a like with four, and drops a single mention", () => {
    const cards = [
      ...Array.from({ length: 3 }, () => card("香菜", "dislike", "讨厌香菜")),
      ...Array.from({ length: 4 }, () => card("海", "like", "喜欢海")),
      card("咖啡", "like", "这家咖啡还行"),
    ];
    const stances = aggregateStances(cards);
    expect(stances.map((row) => `${row.topic}:${row.polarity}`).sort()).toEqual([
      "海:like",
      "香菜:dislike",
    ]);
    const cilantro = stances.find((row) => row.topic === "香菜");
    const sea = stances.find((row) => row.topic === "海");
    expect(cilantro?.polarity).toBe("dislike");
    expect(cilantro?.evidence).toHaveLength(3);
    expect(cilantro?.statement).toBe("讨厌香菜");
    expect(cilantro?.verified).toBe(false);
    expect(sea?.polarity).toBe("like");
    expect(sea?.evidence).toHaveLength(4);
    expect(stances.find((row) => row.topic === "咖啡")).toBeUndefined();
  });

  it("takes the evidence from the cited record line, with its day", () => {
    const cards = [
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 41 } },
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 42 } },
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 43 } },
    ];
    const rows = [
      { id: 41, content: "我讨厌香菜", kind: "text", timestamp: new Date("2022-03-01T04:00:00Z") },
      { id: 42, content: "香菜不行", kind: "text", timestamp: new Date("2022-03-02T04:00:00Z") },
      { id: 43, content: "别放香菜", kind: "text", timestamp: new Date("2022-03-03T04:00:00Z") },
    ];
    const [stance] = aggregateStances(cards, rows);
    expect(stance?.statement).toBe("讨厌香菜");
    expect(stance?.evidence).toEqual([
      { snippet: "我讨厌香菜", at: "2022-03-01T04:00:00.000Z" },
      { snippet: "香菜不行", at: "2022-03-02T04:00:00.000Z" },
      { snippet: "别放香菜", at: "2022-03-03T04:00:00.000Z" },
    ]);
  });

  it("drops a stance whose only evidence is the other person's line (B6.2)", () => {
    /**
     * The extractor attributed the user's situation to the persona:
     * "得知我胃不舒服后，阿哲建议吃清淡些" became a stance on food. A
     * stance is evidenced by this person's own words, so a card citing
     * the user's line cannot become one; a card citing their own line
     * still can.
     */
    const cards = [
      { claim: "用户胃不好", payload: { topic: "胃", polarity: "care", quote: 41 } },
      { claim: "用户胃不好", payload: { topic: "胃", polarity: "care", quote: 42 } },
      { claim: "不吃辣", payload: { topic: "辣", polarity: "dislike", quote: 43 } },
      { claim: "不吃辣", payload: { topic: "辣", polarity: "dislike", quote: 44 } },
    ];
    const rows = [
      { id: 41, role: "user", content: "我胃不舒服", kind: "text", timestamp: new Date("2022-03-01T04:00:00Z") },
      { id: 42, role: "user", content: "我胃又疼了", kind: "text", timestamp: new Date("2022-03-02T04:00:00Z") },
      { id: 43, role: "assistant", content: "我不吃辣", kind: "text", timestamp: new Date("2022-03-03T04:00:00Z") },
      { id: 44, role: "assistant", content: "辣的算了", kind: "text", timestamp: new Date("2022-03-04T04:00:00Z") },
    ];
    const stances = aggregateStances(cards, rows);
    expect(stances.map((row) => row.topic)).toEqual(["辣"]);
  });

  it("does not count a quote that is not in the records", () => {
    const cards = [
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 41 } },
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 99 } },
    ];
    const rows = [
      { id: 41, content: "我讨厌香菜", kind: "text", timestamp: new Date("2022-03-01T04:00:00Z") },
    ];
    expect(aggregateStances(cards, rows)).toEqual([]);
  });

  it("keeps only the persona's own line when a topic has both speakers' quotes (B6.2)", () => {
    /**
     * The prompt now asks the extractor to cite the persona's own line
     * for a stance, and this is the aggregation-side contract: if a
     * mixed set reaches it anyway, the user's lines are dropped and the
     * stance is only kept when enough of the persona's own lines remain.
     */
    const cards = [
      { claim: "不吃辣", payload: { topic: "辣", polarity: "dislike", quote: 41 } },
      { claim: "不吃辣", payload: { topic: "辣", polarity: "dislike", quote: 42 } },
      { claim: "不吃辣", payload: { topic: "辣", polarity: "dislike", quote: 43 } },
    ];
    const rows = [
      { id: 41, role: "assistant", content: "我不吃辣", kind: "text", timestamp: new Date("2022-03-03T04:00:00Z") },
      { id: 42, role: "user", content: "我最近也不能吃辣", kind: "text", timestamp: new Date("2022-03-04T04:00:00Z") },
      { id: 43, role: "assistant", content: "辣的算了", kind: "text", timestamp: new Date("2022-03-05T04:00:00Z") },
    ];
    const [stance] = aggregateStances(cards, rows);
    expect(stance?.topic).toBe("辣");
    expect(stance?.evidence.map((row) => row.snippet)).toEqual(["我不吃辣", "辣的算了"]);
    expect(stance?.evidence.some((row) => row.snippet.includes("我最近"))).toBe(false);
  });

  it("attributes a statement to the user when the persona is only caring about them (B6.2)", () => {
    /**
     * The extractor cites the persona's own line — "少喝嘛", "你胃不
     * 好" — so the old "quote must be their own line" gate lets it
     * through, but the stance it wrote is about the user: their stomach,
     * their overtime, their drink. Ten of one persona's fifteen stances
     * had this shape. Those are not the persona's likes and dislikes.
     */
    const names = { personaNames: ["阿哲"], userNames: ["唐悦"] };
    expect(stanceSide("阿哲关心唐悦胃不好，提醒她少吃辣。", "唐悦的胃", { names })).toBe("me");
    expect(stanceSide("阿哲建议唐悦少喝奶茶。", "奶茶", { names })).toBe("me");
    expect(stanceSide("唐悦加班到很晚时，阿哲表示辛苦并一直等她。", "唐悦加班", { names })).toBe("me");
    expect(stanceSide("得知我胃不舒服后，阿哲建议吃清淡些。", "胃", { names })).toBe("me");
    expect(stanceSide("阿哲想吃火锅。", "吃火锅", { names })).toBe("them");
    expect(stanceSide("阿哲吃火锅时不想放香菜。", "火锅里的香菜", { names })).toBe("them");
    expect(stanceSide("阿哲同意吃火锅，并主动提出下班后去接唐悦。", "吃火锅", { names })).toBe("them");
  });

  it("drops the persona's care-about-the-user rows from the table (B6.2)", () => {
    const names = { personaNames: ["阿哲"], userNames: ["唐悦"] };
    const rows = [
      { id: 41, role: "assistant", speaker: "阿哲", content: "你胃不好，少吃辣", kind: "text" as const, timestamp: new Date("2022-03-01T04:00:00Z") },
      { id: 42, role: "assistant", speaker: "阿哲", content: "少吃点辣嘛", kind: "text" as const, timestamp: new Date("2022-03-02T04:00:00Z") },
      { id: 43, role: "assistant", speaker: "阿哲", content: "想吃火锅", kind: "text" as const, timestamp: new Date("2022-03-03T04:00:00Z") },
      { id: 44, role: "assistant", speaker: "阿哲", content: "火锅哦", kind: "text" as const, timestamp: new Date("2022-03-04T04:00:00Z") },
      { id: 45, role: "assistant", speaker: "阿哲", content: "今天吃火锅", kind: "text" as const, timestamp: new Date("2022-03-05T04:00:00Z") },
      { id: 46, role: "assistant", speaker: "阿哲", content: "火锅巴适", kind: "text" as const, timestamp: new Date("2022-03-06T04:00:00Z") },
    ];
    const cards = [
      { claim: "阿哲关心唐悦胃不好，提醒她少吃辣。", payload: { topic: "唐悦的胃", polarity: "care", quote: 41 } },
      { claim: "阿哲关心唐悦胃不好。", payload: { topic: "唐悦的胃", polarity: "care", quote: 42 } },
      { claim: "阿哲想吃火锅。", payload: { topic: "吃火锅", polarity: "like", quote: 43 } },
      { claim: "阿哲想吃火锅。", payload: { topic: "吃火锅", polarity: "like", quote: 45 } },
      { claim: "阿哲想吃火锅。", payload: { topic: "火锅", polarity: "like", quote: 44 } },
      { claim: "阿哲想吃火锅。", payload: { topic: "火锅", polarity: "like", quote: 46 } },
    ];
    const stances = aggregateStances(cards, rows, { names });
    expect(stances.map((row) => `${row.topic}:${row.polarity}:${row.side}`).sort()).toEqual([
      "吃火锅:like:them",
      "火锅:like:them",
    ]);
    expect(stances.every((row) => row.statement.includes("火锅"))).toBe(true);
  });

  it("keeps both likes and dislikes of the same topic", () => {
    const stances = aggregateStances([
      card("香菜", "dislike", "讨厌香菜"),
      card("香菜", "dislike", "香菜不行"),
      card("香菜", "like", "香菜也好吃"),
      card("香菜", "like", "再来点香菜"),
    ]);
    expect(stances).toHaveLength(2);
    expect(stances.map((row) => row.polarity).sort()).toEqual(["dislike", "like"]);
  });
});

describe("keeping a confirmed stance across a re-run", () => {
  it("keeps the confirmed dislike and does not revive a rejected one", () => {
    const merged = mergeStances(
      [
        {
          id: "keep",
          topic: "香菜",
          polarity: "dislike",
          statement: "讨厌香菜",
          evidence: [{ snippet: "讨厌香菜" }, { snippet: "香菜不行" }],
          source: "auto",
          verified: true,
        },
      ],
      [
        {
          id: "auto-cilantro",
          topic: "香菜",
          polarity: "dislike",
          statement: "香菜真难吃",
          evidence: [{ snippet: "讨厌香菜" }, { snippet: "香菜不行" }, { snippet: "别放香菜" }],
          source: "auto",
          verified: false,
        },
        {
          id: "auto-coffee",
          topic: "咖啡",
          polarity: "like",
          statement: "这家咖啡还行",
          evidence: [{ snippet: "这家咖啡还行" }, { snippet: "再来一杯" }],
          source: "auto",
          verified: false,
        },
      ],
      [stanceRejectedKey("咖啡", "like")],
    );
    expect(merged.map((row) => row.topic)).toEqual(["香菜"]);
    expect(merged[0]?.statement).toBe("讨厌香菜");
    expect(merged[0]?.verified).toBe(true);
  });
});

describe("mentioning a confirmed stance this turn", () => {
  it("returns it only when the current words say the topic", () => {
    const cilantro = {
      id: "s1",
      topic: "香菜",
      polarity: "dislike" as const,
      statement: "讨厌香菜",
      evidence: [],
      source: "auto" as const,
      verified: true,
    };
    expect(mentionedStances([cilantro], ["今晚别放香菜"]).map((row) => row.topic)).toEqual(["香菜"]);
    expect(mentionedStances([cilantro], ["吃饭了吗"])).toEqual([]);
    expect(mentionedStances([{ ...cilantro, verified: false }], ["今晚别放香菜"])).toEqual([]);
    const sea = { ...cilantro, id: "s2", topic: "海", polarity: "like" as const, statement: "喜欢海" };
    expect(mentionedStances([sea], ["我喜欢海"]).map((row) => row.topic)).toEqual(["海"]);
    expect(mentionedStances([sea], ["我在上海"])).toEqual([]);
    expect(mentionedStances([sea], ["海鲜"])).toEqual([]);
  });

  it("never mentions a row that was read from the user, not held by them", () => {
    const aboutUser = {
      id: "s2",
      topic: "胃",
      polarity: "care" as const,
      statement: "阿哲关心唐悦的胃",
      evidence: [{ snippet: "少吃辣" }, { snippet: "你胃不好" }],
      source: "auto" as const,
      verified: true,
      side: "me" as const,
    };
    expect(mentionedStances([aboutUser], ["胃又疼了"])).toEqual([]);
  });
});

describe("normalising stored stances", () => {
  it("drops a row without a topic or a polarity", () => {
    const stances = normalizeStances([
      { topic: "香菜", polarity: "dislike", statement: "讨厌香菜", evidence: [], source: "auto", verified: true },
      { topic: "", polarity: "like", statement: "喜欢" },
      { topic: "海", polarity: "unknown", statement: "喜欢海" },
    ]);
    expect(stances).toHaveLength(1);
    expect(stances[0]?.topic).toBe("香菜");
  });
});
