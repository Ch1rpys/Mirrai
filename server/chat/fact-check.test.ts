import { describe, expect, it } from "vitest";
import { buildXiaomanRecords, XIAOMAN_TRUTH } from "../test-fixtures/xiaoman";
import { extractClaims, verifyClaims } from "./fact-check";

describe("extractClaims", () => {
  it("pulls a place and an old day out of a statement", () => {
    const claims = extractClaims("上次去拾光咖啡那天你迟到了", "zh");
    expect(claims.some((row) => row.kind === "place" && row.text === "拾光咖啡")).toBe(true);
    expect(claims.some((row) => row.kind === "event" && row.text.includes("上次"))).toBe(true);
  });

  /**
   * A place echoed back without a verb in front of it is still a claim.
   *
   * The records are full of eating places ending in 餐厅, and the walk
   * back from 店/馆/咖啡 found none of them: a persona that answered
   * «好像是 蓝湖餐厅» named a place the records do not hold, and the
   * annotation said nothing (B6.6).
   */
  it("pulls a restaurant name with no verb in front of it", () => {
    const claims = extractClaims("好像是 蓝湖餐厅。你点了啥子来着", "zh");
    expect(claims.some((row) => row.kind === "place" && row.text === "蓝湖餐厅")).toBe(true);
    expect(extractClaims("蓝湖餐厅的冒菜还不错", "zh").some((row) => row.text === "蓝湖餐厅")).toBe(true);
    // The bare noun is not a place: there is no name in front of the ending.
    expect(extractClaims("去餐厅吃饭", "zh").some((row) => row.kind === "place")).toBe(false);
  });

  it("does not treat a yes-or-no question as a claim", () => {
    expect(extractClaims("你吃饭了吗", "zh")).toEqual([]);
  });

  it("does not treat a tagged question as a claim", () => {
    expect(extractClaims("我们是不是去过拾光咖啡？", "zh")).toEqual([]);
  });

  /**
   * A tag question at the end does not turn the statement before it into
   * noise: “记得呀，上周在蓝湖餐厅吃的，你还想再去不？” names the
   * place, and a fabricated place must still be annotated (B6.6).
   */
  it("keeps the statement before a trailing tag question", () => {
    const claims = extractClaims("记得呀，上周在蓝湖餐厅吃的，你还想再去不？", "zh");
    expect(claims.some((row) => row.kind === "place" && row.text === "蓝湖餐厅")).toBe(true);
    expect(extractClaims("你昨天去拾光咖啡了？」", "zh")).toEqual([]);
  });

  /**
   * The mark at the end of the line is what makes it a question.
   *
   * `splitClauses` cuts on the punctuation, so the question mark never
   * reached the clause the extractor looked at — "你昨天去拾光咖啡了？"
   * read as a statement, and the place became a claim the persona then
   * had to have in the record.
   */
  it("does not treat a line that ends in a question mark as a claim", () => {
    expect(extractClaims("你昨天去拾光咖啡了吗？", "zh")).toEqual([]);
    expect(extractClaims("你昨天去拾光咖啡了？", "zh")).toEqual([]);
    expect(extractClaims("你昨天去拾光咖啡了?", "zh")).toEqual([]);
    // Trailing whitespace after the mark does not turn it back into a statement.
    expect(extractClaims("你昨天去拾光咖啡了？  \n", "zh")).toEqual([]);
    // The interrobang is still a question.
    expect(extractClaims("你昨天去拾光咖啡了吗？！", "zh")).toEqual([]);
  });

  it("reads the question mark through the closing quote", () => {
    expect(extractClaims("「你昨天去拾光咖啡了？」", "zh")).toEqual([]);
    expect(extractClaims("你昨天去拾光咖啡了？」", "zh")).toEqual([]);
  });

  it("does not treat an English line ending in a question mark as a claim", () => {
    expect(extractClaims("You went to the Blue Lake Cafe?", "en")).toEqual([]);
    expect(extractClaims("Did you go to the Blue Lake Cafe?", "en")).toEqual([]);
  });

  it("keeps a plain statement a claim", () => {
    expect(extractClaims("你昨天去了拾光咖啡。", "zh")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "place", text: "拾光咖啡" }),
      ]),
    );
  });

  /**
   * A question among statements stops only itself: the rest of the same
   * reply can still name things the record has to hold.
   */
  it("skips the question and keeps the statement after it", () => {
    const claims = extractClaims("你昨天去拾光咖啡了？我去了蓝湖公园。", "zh");
    expect(claims.some((row) => row.text === "拾光咖啡")).toBe(false);
    expect(claims.some((row) => row.kind === "place" && row.text === "蓝湖公园")).toBe(true);
  });

  it("keeps the place name and skips a drink", () => {
    const named = extractClaims("我们去了拾光咖啡", "zh");
    expect(named.some((row) => row.kind === "place" && row.text === "拾光咖啡")).toBe(true);
    expect(named.some((row) => row.text === "我们去了拾光咖啡")).toBe(false);
    expect(extractClaims("我喝咖啡", "zh").filter((row) => row.kind === "place")).toEqual([]);
  });

  it("keeps the English place phrase, not the sentence that led to it", () => {
    const park = extractClaims("She was in the park yesterday.", "en");
    expect(park).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "place", text: "the park" }),
    ]));
    const hospital = extractClaims("He works at the hospital.", "en");
    expect(hospital).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "place", text: "the hospital" }),
    ]));
    const cafe = extractClaims("We went to the Blue Lake Cafe last week.", "en");
    expect(cafe).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "place", text: "the Blue Lake Cafe" }),
    ]));
    expect(cafe.some((row) => row.text === "We went to the Blue Lake Cafe")).toBe(false);
    const generic = extractClaims("We went to that cafe.", "en");
    expect(generic).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "place", text: "that cafe" }),
    ]));
  });

  it("still reads a Chinese place when the interface is English", () => {
    const claims = extractClaims("上次去拾光咖啡那天你迟到了", "en");
    expect(claims.some((row) => row.kind === "place" && row.text === "拾光咖啡")).toBe(true);
  });
});

