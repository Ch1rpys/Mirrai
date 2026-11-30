/**
 * The people who keep turning up in the records.
 *
 * Distillation already writes a card for each name it notices. This
 * module folds those cards into one row per person, counts how often
 * the name appears, and keeps the row out of the prompt until the
 * user says it is real — and even then, only on the turn that
 * mentions them.
 */
import { copy, type Locale } from "./copy";
import { recordText, type RecordContentRow } from "./records";
import { containsTerm } from "./term-match";

export const PEOPLE_MIN_MENTIONS = 3;
export const PEOPLE_PROMPT_CAP = 4;
export const PERSON_NAME_MAX = 40;
export const PERSON_RELATION_MAX = 20;
export const PERSON_SIDES = ["them", "me", "both"] as const;

export type PersonSide = (typeof PERSON_SIDES)[number];

export interface PersonEvidence {
  at?: string;
  snippet: string;
}

export interface Person {
  id: string;
  name: string;
  aliases: string[];
  relation: string;
  side: PersonSide;
  mentions: number;
  lastMentionedAt?: string;
  evidence: PersonEvidence[];
  source: "auto" | "manual";
  verified: boolean;
}

export interface PersonCard {
  claim?: string | null;
  payload?: unknown;
}

export type PersonRecordLine = RecordContentRow & {
  timestamp?: Date | string | null;
  /** Who said the line; the side of a person is read from this. */
  role?: string | null;
  /**
   * The name the line was imported under.
   *
   * A private transcript has exactly two of them, and a person card
   * can read either as a name: the extraction saw "唐悦" at the start
   * of a line and wrote it down as somebody the persona talks about.
   * It is the user themself — the table must not list them, and this
   * label is the only place that says so.
   */
  speaker?: string | null;
};

// i18n:allow-input — kinship/nickname prefixes in the records, not copy.
const PREFIXES = ["我", "阿", "小"] as const;

/**
 * Names that are not people: pronouns, roles, species and relations.
 *
 * Distillation's person cards over-read the records. On the acceptance
 * corpus the table for one persona held "我" as a person with 284
 * mentions, the other persona got "猫", and both got "老板", "客户",
 * "师傅", "阿姨". Those ARE how people are referred to, but they are
 * not somebody the prompt can name, and injecting them made the blind
 * judge prefer people-off 8:1 — the persona suddenly brought up "老板"
 * where the record had no boss.
 *
 * A generic role is filtered; a name with a role in it ("张姐",
 * "老刘", "周姐") is not.
 */
// i18n:allow-input — the words the records use, not copy for the product.
const NOT_A_PERSON = new Set([
  // Pronouns and references to the two people in the chat.
  "我", "你", "他", "她", "它", "咱", "俺", "我们", "你们", "他们", "她们", "它们", "咱们",
  "大家", "自己", "对方", "别人", "人家", "谁", "本人", "双方",
  // Roles and titles with no name attached.
  "老板", "老板娘", "客户", "师傅", "阿姨", "叔叔", "大伯", "大妈", "大哥", "大姐", "大爷",
  "老师", "医生", "司机", "同事", "同学", "朋友", "邻居", "房东", "前台", "领导", "经理",
  "服务员", "店员", "快递员", "外卖员", "客人", "网友", "群友", "路人", "保安", "警察",
  "护士", "厨子", "室友", "舍友", "同事", "主任", "班长", "组长", "教练",
  "甲方", "乙方", "主策", "主美", "策划", "画师", "编辑", "主编", "主管", "人事", "财务",
  "会计", "设计师", "程序员", "运营", "产品经理", "老板们", "甲方爸爸",
  // Species and generic pets. The repeated forms are how the records
  // say "the cat" without naming it (「你快看猫猫」); a big corpus card
  // for 猫猫 made it a person (D7).
  "猫", "狗", "猫咪", "小狗", "小猫", "狗子", "兔子", "仓鼠", "鸟", "鱼", "猪", "宠物",
  "猫猫", "狗狗", "咪咪", "喵喵", "兔兔", "鸟鸟", "鱼鱼", "鼠鼠", "汪星人", "喵星人",
  // Forms of address rather than names: in the records both people call
  // each other these, and a person card for "宝" gave the persona a
  // third person they address 227 times.
  "宝", "寶", "亲", "亲爱的", "宝贝们", "兄弟们", "姐妹们",
  // Relations rather than names.
  "妈", "爸", "妈妈", "爸爸", "父母", "家人", "亲戚", "老婆", "老公", "女朋友", "男朋友",
  "对象", "前任", "宝宝", "宝贝", "哥哥", "姐姐", "弟弟", "妹妹", "儿子", "女儿", "孩子",
  "外婆", "外公", "奶奶", "爷爷", "姥姥", "姥爷", "姑姑", "舅舅", "姨妈", "表哥", "表姐",
  "堂哥", "堂姐", "岳父", "岳母", "婆婆", "公公", "继母", "继父", "孙子", "孙女",
]);

