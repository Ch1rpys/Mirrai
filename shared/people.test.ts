import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import {
  aggregatePeople,
  isCounterpartNickname,
  isPetPerson,
  isPetRelation,
  mergePeople,
  mergePersonEntries,
  namesMatch,
  normalizePeople,
  mentionedPeople,
  renderPeopleSection,
  peopleRejectedKey,
} from "./people";
import { copy } from "./copy";

/**
 * People counted off the records, then confirmed before they speak.
 *
 * A name that shows up twice is noise. Twelve mentions of 琪琪 is a
 * roommate. The prompt only hears about her on the turn that says
 * her name.
 */

function card(name: string, relation: string, side = "them") {
  return { claim: name, payload: { relation, side } };
}

describe("matching two names for the same person", () => {
  it("treats a prefixed name as the same person", () => {
    expect(namesMatch("阿强", "强")).toBe(true);
    expect(namesMatch("小琪", "琪")).toBe(true);
    expect(namesMatch("我妈", "妈妈")).toBe(false);
    expect(namesMatch("琪琪", "我妈")).toBe(false);
  });
});

describe("counting the people in the records", () => {
  it("keeps 琪琪 and 我妈 from the fixture, at about 12 and 9, and drops a name that appears twice", () => {
    const extra = [
      { content: "路过的人来了", kind: "text" as const, timestamp: new Date("2022-01-01T04:00:00.000Z") },
      { content: "路过的人走了", kind: "text" as const, timestamp: new Date("2022-01-02T04:00:00.000Z") },
    ];
    const people = aggregatePeople(
      [card("琪琪", "室友"), card("我妈", "妈妈"), card("路过的人", "同学")],
      [...buildXiaomanRecords(), ...extra],
    );
    expect(people.map((row) => row.name).sort()).toEqual(["我妈", "琪琪"]);
    const qiqi = people.find((row) => row.name === "琪琪");
    const mom = people.find((row) => row.name === "我妈");
    expect(qiqi?.mentions).toBe(12);
    expect(qiqi?.relation).toBe("室友");
    expect(qiqi?.verified).toBe(false);
    expect(qiqi?.evidence[0]?.snippet).toContain("琪琪");
    expect(mom?.mentions).toBe(9);
    expect(mom?.relation).toBe("妈妈");
    expect(people.find((row) => row.name === "路过的人")).toBeUndefined();
  });

  it("folds 阿强 and 强 into one person", () => {
    const rows = [
      { content: "阿强来了", kind: "text" as const, timestamp: new Date("2022-01-01T00:00:00.000Z") },
      { content: "阿强走了", kind: "text" as const, timestamp: new Date("2022-01-02T00:00:00.000Z") },
      { content: "强打电话", kind: "text" as const, timestamp: new Date("2022-01-03T00:00:00.000Z") },
    ];
    const people = aggregatePeople([card("阿强", "同事"), card("强", "同事")], rows);
    expect(people).toHaveLength(1);
    expect(people[0]?.name).toBe("阿强");
    expect(people[0]?.aliases).toContain("强");
    expect(people[0]?.mentions).toBe(3);
  });
});

/**
 * The table distillation used to deliver included the pronoun "我",
 * the species "猫" and bare roles ("老板", "客户", "师傅", "阿姨"): the
 * blind judge preferred people-off 8:1, and the reason named the
 * misplaced names. A role is filtered; a name with a role in it is not.
 */