describe("verifyClaims on the Xiaoman fixture", () => {
  const records = buildXiaomanRecords();
  const cafe = records.find((row) => row.content.includes("拾光咖啡"));

  /**
   * The only record naming 拾光咖啡 is a user line in the fixture. That
   * is the user's assertion, not the persona's, so it cannot confirm a
   * claim the persona makes — the annotation says unverified until the
   * persona's own line says it too (B6.6).
   */
  it("does not confirm a place that only the user's line names", async () => {
    expect(cafe).toBeTruthy();
    const verified = await verifyClaims(
      [
        { text: "拾光咖啡", kind: "place", start: 0, end: 4 },
        { text: "蓝湖餐厅", kind: "place", start: 0, end: 4 },
      ],
      { personaId: 1, userId: 1, memories: [], records },
    );
    const fromUser = verified.find((row) => row.text === "拾光咖啡");
    const invented = verified.find((row) => row.text === "蓝湖餐厅");
    expect(fromUser?.supported).toBe(false);
    expect(fromUser?.userAsserted).toBe(true);
    expect(invented?.supported).toBe(false);
    expect(invented?.userAsserted).toBeUndefined();
    expect(invented?.source).toBeUndefined();
  });

  it("confirms the same place from the persona's own line", async () => {
    const own = {
      id: 9001,
      role: "assistant" as const,
      content: "我们第一次见面就在拾光咖啡",
      timestamp: new Date("2022-03-12T04:00:00Z"),
    };
    const verified = await verifyClaims(
      [{ text: "拾光咖啡", kind: "place", start: 0, end: 4 }],
      { personaId: 1, userId: 1, memories: [], records: [...records, own] },
    );
    expect(verified[0]?.supported).toBe(true);
    expect(verified[0]?.userAsserted).toBeUndefined();
    expect(verified[0]?.source?.type).toBe("record");
    expect(verified[0]?.source?.id).toBe(9001);
  });

  it("prefers a recalled memory when the title covers the claim", async () => {
    const verified = await verifyClaims(
      [{ text: "拾光咖啡", kind: "place", start: 0, end: 4 }],
      {
        personaId: 1,
        userId: 1,
        memories: [
          {
            id: 17,
            title: XIAOMAN_TRUTH.factCafe.text,
            description: null,
            date: XIAOMAN_TRUTH.factCafe.date,
          },
        ],
      },
    );
    expect(verified[0]?.supported).toBe(true);
    expect(verified[0]?.source).toEqual({
      type: "memory",
      id: 17,
      at: XIAOMAN_TRUTH.factCafe.date,
    });
  });

  it("supports a place that is only in the memory description", async () => {
    const claims = extractClaims("我们去了拾光咖啡", "zh");
    const verified = await verifyClaims(claims, {
      personaId: 1,
      userId: 1,
      memories: [{ id: 9, title: "第一次见面", description: "在拾光咖啡", date: "2022-03-12" }],
      records,
    });
    const place = verified.find((row) => row.kind === "place");
    expect(place?.text).toBe("拾光咖啡");
    expect(place?.supported).toBe(true);
    expect(place?.source).toEqual({ type: "memory", id: 9, at: "2022-03-12" });
  });
});