/**
 * A relation that says the row is an animal, not a person (D7).
 *
 * The big corpus's people table listed the cat (「吨吨」「布丁」「煤球」)
 * as a third party. A pet is somebody the records mention, but the
 * people section is about the people in their life — a pet name in it
 * reads as a third person and the 20k artifacts lost precision to it.
 * The relation is the card's own words; a row the user confirmed stays
 * their decision.
 */
// i18n:allow-input — relation words read from the records, not copy.
const PET_RELATION = /(猫|狗|宠物|兔|仓鼠|鹦鹉|鸟|鱼|龟|咪|汪|喵|毛孩子|铲屎)/u;

export function isPetRelation(relation: string): boolean {
  return PET_RELATION.test(String(relation ?? ""));
}

/** Whether this row is a pet rather than a person. */
export function isPetPerson(person: Pick<Person, "relation">): boolean {
  return isPetRelation(person.relation);
}

// i18n:allow-input — particles and punctuation do not appear in a name.
const NOT_IN_A_NAME = /[。！？!?，,、；;：:\s的了呢吗吧啊呀哦嘛哈]/;

/** Whether this card claim is a name a person could be called by. */
export function isPersonName(value: string): boolean {
  const name = value.trim();
  if (!name) return false;
  if (name.length > PERSON_NAME_MAX) return false;
  if (NOT_A_PERSON.has(name)) return false;
  if (NOT_IN_A_NAME.test(name)) return false;
  /**
   * "我妈"/"我爸" stay: they are a specific person referred to by a
   * relation, which the prompt can use. The bare relation word ("妈")
   * is filtered above, and so is the bare pronoun ("我").
   */
  return true;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function toCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function toSide(value: unknown): PersonSide {
  return PERSON_SIDES.includes(value as PersonSide) ? (value as PersonSide) : "them";
}

function toEvidence(value: unknown): PersonEvidence[] {
  if (!Array.isArray(value)) return [];
  const out: PersonEvidence[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const snippet = toText(record.snippet);
    if (!snippet) continue;
    const at = toText(record.at);
    out.push(at ? { at, snippet } : { snippet });
  }
  return out;
}

function stampOf(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) return date.toISOString();
  const text = String(value).trim();
  return text || undefined;
}

function idFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return `auto-person-${Math.abs(hash).toString(36)}`;
}

export function peopleRejectedKey(name: string): string {
  return `people:${name}`;
}

/**
 * Strip the kinship / nickname prefixes the records use.
 *
 * "阿强" and "强" are the same person; "我妈" is not "妈妈" — the
 * second word is a relation, not a shorter form of the first.
 */
export function stripPersonPrefix(name: string): string {
  let next = name.trim();
  while (next.length > 1 && PREFIXES.some((prefix) => next.startsWith(prefix))) {
    next = next.slice(1);
  }
  return next;
}

export function namesMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return stripPersonPrefix(a) === b || stripPersonPrefix(b) === a;
}

export function normalizePeople(value: unknown): Person[] {
  if (!Array.isArray(value)) return [];
  const out: Person[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    const name = toText(record.name).slice(0, PERSON_NAME_MAX);
    if (!name || seen.has(name)) return;
    seen.add(name);
    const aliases = Array.isArray(record.aliases)
      ? [...new Set(record.aliases.map((alias) => toText(alias).slice(0, PERSON_NAME_MAX)).filter((alias) => alias && alias !== name))]
      : [];
    const source = record.source === "manual" ? "manual" : "auto";
    /**
     * An old table keeps the names the old extractor wrote.
     *
     * The filter only ran on new cards, so a persona distilled before
     * it still listed "我" or "老板" until it was distilled again — and
     * the editor read that stored table straight back. An automatic row
     * that is not a name is dropped on the way out; a row the user
     * confirmed is their decision and stays, even if it reads like a
     * role.
     */
    if (source === "auto" && !record.verified && !isPersonName(name)) return;
    const relation = toText(record.relation).slice(0, PERSON_RELATION_MAX);
    /**
     * A pet is not a person in this table (D7). The automatic row goes on
     * the way out — a table written before this filter, or the fold that
     * just produced it — while a row the user confirmed is their
     * decision. The prompt never lists a pet either (see mentionedPeople).
     */
    if (source === "auto" && !record.verified && isPetRelation(relation)) return;
    const person: Person = {
      id: toText(record.id) || `person-${index + 1}`,
      name,
      aliases,
      relation,
      side: toSide(record.side),
      mentions: toCount(record.mentions),
      evidence: toEvidence(record.evidence),
      source,
      verified: record.verified === true,
    };
    const lastMentionedAt = toText(record.lastMentionedAt);
    if (lastMentionedAt) person.lastMentionedAt = lastMentionedAt;
    out.push(person);
  });
  return out;
}

