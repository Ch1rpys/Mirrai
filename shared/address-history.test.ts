import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import { ADDRESS_WORDS_EN, ADDRESS_WORDS_ZH, type FingerprintRow } from "./style-fingerprint";
import { mineAddressForms, pickThemToMeAddress, type AddressEntry } from "./address-history";
import { buildSystemPrompt } from "../server/_core/persona-utils";

function fixtureRows(): FingerprintRow[] {
  return buildXiaomanRecords().map((row) => ({
    role: row.role,
    content: row.content,
    timestamp: row.timestamp,
    kind: row.kind,
    emotion: row.truth.state,
  }));
}

const KNOWN = ["树树", "陈树", "小满", ...ADDRESS_WORDS_ZH, ...ADDRESS_WORDS_EN];

describe("mineAddressForms", () => {
  it("finds 树树 and 陈树 as them_to_me on the fixture, and ignores a middle word", () => {
    const extra: FingerprintRow[] = Array.from({ length: 20 }, () => ({
      role: "assistant",
      content: "我下午去了图书馆",
      timestamp: new Date("2023-01-01T12:00:00.000Z"),
      kind: "text",
      emotion: "warm",
    }));
    const mined = mineAddressForms([...fixtureRows(), ...extra], [...KNOWN, "图书馆"]);
    const them = mined.filter((entry) => entry.direction === "them_to_me");
    const shu = them.find((entry) => entry.form === "树树");
    const chen = them.find((entry) => entry.form === "陈树");
    expect(shu).toBeTruthy();
    expect(chen).toBeTruthy();
    expect(Object.keys(chen?.byState ?? {})).toEqual(["distant"]);
    expect(them.some((entry) => entry.form === "图书馆")).toBe(false);
  });

  it("finds 树树 from the lines themselves, and does not take a short reply as a name", () => {
    const known = ["宝贝", "阿树", "小满", ...ADDRESS_WORDS_ZH, ...ADDRESS_WORDS_EN];
    const mined = mineAddressForms(fixtureRows(), known, {
      timeZone: "Asia/Shanghai",
      // 琪琪 is somebody the persona talks about, not to; the style
      // measurement passes the people list in, and the miner excludes it
      // (B3.8).
      excludeForms: ["琪琪"],
    });
    const them = mined.filter((entry) => entry.direction === "them_to_me");
    const forms = them.map((entry) => entry.form);
    expect([...forms].sort()).toEqual(["树树", "陈树"].sort());
    expect(forms).not.toContain("晚安");
    expect(forms).not.toContain("嗯");
    expect(forms).not.toContain("随便");
    expect(forms).not.toContain("哦");
    expect(forms).not.toContain("行");
    expect(pickThemToMeAddress(them)).toBe("树树");
    expect(them.find((entry) => entry.form === "陈树")?.byState).toEqual({ distant: expect.any(Number) });
  });

  it("does not mine somebody the persona talks about as a form of address (B3.8)", () => {
    const rows: FingerprintRow[] = Array.from({ length: 12 }, () => ({
      role: "assistant",
      content: "琪琪今天也在",
      timestamp: new Date("2023-01-01T12:00:00.000Z"),
      kind: "text",
      emotion: "warm",
    }));
    const mined = mineAddressForms(rows, [], { excludeForms: ["琪琪"] });
    expect(mined.filter((entry) => entry.direction === "them_to_me")).toEqual([]);
  });

  it("does not take a filler opening or a clause for a form of address (B3.8)", () => {
    /**
     * On the tone-controlled corpus the latest quarter was dominated by
     * lines like 「要得 我到了喊你」 and 「你胃不好 少吃点辣」. Both start
     * with a short Chinese run followed by a space, and the miner counted
     * them as vocatives — so the nickname line in the prompt said
     * 「称呼对方：要得」 / 「称呼对方：你胃不好」.
     *
     * A form of address has to look like a name (a known term, a
     * reduplication, a surname, or a 阿/小/老 opening), not like any short
     * clause that happens to start the line.
     */
    const filler = Array.from({ length: 12 }, () => ({
      role: "assistant" as const,
      content: "要得 我到了喊你",
      timestamp: new Date("2026-09-01T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const clause = Array.from({ length: 10 }, () => ({
      role: "assistant" as const,
      content: "你胃不好 少吃点辣",
      timestamp: new Date("2026-09-02T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const fillerBare = Array.from({ length: 10 }, () => ({
      role: "assistant" as const,
      content: "莫得事",
      timestamp: new Date("2026-09-03T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const mined = mineAddressForms([...filler, ...clause, ...fillerBare], ["宝宝", ...ADDRESS_WORDS_ZH], {
      timeZone: "Asia/Shanghai",
    });
    const forms = mined.filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form);
    expect(forms).not.toContain("要得");
    expect(forms).not.toContain("你胃不好");
    expect(forms).not.toContain("莫得事");
  });

  it("does not take a reduplicated common word as a name (B3.8)", () => {
    // 林晚 writes whole-line 「谢谢。」 replies; 谢谢 reduplicates like a
    // name, but it is a courtesy, not a way of addressing anybody.
    const thanks = Array.from({ length: 10 }, () => ({
      role: "assistant" as const,
      content: "谢谢。",
      timestamp: new Date("2026-06-01T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const mined = mineAddressForms(thanks, [], { timeZone: "Asia/Shanghai" });
    expect(mined.map((entry) => entry.form)).not.toContain("谢谢");
  });

  it("still counts a real address term at the start of a line", () => {
    const rows = Array.from({ length: 12 }, () => ({
      role: "assistant" as const,
      content: "宝宝 早点睡",
      timestamp: new Date("2026-09-01T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const mined = mineAddressForms(rows, ["宝宝", ...ADDRESS_WORDS_ZH], { timeZone: "Asia/Shanghai" });
    expect(
      mined.filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form),
    ).toContain("宝宝");
  });

  it("files a Shanghai morning in that morning's quarter", () => {
    const rows = Array.from({ length: 10 }, () => ({
      role: "assistant" as const,
      content: "陈树，早",
      timestamp: new Date("2022-04-01T07:40:00+08:00"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const mined = mineAddressForms(rows, ["陈树"], { timeZone: "Asia/Shanghai" });
    expect(mined[0]?.byQuarter).toEqual({ "2022Q2": 10 });
    expect(mined[0]?.byMonth).toEqual({ "2022-04": 10 });
    expect(mined[0]?.byDay).toEqual({ "2022-04-01": 10 });
  });

  it("counts a whole-line name, and still refuses a bare reply", () => {
    const name = Array.from({ length: 10 }, () => ({
      role: "assistant" as const,
      content: "小明",
      timestamp: new Date("2022-03-12T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    const mined = mineAddressForms(name, [], { timeZone: "Asia/Shanghai" });
    expect(mined.map((entry) => entry.form)).toContain("小明");
    expect(mined[0]?.byDay).toEqual({ "2022-03-12": 10 });

    const reply = Array.from({ length: 10 }, () => ({
      role: "assistant" as const,
      content: "晚安",
      timestamp: new Date("2022-03-12T04:00:00.000Z"),
      kind: "text" as const,
      emotion: "warm" as const,
    }));
    expect(
      mineAddressForms(reply, [], { timeZone: "Asia/Shanghai" }).map((entry) => entry.form),
    ).not.toContain("晚安");
  });
});

describe("not every token that opens a line is a way of addressing them (D11)", () => {
  function row(
    content: string,
    role: "assistant" | "user" = "assistant",
    index = 0,
  ): FingerprintRow {
    return {
      role,
      content,
      timestamp: new Date(`2026-09-${String((index % 28) + 1).padStart(2, "0")}T04:00:00.000Z`),
      kind: "text",
      emotion: "warm",
    };
  }
  function repeated(content: string, n: number, role: "assistant" | "user" = "assistant") {
    return Array.from({ length: n }, (_, index) => row(content, role, index));
  }
  function forms(rows: FingerprintRow[], options: Parameters<typeof mineAddressForms>[2] = {}) {
    return mineAddressForms(rows, ["宝宝", ...ADDRESS_WORDS_ZH], {
      timeZone: "Asia/Shanghai",
      ...options,
    });
  }

  it("does not take a pet's name for a way of calling the user (吨吨)", () => {
    /**
     * The round-10 record: 阿哲's cat is 吨吨, and the miner read
     * 「吨吨咋个了」「吨吨在干嘛」 as if the persona were calling the user
     * 吨吨 (8 them_to_me). A name the people table says is a pet is not a
     * form of address; the pipeline hands the pet in with its relation.
     */
    const rows = [
      ...repeated("吨吨咋个了", 6),
      ...repeated("吨吨在干嘛", 6),
      ...repeated("哪有我家吨吨胖", 2),
    ];
    const mined = forms(rows, {
      people: [{ name: "吨吨", relation: "双方的猫" }],
    });
    expect(mined.filter((entry) => entry.direction === "them_to_me")).toEqual([]);
    // Sanity: without the hint the same lines do look name-like; D11 is
    // about what data the caller supplies.
    expect(
      forms(rows).filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form),
    ).toContain("吨吨");
  });

  it("still excludes a person the records talk about, and keeps a real name at line start (唐悦)", () => {
    /**
     * 「唐悦 下班了」 is the address the human said must survive: 唐悦 is
     * who the persona talks to, and she opens the line. 「张姐今天又加活」
     * is somebody else, and the people table says so.
     */
    const rows = [
      ...repeated("唐悦 下班了", 10),
      ...repeated("张姐今天又加活", 10),
    ];
    // The user's own name is a known form in production (users.name), as
    // it is here; 张姐 is not, she is only in the people table.
    const mined = mineAddressForms(rows, ["宝宝", "唐悦", ...ADDRESS_WORDS_ZH], {
      timeZone: "Asia/Shanghai",
      people: [
        { name: "唐悦" },
        { name: "张姐", relation: "对方的上司" },
      ],
    });
    const names = mined.filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form);
    expect(names).toContain("唐悦");
    expect(names).not.toContain("张姐");
  });

  it("does not count an action word shouted as a whole line as a name (抱抱/亲亲)", () => {
    /**
     * 顾言's record: 「抱抱！还亲了一口」 (the first sample the human was
     * shown), 「抱抱」「想抱抱你」. 抱抱 and 亲亲 are what they do, not
     * what they call each other; the same lines used as predicates
     * (想抱抱 / 抱抱你 / 要亲亲) are the data signal.
     */
    const rows = [
      ...repeated("抱抱！还亲了一口", 10),
      ...repeated("抱抱", 6),
      ...repeated("想抱抱你", 8),
      ...repeated("亲亲！", 8),
      ...repeated("要亲亲", 8),
    ];
    const mined = forms(rows);
    const names = mined.filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form);
    expect(names).not.toContain("抱抱");
    expect(names).not.toContain("亲亲");
  });

  it("does not count the short echo of a repeated agreement (行行)", () => {
    /**
     * 「行行行，知道了」 repeats 行 three times; the miner's glued-name
     * rule read the first two characters as a name and 顾言's record
     * produced them_to_me-me 「行行」 10 times. 行行 only ever exists as
     * part of the longer run here, so it is a fragment, not a name.
     */
    const rows = repeated("行行行，知道了", 12, "user");
    const mined = forms(rows);
    const names = mined.filter((entry) => entry.direction === "me_to_them").map((entry) => entry.form);
    expect(names).not.toContain("行行");
    // A standalone 行行 is not the fragment case and stays name-like.
    const standalone = forms(repeated("行行，晚安", 10, "user"));
    expect(
      standalone.filter((entry) => entry.direction === "me_to_them").map((entry) => entry.form),
    ).toContain("行行");
  });

  it("keeps a name learned from the lines when it opens a line with a separator", () => {
    const rows = repeated("小周 下班了", 10);
    const mined = forms(rows);
    expect(
      mined.filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form),
    ).toContain("小周");
  });
});

describe("the nickname line", () => {
  const speaking = {
    personality: "温柔",
    speakingStyle: "短句",
    catchphrases: ["嗯嗯"],
    nickname: "宝贝",
  };

  it("uses the latest quarter's most common them_to_me form", () => {
    const prompt = buildSystemPrompt(
      {
        id: 1,
        name: "小满",
        personaData: speaking,
        styleProfile: {
          version: 1,
          measuredAt: "2026-01-01T00:00:00.000Z",
          recordsVersion: "1:1",
          addressHistory: [
            {
              form: "树树",
              direction: "them_to_me",
              total: 100,
              byQuarter: { "2022Q1": 80, "2023Q4": 5 },
              byState: { warm: 80 },
            },
            {
              form: "陈树",
              direction: "them_to_me",
              total: 40,
              byQuarter: { "2023Q4": 40 },
              byState: { distant: 40 },
            },
          ],
        },
      },
      { locale: "zh" },
    );
    expect(prompt).toContain("称呼对方：陈树");
    expect(prompt).not.toContain("称呼对方：树树");
  });

  it("uses the first period's most common them_to_me form when that period is selected", () => {
    const prompt = buildSystemPrompt(
      {
        id: 1,
        name: "小满",
        personaData: {
          ...speaking,
          periods: [
            { id: "p1", from: "2022-01-01", to: "2022-12-31" },
            { id: "p2", from: "2023-01-01", to: "2023-12-31" },
          ],
        },
        styleProfile: {
          version: 1,
          measuredAt: "2026-01-01T00:00:00.000Z",
          recordsVersion: "1:1",
          addressHistory: [
            {
              form: "树树",
              direction: "them_to_me",
              total: 80,
              byQuarter: { "2022Q2": 80, "2023Q4": 5 },
              byState: { warm: 80 },
            },
            {
              form: "陈树",
              direction: "them_to_me",
              total: 40,
              byQuarter: { "2023Q4": 40 },
              byState: { distant: 40 },
            },
          ],
        },
      },
      { locale: "zh", periodId: "p1" },
    );
    expect(prompt).toContain("称呼对方：树树");
    expect(prompt).not.toContain("称呼对方：陈树");
  });

  it("does not put a distiller placeholder into the address line", () => {
    // The v2 corpus has no nickname for 林晚; the distiller filled the field
    // with its own "材料不足", and the prompt told the persona to address the
    // user as "材料不足". A placeholder is the absence of an answer.
    const prompt = buildSystemPrompt(
      {
        id: 1,
        name: "林晚",
        personaData: { ...speaking, nickname: "材料不足" },
      },
      { locale: "zh" },
    );
    expect(prompt).not.toContain("称呼对方：材料不足");
    expect(prompt).toContain("称呼对方：宝贝");
  });

  it("keeps the stored nickname when there is no address history", () => {
    const prompt = buildSystemPrompt(
      { id: 1, name: "小满", personaData: speaking },
      { locale: "zh" },
    );
    expect(prompt).toContain("称呼对方：宝贝");
  });
});

describe("pickThemToMeAddress", () => {
  it("returns null when the list is empty", () => {
    expect(pickThemToMeAddress([])).toBeNull();
  });

  it("counts a period by the days inside it, not the whole month", () => {
    const history: AddressEntry[] = [
      {
        form: "三月初",
        direction: "them_to_me" as const,
        total: 9,
        byQuarter: { "2022Q1": 9 },
        byMonth: { "2022-03": 9 },
        byDay: { "2022-03-01": 9 },
        byState: {},
      },
      {
        form: "三月中",
        direction: "them_to_me" as const,
        total: 3,
        byQuarter: { "2022Q1": 3 },
        byMonth: { "2022-03": 3 },
        byDay: { "2022-03-15": 3 },
        byState: {},
      },
    ];
    expect(
      pickThemToMeAddress(history, { period: { from: "2022-03-15", to: "2022-03-20" } }),
    ).toBe("三月中");
  });

  it("falls back to months when an old entry has no day counts", () => {
    const history: AddressEntry[] = [
      {
        form: "一月",
        direction: "them_to_me" as const,
        total: 10,
        byQuarter: { "2022Q1": 10 },
        byMonth: { "2022-01": 10 },
        byState: {},
      },
      {
        form: "三月中",
        direction: "them_to_me" as const,
        total: 3,
        byQuarter: { "2022Q1": 3 },
        byMonth: { "2022-03": 3 },
        byState: {},
      },
    ];
    expect(
      pickThemToMeAddress(history, { period: { from: "2022-03-15", to: "2022-03-20" } }),
    ).toBe("三月中");
  });
});