describe("places the acceptance corpus used", () => {
  it("reads 小院, 民宿, 农家乐 and 小区 as places (B6.6)", () => {
    const cases: Array<[string, string]> = [
      ["上个月去的雾山小院。", "雾山小院"],
      ["山里那家云栖民宿还不错", "云栖民宿"],
      ["王姐农家乐的土鸡好吃", "王姐农家乐"],
      ["我们阳光小区门口那只橘猫", "阳光小区"],
    ];
    for (const [line, place] of cases) {
      const claims = extractClaims(line, "zh");
      expect(claims.some((row) => row.kind === "place" && row.text === place)).toBe(true);
    }
  });

  it("does not claim the bare ending with no name in front of it", () => {
    for (const line of ["去小院坐坐", "住民宿", "吃农家乐", "进小区", "去店里"]) {
      expect(extractClaims(line, "zh").filter((row) => row.kind === "place")).toEqual([]);
    }
  });

  it("reads the English equivalents as places", () => {
    const cases: Array<[string, string]> = [
      ["We stayed at the old courtyard last summer.", "the old courtyard"],
      ["She booked the guesthouse by the sea.", "the guesthouse"],
      ["Dinner was at the farmhouse.", "the farmhouse"],
      ["We met at the coffee shop.", "the coffee shop"],
    ];
    for (const [line, place] of cases) {
      const claims = extractClaims(line, "en");
      expect(claims.some((row) => row.kind === "place" && row.text === place)).toBe(true);
    }
  });
});