function payloadField(payload: unknown, key: string): string {
  if (!payload || typeof payload !== "object") return "";
  return toText((payload as Record<string, unknown>)[key]);
}

function modeOf(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best = "";
  let n = -1;
  for (const [value, count] of counts) {
    if (count > n || (count === n && value < best)) {
      best = value;
      n = count;
    }
  }
  return best;
}

function clusterNames(names: string[]): string[][] {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  const parent = unique.map((_, index) => index);
  const find = (index: number): number => {
    if (parent[index] === index) return index;
    parent[index] = find(parent[index]!);
    return parent[index]!;
  };
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      if (namesMatch(unique[i]!, unique[j]!)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, string[]>();
  unique.forEach((name, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(name);
    groups.set(root, list);
  });
  return [...groups.values()];
}

function mentionsName(text: string, name: string): boolean {
  return containsTerm(text, name);
}

function hitsFor(names: string[], rows: PersonRecordLine[]): PersonRecordLine[] {
  return rows.filter((row) => {
    const text = recordText(row);
    return names.some((name) => mentionsName(text, name));
  });
}

function evidenceFrom(hits: PersonRecordLine[], relation: string): PersonEvidence[] {
  const dated = hits
    .map((row) => ({
      at: stampOf(row.timestamp),
      snippet: recordText(row),
      time: row.timestamp ? new Date(row.timestamp).getTime() : Number.POSITIVE_INFINITY,
    }))
    .filter((row) => row.snippet);
  dated.sort((a, b) => a.time - b.time);
  if (!dated.length) return [];
  const earliest = dated[0]!;
  const rest = dated.slice(1);
  const withRelation = relation
    ? rest.filter((row) => row.snippet.includes(relation))
    : [];
  const picked = [earliest];
  const seen = new Set([earliest.snippet]);
  for (const row of [...withRelation, ...rest]) {
    if (picked.length >= 3) break;
    if (seen.has(row.snippet)) continue;
    seen.add(row.snippet);
    picked.push(row);
  }
  return picked.map((row) => (row.at ? { at: row.at, snippet: row.snippet } : { snippet: row.snippet }));
}

/**
 * Fold person-cards into one row per person, counted on the records.
 *
 * A name that appears twice is noise. Three times is a person they
 * actually talk about.
 */
function sideFromMentions(hits: PersonRecordLine[]): PersonSide {
  /**
   * Which side of the pair a person belongs to, read from who mentions
   * them: the user's own lines mean the user's side ("张姐" is the
   * user's boss), the persona's lines mean theirs ("老刘" is their
   * coworker), and a name both of them use is "both" (the cat). The
   * card's model-written side disagreed with the records often enough
   * that it is not used.
   */
  let user = 0;
  let assistant = 0;
  for (const row of hits) {
    if (row.role === "user") user += 1;
    else if (row.role === "assistant") assistant += 1;
  }
  const total = user + assistant;
  if (!total) return "both";
  if (user / total >= 0.3 && assistant / total >= 0.3) return "both";
  return user > assistant ? "me" : "them";
}

/**
 * The names the records were imported under.
 *
 * A private transcript names both sides of the pair on every line. Both
 * are people in the conversation, not people *around* it: a person card
 * for the user's own name ("唐悦") made the user a third party in their
 * own life, listed with a relation. The speaker labels are the only
 * place that says which names those are.
 */
function speakerLabels(rows: PersonRecordLine[]): Set<string> {
  const labels = new Set<string>();
  for (const row of rows) {
    const speaker = toText(row.speaker);
    if (speaker) labels.add(speaker.toLowerCase());
  }
  return labels;
}

/**
 * A doubled last character is how the records write the counterpart's
 * nickname: "念念" for 苏念, "悦悦" for 唐悦. A person card for it made
 * the user somebody the persona talks *about*, not to.
 */
export function isCounterpartNickname(name: string, counterpartNames: string[]): boolean {
  const trimmed = name.trim();
  if (trimmed.length !== 2 || trimmed[0] !== trimmed[1]) return false;
  const last = trimmed[0]!;
  return counterpartNames.some((full) => full.trim().length >= 2 && full.trim().endsWith(last));
}

export function aggregatePeople(
  cards: PersonCard[],
  rows: PersonRecordLine[],
  options?: {
    /** The two people a person table must not list as somebody else. */
    excludeNames?: string[];
  },
): Person[] {
  const excluded = new Set(
    (options?.excludeNames ?? [])
      .map((name) => String(name ?? "").trim().toLowerCase())
      .filter(Boolean),
  );
  for (const label of speakerLabels(rows)) excluded.add(label);
  const counterpartNames = rows
    .filter((row) => row.role === "user")
    .map((row) => toText(row.speaker))
    .filter(Boolean);
  const named = cards
    .map((card) => toText(card.claim).slice(0, PERSON_NAME_MAX))
    .filter(
      (name) =>
        Boolean(name) &&
        isPersonName(name) &&
        !excluded.has(name.toLowerCase()) &&
        !isCounterpartNickname(name, counterpartNames),
    );
  if (!named.length) return [];
  const clusters = clusterNames(named);
  const people: Person[] = [];
  for (const cluster of clusters) {
    const clusterCards = cards.filter((card) => cluster.includes(toText(card.claim)));
    const hits = hitsFor(cluster, rows);
    if (hits.length < PEOPLE_MIN_MENTIONS) continue;
    const mentionCounts = cluster.map((name) => ({
      name,
      n: hits.filter((row) => mentionsName(recordText(row), name)).length,
      // A prefixed form is the name they actually use ("阿强", not "强").
      fuller: cluster.some((other) => other !== name && stripPersonPrefix(name) === other) ? 1 : 0,
    }));
    mentionCounts.sort((a, b) => b.fuller - a.fuller || b.n - a.n || b.name.length - a.name.length || a.name.localeCompare(b.name));
    const display = mentionCounts[0]?.name ?? cluster[0]!;
    const aliases = cluster.filter((name) => name !== display);
    const relation = modeOf(
      clusterCards.map((card) => payloadField(card.payload, "relation")),
    ).slice(0, PERSON_RELATION_MAX);
    const side = sideFromMentions(hits);
    const last = hits
      .map((row) => stampOf(row.timestamp))
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1);
    const person: Person = {
      id: idFor(display),
      name: display,
      aliases,
      relation,
      side,
      mentions: hits.length,
      evidence: evidenceFrom(hits, relation),
      source: "auto",
      verified: false,
    };
    if (last) person.lastMentionedAt = last;
    people.push(person);
  }
  people.sort((a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name));
  return people;
}