describe("names that are not people", () => {
  function row(role: string, content: string, day: number) {
    return {
      role,
      content,
      kind: "text" as const,
      timestamp: new Date(`2022-03-0${day}T04:00:00.000Z`),
    };
  }
  const rows = [
    row("user", "张姐今天又催报表", 1),
    row("assistant", "张姐说的吧", 1),
    row("assistant", "张姐那个人", 2),
    row("user", "老板又画饼", 2),
    row("user", "我受不了了", 3),
    row("assistant", "我马上到", 3),
    row("user", "猫又拆家", 4),
    row("assistant", "猫在睡觉", 4),
  ];

  it("keeps a name with a role in it and drops the pronoun, the species and the bare role", () => {
    const people = aggregatePeople(
      [
        card("张姐", "老板"),
        card("老板", "上级"),
        card("我", "伴侣"),
        card("猫", "宠物"),
        card("宝", "伴侣"),
        card("宝宝", "伴侣"),
      ],
      rows,
    );
    expect(people.map((person) => person.name)).toEqual(["张姐"]);
  });

  it("does not list the counterpart's nickname as a third person (B6.1)", () => {
    /**
     * The persona addresses the user as 念念 (from 苏念); the extractor
     * wrote a person card for it and the table listed the user as
     * somebody around herself. A doubled last character of an imported
     * speaker name is that nickname.
     */
    const rows = [
      { role: "user", speaker: "苏念", content: "布丁又睡键盘上了", kind: "text" as const, timestamp: new Date("2022-03-01T04:00:00.000Z") },
      { role: "assistant", speaker: "顾言", content: "念念 布丁呢", kind: "text" as const, timestamp: new Date("2022-03-01T05:00:00.000Z") },
      { role: "user", speaker: "苏念", content: "念念是我吗 布丁在沙发上", kind: "text" as const, timestamp: new Date("2022-03-02T04:00:00.000Z") },
      { role: "assistant", speaker: "顾言", content: "念念 布丁又胖了", kind: "text" as const, timestamp: new Date("2022-03-02T05:00:00.000Z") },
      { role: "user", speaker: "苏念", content: "念念你个头 布丁吃饭了", kind: "text" as const, timestamp: new Date("2022-03-03T04:00:00.000Z") },
    ];
    const people = aggregatePeople(
      [card("念念", "伴侣"), card("布丁", "猫"), card("宝", "伴侣")],
      rows,
    );
    expect(people.map((person) => person.name)).toEqual(["布丁"]);
    expect(isCounterpartNickname("念念", ["苏念"])).toBe(true);
    expect(isCounterpartNickname("念", ["苏念"])).toBe(false);
    expect(isCounterpartNickname("悦悦", ["唐悦"])).toBe(true);
    expect(isCounterpartNickname("琪琪", ["唐悦"])).toBe(false);
  });

  it("does not list the persona itself as a person in its own life", () => {
    const people = aggregatePeople(
      [card("阿哲", "本人")],
      [row("assistant", "阿哲到了", 1), row("assistant", "阿哲吃饭了", 2), row("user", "阿哲你人呢", 3)],
      { excludeNames: ["阿哲"] },
    );
    expect(people).toEqual([]);
  });

  it("does not list the two people the records were written between", () => {
    /**
     * The transcript starts every line with one of the pair's names.
     * The extractor read "唐悦" at the start of the user's lines and
     * wrote a person card for it — so the user became a third party in
     * their own life, listed with a relation. The imported speaker
     * labels are the only record of which names those are.
     */
    const rows = [
      { role: "user", speaker: "唐悦", content: "张姐今天又催报表", kind: "text" as const, timestamp: new Date("2022-03-01T04:00:00.000Z") },
      { role: "assistant", speaker: "阿哲", content: "唐悦你回来了", kind: "text" as const, timestamp: new Date("2022-03-01T05:00:00.000Z") },
      { role: "user", speaker: "唐悦", content: "阿哲你人呢", kind: "text" as const, timestamp: new Date("2022-03-02T04:00:00.000Z") },
      { role: "assistant", speaker: "阿哲", content: "唐悦我到了", kind: "text" as const, timestamp: new Date("2022-03-02T05:00:00.000Z") },
      { role: "user", speaker: "唐悦", content: "张姐又说了一遍，阿哲", kind: "text" as const, timestamp: new Date("2022-03-03T04:00:00.000Z") },
      { role: "assistant", speaker: "阿哲", content: "张姐说的吧，唐悦", kind: "text" as const, timestamp: new Date("2022-03-03T05:00:00.000Z") },
      { role: "user", speaker: "唐悦", content: "阿哲明天早点来", kind: "text" as const, timestamp: new Date("2022-03-04T04:00:00.000Z") },
    ];
    const people = aggregatePeople(
      [card("唐悦", "伴侣"), card("阿哲", "本人"), card("张姐", "老板")],
      rows,
    );
    expect(people.map((person) => person.name)).toEqual(["张姐"]);
    expect(people[0]?.mentions).toBe(3);
  });

  it("reads the side from who mentions the person", () => {
    const people = aggregatePeople(
      [card("张姐", "老板"), card("老刘", "同事"), card("吨吨", "猫")],
      [
        row("user", "张姐今天又催报表", 1),
        row("user", "张姐说周五交", 2),
        row("user", "张姐在吗", 3),
        row("assistant", "老刘又摸鱼", 1),
        row("assistant", "老刘今天没来", 2),
        row("assistant", "老刘说的", 3),
        row("user", "吨吨今天乖不乖", 1),
        row("assistant", "吨吨在睡觉", 2),
        row("assistant", "吨吨吃了", 3),
      ],
    );
    const byName = new Map(people.map((person) => [person.name, person.side]));
    expect(byName.get("张姐")).toBe("me");
    expect(byName.get("老刘")).toBe("them");
    expect(byName.get("吨吨")).toBe("both");
  });
});