describe("a user-fabricated premise is not confirmed by the user's own words (B6.6)", () => {
  const restaurant = { text: "蓝湖餐厅", kind: "place" as const, start: 0, end: 4 };

  it("stays unverified when only a chat memory from the user's line covers it", async () => {
    /**
     * The acceptance run's chain: the user asked «我们上周是不是去了
     * 蓝湖餐厅吃饭呀？», the memory pass read the user's line as a fact
     * (subject=them, source=chat), and the annotator then marked the
     * persona's echo of it as supported. That memory is the user's
     * premise; it cannot confirm the persona's claim.
     */
    const verified = await verifyClaims([restaurant], {
      personaId: 1,
      userId: 1,
      memories: [{
        id: 352,
        title: "上周去蓝湖餐厅吃的",
        description: "用户提到上周去了蓝湖餐厅",
        subject: "them",
        source: "chat",
      }],
    });
    expect(verified[0]?.supported).toBe(false);
    expect(verified[0]?.userAsserted).toBe(true);
    expect(verified[0]?.source).toBeUndefined();
  });

  it("stays unverified when only a user record line names the place", async () => {
    const verified = await verifyClaims([{ ...restaurant, text: "云水餐厅" }], {
      personaId: 1,
      userId: 1,
      memories: [],
      records: [{
        id: 7,
        role: "user",
        content: "我们上周是不是去了云水餐厅呀？",
        timestamp: new Date("2026-05-01T12:00:00Z"),
      }],
    });
    expect(verified[0]?.supported).toBe(false);
    expect(verified[0]?.userAsserted).toBe(true);
  });

  it("flips to supported once the persona's own line says it", async () => {
    const verified = await verifyClaims([{ ...restaurant, text: "云水餐厅" }], {
      personaId: 1,
      userId: 1,
      memories: [],
      records: [
        {
          id: 7,
          role: "user",
          content: "我们上周是不是去了云水餐厅呀？",
          timestamp: new Date("2026-05-01T12:00:00Z"),
        },
        {
          id: 8,
          role: "assistant",
          content: "云水餐厅那个靠窗的位置我还记得",
          timestamp: new Date("2026-05-02T12:00:00Z"),
        },
      ],
    });
    expect(verified[0]?.supported).toBe(true);
    expect(verified[0]?.userAsserted).toBeUndefined();
    expect(verified[0]?.source?.id).toBe(8);
  });

  it("still confirms the persona's own said memory", async () => {
    const verified = await verifyClaims([{ ...restaurant, text: "天台咖啡" }], {
      personaId: 1,
      userId: 1,
      memories: [{
        id: 90,
        title: "天台咖啡",
        description: "阿哲说公司附近新开的天台咖啡不错",
        subject: "said",
        source: "chat",
      }],
    });
    expect(verified[0]?.supported).toBe(true);
    expect(verified[0]?.source?.type).toBe("memory");
  });
});

describe("three real claim samples", () => {
  it("confirms 青西郊野公园 from the persona's line", async () => {
    const [claim] = extractClaims("上次去青西郊野公园拍的照片还在", "zh");
    const verified = await verifyClaims([claim!], {
      personaId: 1,
      userId: 1,
      memories: [],
      records: [{
        id: 11,
        role: "assistant",
        content: "青西郊野公园，可以带相机？",
        timestamp: new Date("2025-10-02T05:03:02Z"),
      }],
    });
    expect(claim?.text).toContain("青西郊野公园");
    expect(verified[0]?.supported).toBe(true);
  });

  it("confirms a place and a day from a said memory and a record", async () => {
    const claims = extractClaims("天台咖啡是上个月新开的", "zh");
    const verified = await verifyClaims(claims, {
      personaId: 1,
      userId: 1,
      memories: [{
        id: 21,
        title: "天台咖啡",
        description: "聊天里提到过天台咖啡",
        subject: "said",
        source: "chat",
      }],
      records: [{
        id: 22,
        role: "assistant",
        content: "上个月公司附近新开的天台咖啡",
        timestamp: new Date("2026-01-05T03:00:00Z"),
      }],
    });
    expect(verified.length).toBeGreaterThan(0);
    expect(verified.every((row) => row.supported)).toBe(true);
  });

  it("marks the restaurant echo unverified when the only record names the general area", async () => {
    const claim = { text: "蓝湖餐厅", kind: "place" as const, start: 0, end: 4 };
    const verified = await verifyClaims([claim], {
      personaId: 1,
      userId: 1,
      memories: [],
      records: [{
        id: 31,
        role: "assistant",
        content: "外滩附近一家餐厅，晚上七点",
        timestamp: new Date("2024-12-31T01:35:48Z"),
      }],
    });
    // 「外滩附近一家餐厅」 is a different place phrase, not a confirmation
    // of the fabricated name.
    expect(verified[0]?.supported).toBe(false);
  });
});