function coversPerson(kept: Person, candidate: Person): boolean {
  const keptNames = [kept.name, ...kept.aliases];
  const candidateNames = [candidate.name, ...candidate.aliases];
  return candidateNames.some((name) => keptNames.some((keptName) => namesMatch(name, keptName)));
}

/**
 * Confirmed people survive a re-run. Rejected names stay gone.
 */
export function mergePeople(
  previous: unknown,
  mined: unknown,
  rejectedKeys: string[] = [],
): Person[] {
  const confirmed = normalizePeople(previous).filter((row) => row.verified);
  const rejected = new Set(rejectedKeys);
  const fresh = normalizePeople(mined).filter((row) => {
    if (confirmed.some((kept) => coversPerson(kept, row))) return false;
    if (rejected.has(peopleRejectedKey(row.name))) return false;
    if (row.aliases.some((alias) => rejected.has(peopleRejectedKey(alias)))) return false;
    return true;
  });
  return [...confirmed, ...fresh];
}

export function mentionedPeople(
  people: Person[],
  texts: string[],
  cap = PEOPLE_PROMPT_CAP,
): Person[] {
  const hits = people.filter((person) => {
    if (!person.verified) return false;
    // A pet is not a third person the persona can be told about (D7).
    if (isPetPerson(person)) return false;
    const names = [person.name, ...person.aliases];
    return texts.some((text) => names.some((name) => mentionsName(text, name)));
  });
  return hits.slice(0, cap);
}

export function renderPeopleSection(people: Person[], locale: Locale = "zh"): string {
  if (!people.length) return "";
  const lines = people.map((person) =>
    person.relation
      ? copy(locale, "prompt.peopleLine", { name: person.name, relation: person.relation })
      : person.name,
  );
  return [copy(locale, "prompt.peopleHeading"), ...lines].join("\n");
}

/**
 * Fold one person into another: the absorbed name becomes an alias.
 */
export function mergePersonEntries(people: Person[], fromId: string, intoId: string): Person[] {
  if (fromId === intoId) return people;
  const from = people.find((row) => row.id === fromId);
  const into = people.find((row) => row.id === intoId);
  if (!from || !into) return people;
  const aliases = [...new Set(
    [into.name, ...into.aliases, from.name, ...from.aliases].filter((name) => name && name !== into.name),
  )];
  const lastMentionedAt = [into.lastMentionedAt, from.lastMentionedAt]
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);
  const merged: Person = {
    ...into,
    aliases,
    relation: into.relation || from.relation,
    mentions: into.mentions + from.mentions,
    evidence: [...into.evidence, ...from.evidence].slice(0, 3),
    verified: into.verified || from.verified,
  };
  if (lastMentionedAt) merged.lastMentionedAt = lastMentionedAt;
  return people.filter((row) => row.id !== fromId).map((row) => (row.id === intoId ? merged : row));
}