describe("normalising stored people", () => {
  it("drops an automatic row that is not a person, keeping the one the user confirmed", () => {
    /**
     * The filter only ran on new cards, so a persona distilled before
     * it kept "我"/"老板" in its stored table — and the editor read that
     * table straight back. An automatic, unconfirmed row that is not a
     * name is dropped on the way out; the user's own confirmed row is
     * their decision and survives even if it reads like a role.
     */
    const people = normalizePeople([
      { name: "琪琪", relation: "室友", side: "them", mentions: 12, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "我", relation: "伴侣", side: "me", mentions: 580, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "猫", relation: "宠物", side: "both", mentions: 60, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "老板", relation: "上司", side: "them", mentions: 23, aliases: [], evidence: [], source: "auto", verified: true },
      { name: "阿姨", relation: "邻居", side: "them", mentions: 6, aliases: [], evidence: [], source: "manual", verified: true },
    ]);
    expect(people.map((row) => row.name)).toEqual(["琪琪", "老板", "阿姨"]);
  });

  it("drops a nameless row and clips the relation", () => {
    const people = normalizePeople([
      { name: "琪琪", relation: "室友室友室友室友室友室友室友", side: "them", mentions: 12, aliases: [], evidence: [], source: "auto", verified: true },
      { name: "", relation: "同学" },
      { relation: "同事" },
    ]);
    expect(people).toHaveLength(1);
    expect(people[0]?.name).toBe("琪琪");
    expect(people[0]?.relation.length).toBeLessThanOrEqual(20);
    expect(people[0]?.verified).toBe(true);
  });
});

describe("pets are not people in the table (D7)", () => {
  it("recognises a pet relation", () => {
    expect(isPetRelation("双方的猫")).toBe(true);
    expect(isPetRelation("猫")).toBe(true);
    expect(isPetRelation("两人的猫")).toBe(true);
    expect(isPetRelation("宠物")).toBe(true);
    expect(isPetPerson({ relation: "猫" })).toBe(true);
    expect(isPetPerson({ relation: "相手的上司" })).toBe(false);
    expect(isPetPerson({ relation: "同事" })).toBe(false);
    expect(isPetPerson({ relation: "" })).toBe(false);
  });

  it("drops an automatic pet row but keeps a person the user was shown, and the user's own decision", () => {
    /**
     * The big corpus's table listed 吨吨/布丁/煤球 as third parties; the
     * human precision read dropped from 0.75 to 0.60 on exactly this
     * (D7). A confirmed row (or a hand-written one) is the user's call
     * and stays; the prompt filter keeps even that out of the people
     * section.
     */
    const people = normalizePeople([
      { name: "吨吨", relation: "双方的猫", side: "both", mentions: 35, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "张姐", relation: "对方的上司", side: "me", mentions: 181, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "布丁", relation: "猫", side: "them", mentions: 109, aliases: [], evidence: [], source: "auto", verified: true },
      { name: "煤球", relation: "猫", side: "me", mentions: 111, aliases: [], evidence: [], source: "manual", verified: true },
    ]);
    expect(people.map((row) => row.name)).toEqual(["张姐", "布丁", "煤球"]);
  });

  it("does not take a generic species word for a person", () => {
    // 「你快看猫猫」 is the record's way of saying "the cat", not a name.
    const people = normalizePeople([
      { name: "猫猫", relation: "双方的猫", side: "me", mentions: 5, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "狗狗", relation: "邻居的狗", side: "me", mentions: 6, aliases: [], evidence: [], source: "auto", verified: false },
      { name: "琪琪", relation: "室友", side: "them", mentions: 12, aliases: [], evidence: [], source: "auto", verified: false },
    ]);
    expect(people.map((row) => row.name)).toEqual(["琪琪"]);
  });

  it("keeps a pet out of the prompt even if the user confirmed it", () => {
    const confirmedPet = {
      id: "p1",
      name: "吨吨",
      aliases: [],
      relation: "双方的猫",
      side: "both" as const,
      mentions: 35,
      evidence: [],
      source: "auto" as const,
      verified: true,
    };
    expect(mentionedPeople([confirmedPet], ["吨吨今天乖不乖"])).toEqual([]);
  });
});

describe("keeping a confirmed person across a re-run", () => {
  it("keeps the confirmed roommate and does not revive a rejected name", () => {
    const merged = mergePeople(
      [
        {
          id: "keep",
          name: "琪琪",
          aliases: [],
          relation: "室友",
          side: "them",
          mentions: 12,
          evidence: [{ snippet: "琪琪今天也在" }],
          source: "auto",
          verified: true,
        },
      ],
      [
        {
          id: "auto-qiqi",
          name: "琪琪",
          aliases: [],
          relation: "同事",
          side: "them",
          mentions: 13,
          evidence: [],
          source: "auto",
          verified: false,
        },
        {
          id: "auto-stranger",
          name: "路过的人",
          aliases: [],
          relation: "同学",
          side: "them",
          mentions: 8,
          evidence: [],
          source: "auto",
          verified: false,
        },
      ],
      [peopleRejectedKey("路过的人")],
    );
    expect(merged.map((row) => row.name)).toEqual(["琪琪"]);
    expect(merged[0]?.relation).toBe("室友");
    expect(merged[0]?.verified).toBe(true);
  });
});

describe("mentioning a confirmed person this turn", () => {
  it("returns them only when the current words say their name", () => {
    const qiqi = {
      id: "p1",
      name: "琪琪",
      aliases: [],
      relation: "室友",
      side: "them" as const,
      mentions: 12,
      evidence: [],
      source: "auto" as const,
      verified: true,
    };
    expect(mentionedPeople([qiqi], ["琪琪来了吗"]).map((row) => row.name)).toEqual(["琪琪"]);
    expect(mentionedPeople([qiqi], ["吃饭了吗"])).toEqual([]);
    expect(mentionedPeople([{ ...qiqi, verified: false }], ["琪琪来了吗"])).toEqual([]);
    const qiang = {
      ...qiqi,
      id: "p2",
      name: "阿强",
      aliases: ["强"],
      relation: "同学",
    };
    expect(mentionedPeople([qiang], ["阿强来了"]).map((row) => row.name)).toEqual(["阿强"]);
    expect(mentionedPeople([qiang], ["今天好坚强"])).toEqual([]);
  });

  it("renders the fenced heading the prompt uses", () => {
    const section = renderPeopleSection(
      [{
        id: "p1",
        name: "琪琪",
        aliases: [],
        relation: "室友",
        side: "them",
        mentions: 12,
        evidence: [],
        source: "auto",
        verified: true,
      }],
      "zh",
    );
    expect(section).toContain(copy("zh", "prompt.peopleHeading"));
    expect(section).toContain(copy("zh", "prompt.peopleLine", { name: "琪琪", relation: "室友" }));
  });
});

describe("merging two people the user says are the same", () => {
  it("turns the absorbed name into an alias", () => {
    const people = mergePersonEntries(
      [
        { id: "a", name: "琪琪", aliases: [], relation: "室友", side: "them", mentions: 12, evidence: [], source: "auto", verified: true },
        { id: "b", name: "小琪", aliases: ["琪"], relation: "", side: "them", mentions: 4, evidence: [], source: "auto", verified: false },
      ],
      "b",
      "a",
    );
    expect(people).toHaveLength(1);
    expect(people[0]?.name).toBe("琪琪");
    expect(people[0]?.aliases).toEqual(expect.arrayContaining(["小琪", "琪"]));
    expect(people[0]?.mentions).toBe(16);
  });
});
