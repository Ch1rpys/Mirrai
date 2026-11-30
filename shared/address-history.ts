/**
 * How they called each other, counted from the records.
 *
 * A nickname field is one word, written once. People change what they
 * call someone — distant uses the full name, warm uses the diminutive —
 * and that change is in the lines, not in the form.
 */
import { isTextRecord } from "./records";
import { zonedDateKey } from "./timezone";
import {
  FINGERPRINT_STATES,
  type EmotionalState,
  type FingerprintRow,
} from "./style-fingerprint";

export type AddressDirection = "them_to_me" | "me_to_them";

export interface AddressEntry {
  form: string;
  direction: AddressDirection;
  total: number;
  byQuarter: Record<string, number>;
  /** Calendar months in the measuring timezone, `YYYY-MM`. Period picks use this. */
  byMonth?: Record<string, number>;
  /** Calendar days in the measuring timezone, `YYYY-MM-DD`. */
  byDay?: Record<string, number>;
  byState: Partial<Record<EmotionalState, number>>;
  firstAt?: string;
  lastAt?: string;
}

const VOCATIVE_MIN = 8;
const VOCATIVE_SHARE = 0.4;

const START_AFTER = new Set(["，", ",", "！", "!", "～", "~", "。", "？", "?", "…", "⋯"]);
const PUNCT_CLASS = "\\s。！？!?…⋯~～，,\\.";

// i18n:allow-input — family names matched on a bare reply, not shown as copy.
const SURNAMES = new Set(
  "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳唐罗薛伍余米贝姚孟顾尹江钟汪田樊胡凌霍虞万支柯管卢莫经房裘缪干解应宗丁宣邓郁单杭洪包诸左石崔吉龚程嵇邢裴陆荣翁荀羊惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍桑桂濮牛寿通边扈燕冀浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益".split(
    "",
  ),
);

// i18n:allow-input — laugh and backchannel sounds, not a repeated given name.
const NOT_NAME_REDUP = new Set([
  "哈",
  "呵",
  "嘿",
  "啊",
  "嗯",
  "哦",
  "呃",
  "呀",
  // Reduplicated common words that the tone-controlled corpus uses as
  // whole replies. 谢谢 is the one that reached the prompt: 林晚 writes
  // 「谢谢。」 as a line, and the miner read it as a name (B3.8).
  "谢",
  "拜",
  "慢",
  "刚",
  "常",
  "好",
  "看",
  "想",
  "聊",
  "说",
  "走",
  "试",
  "等",
  "天",
  "个",
  "稍",
  "再",
]);

// i18n:allow-input — short, common nickname openings such as 小明 / 阿树 / 老王.
// A bare line that starts with one of these is treated as a name; a bare
// "晚安" or "随便" has no such opening and stays out.
const NICKNAME_PREFIXES = new Set(["小", "阿", "老"]);

/**
 * The closed class of words that turns a following copy of itself into a
 * verb: 「想抱抱」「要亲亲」「来抱抱」. Chinese has no word boundaries, so
 * 抱抱 and 亲亲 are indistinguishable from a reduplicated name by shape
 * alone; what distinguishes them is that the record also uses them as
 * predicates (D11).
 *
 * The set is function words only — a desire/imperative marker. The
 * evidence needed is a share of the form's occurrences (ACTION_FRAME_SHARE
 * below), so a name that once follows 「想」 in the record is not lost.
 */
// i18n:allow-input — function words before a verb, not copy.
const ACTION_BEFORE = new Set(Array.from("想要得来去再会让多快先别"));
// i18n:allow-input — object pronouns after a verb, not copy.
const ACTION_AFTER = new Set(Array.from("你他她它"));

/** Share of a form's occurrences that must be verb frames to call it a verb. */
const ACTION_FRAME_SHARE = 0.15;
/** A share alone is noise on two occurrences. */
const ACTION_FRAME_MIN = 2;

/** How one occurrence of a candidate sits in a line. */
interface OccurrenceContext {
  before?: string;
  after?: string;
}

/** A person (or pet) the records mention, as the people table holds them. */
export interface AddressPerson {
  name: string;
  aliases?: string[];
  /**
   * The relation the people table wrote down — 「猫」「同事」「对方的上司」.
   *
   * A pet's name is not a way of addressing the user either (D11), so a
   * caller that has the relation should hand the whole row in rather than
   * a bare name.
   */
  relation?: string;
}

export function mineAddressForms(
  rows: FingerprintRow[],
  known: string[] = [],
  options?: {
    timeZone?: string | null;
    /**
     * Other people's names, which are not forms of address (B3.8).
     *
     * 「琪琪今天也在」 puts a name at the start of a line; the person
     * being talked about is not the person being talked to.
     */
    excludeForms?: string[];
    /**
     * The people table, structured (D11).
     *
     * Names go in the exclude set like `excludeForms`; the relation is
     * what tells the caller's story apart (a 「双方的猫」 row is why 吨吨
     * must not become a way of calling the user). A form that the
     * nickname/user name/persona name already claims stays an address
     * form even when a pet happens to carry the same word.
     */
    people?: AddressPerson[];
  },
): AddressEntry[] {
  const knownSet = new Set(known.map((form) => form.trim()).filter(Boolean));
  const excludeSet = new Set(
    (options?.excludeForms ?? [])
      .map((form) => form.trim())
      .filter((form) => form.length > 0 && !knownSet.has(form)),
  );
  for (const person of options?.people ?? []) {
    for (const form of [person.name, ...(person.aliases ?? [])]) {
      const trimmed = String(form ?? "").trim();
      if (trimmed && !knownSet.has(trimmed)) excludeSet.add(trimmed);
    }
  }
  const timeZone = options?.timeZone ?? null;
  const them = collectDirection(
    rows.filter((row) => row.role === "assistant" && isTextRecord(row)),
    "them_to_me",
    knownSet,
    timeZone,
    excludeSet,
  );
  const me = collectDirection(
    rows.filter((row) => row.role === "user" && isTextRecord(row)),
    "me_to_them",
    knownSet,
    timeZone,
    excludeSet,
  );
  return [...them, ...me];
}

export function normalizeAddressHistory(value: unknown): AddressEntry[] {
  if (!Array.isArray(value)) return [];
  const out: AddressEntry[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const form = typeof (row as { form?: unknown }).form === "string"
      ? (row as { form: string }).form.trim()
      : "";
    const direction = (row as { direction?: unknown }).direction;
    if (!form || (direction !== "them_to_me" && direction !== "me_to_them")) continue;
    const total = typeof (row as { total?: unknown }).total === "number" ? (row as { total: number }).total : 0;
    const byQuarter = quarterMap((row as { byQuarter?: unknown }).byQuarter);
    const byMonth = quarterMap((row as { byMonth?: unknown }).byMonth);
    const byDay = quarterMap((row as { byDay?: unknown }).byDay);
    const byState = stateMap((row as { byState?: unknown }).byState);
    const firstAt = isoOf((row as { firstAt?: unknown }).firstAt);
    const lastAt = isoOf((row as { lastAt?: unknown }).lastAt);
    out.push({
      form,
      direction,
      total,
      byQuarter,
      ...(Object.keys(byMonth).length > 0 ? { byMonth } : {}),
      ...(Object.keys(byDay).length > 0 ? { byDay } : {}),
      byState,
      ...(firstAt ? { firstAt } : {}),
      ...(lastAt ? { lastAt } : {}),
    });
  }
  return out;
}

export function pickThemToMeAddress(
  history: AddressEntry[],
  options: { period?: { from?: string; to?: string } | null } = {},
): string | null {
  const them = history.filter((entry) => entry.direction === "them_to_me");
  if (them.length === 0) return null;
  const period = options.period;
  const from = period?.from ? Date.parse(period.from) : Number.NaN;
  const to = period?.to ? Date.parse(period.to) : Number.NaN;
  if (Number.isFinite(from) && Number.isFinite(to)) {
    const fromDay = dayKeyOf(period?.from);
    const toDay = dayKeyOf(period?.to);
    return bestForm(them, (entry) => {
      if (entry.byDay && fromDay && toDay) return sumDays(entry.byDay, fromDay, toDay);
      if (entry.byMonth && Object.keys(entry.byMonth).length > 0) {
        return sumMonths(entry.byMonth, from, to);
      }
      return sumOverlapping(entry.byQuarter, from, to);
    });
  }
  const latest = latestQuarter(them);
  if (!latest) return bestForm(them, (entry) => entry.total);
  return bestForm(them, (entry) => entry.byQuarter[latest] ?? 0);
}

function collectDirection(
  rows: FingerprintRow[],
  direction: AddressDirection,
  known: Set<string>,
  timeZone: string | null,
  exclude: Set<string> = new Set(),
): AddressEntry[] {
  const vocative = new Map<string, Stats>();
  const total = new Map<string, number>();
  const candidates = new Set<string>(known);

  for (const row of rows) {
    const text = String(row.content ?? "").trim();
    if (!text) continue;
    for (const form of vocativesIn(text, known)) {
      if (exclude.has(form)) continue;
      candidates.add(form);
      bumpVocative(vocative, form, row, timeZone);
    }
  }
  /**
   * How each occurrence of a candidate sits in its line.
   *
   * Only the forms the data read, and only the ones that are not already
   * known — those are the ones the non-address filters below may drop.
   * A known form is the nickname / user name / persona name: it is an
   * address form whatever else the record uses it for.
   */
  const contexts = new Map<string, OccurrenceContext[]>();
  for (const row of rows) {
    const text = String(row.content ?? "").trim();
    if (!text) continue;
    for (const form of candidates) {
      const found = occurrencesIn(text, form);
      if (found.length === 0) continue;
      total.set(form, (total.get(form) ?? 0) + found.length);
      if (known.has(form)) continue;
      const list = contexts.get(form) ?? [];
      list.push(...found);
      contexts.set(form, list);
    }
  }

  const out: AddressEntry[] = [];
  for (const form of candidates) {
    const stats = vocative.get(form);
    const all = total.get(form) ?? 0;
    if (!stats || all < 1) continue;
    if (stats.count < VOCATIVE_MIN) continue;
    if (stats.count / all < VOCATIVE_SHARE) continue;
    /**
     * A token that opens a line is not automatically a term of address
     * (D11): 吨吨 is a cat, 抱抱/亲亲 are what they do, 行行 is the echo
     * of 行行行. The record itself says so — see `isNonAddressForm`.
     */
    if (!known.has(form) && isNonAddressForm(form, contexts.get(form) ?? [])) continue;
    out.push({
      form,
      direction,
      total: stats.count,
      byQuarter: stats.byQuarter,
      byMonth: stats.byMonth,
      byDay: stats.byDay,
      byState: stats.byState,
      ...(stats.firstAt ? { firstAt: stats.firstAt } : {}),
      ...(stats.lastAt ? { lastAt: stats.lastAt } : {}),
    });
  }
  return out.sort((a, b) => b.total - a.total || a.form.localeCompare(b.form));
}

/**
 * Every occurrence of a form in a line, with the characters around it.
 *
 * Overlapping occurrences count: 「行行行」 holds 行行 twice, which is
 * exactly the evidence that the pair is a fragment of the run.
 */
function occurrencesIn(text: string, form: string): OccurrenceContext[] {
  if (!form) return [];
  const out: OccurrenceContext[] = [];
  for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
    const before = at > 0 ? Array.from(text.slice(0, at)).at(-1) : undefined;
    const end = at + form.length;
    const after = end < text.length ? Array.from(text.slice(end)).at(0) : undefined;
    out.push({ before, after });
  }
  return out;
}

/**
 * Whether a mined form is not an address form at all (D11).
 *
 * Two data-driven cases, both read from how the record uses the token:
 *
 * 1. **A repeated-word fragment.** 「行行行，知道了」 is one long 行 run;
 *    the miner's glued-name rule takes its first two characters as a
 *    reduplicated name. When *every* occurrence touches another copy of
 *    the same character, the pair only exists inside the longer run and
 *    is a fragment, not a word. 树树/吨吨 stand alone somewhere and stay.
 * 2. **A verb.** 抱抱 and 亲亲 have the shape of a reduplicated name, and
 *    whole-line 「抱抱」 / 「抱抱！还亲了一口」 looks exactly like a
 *    vocative. What gives them away is that the same record also uses
 *    them as predicates — 「想抱抱你」「要亲亲」 — a closed class of
 *    function words around the form. A name can appear after 「想」 once;
 *    it does not spend a sixth of its occurrences there.
 */
function isNonAddressForm(form: string, occurrences: OccurrenceContext[]): boolean {
  if (occurrences.length === 0) return false;
  const chars = Array.from(form);
  if (chars.length === 2 && chars[0] === chars[1]) {
    const char = chars[0]!;
    const onlyInsideRun = occurrences.every(
      (occurrence) => occurrence.before === char || occurrence.after === char,
    );
    if (onlyInsideRun) return true;
  }
  let frames = 0;
  for (const occurrence of occurrences) {
    if (occurrence.before && ACTION_BEFORE.has(occurrence.before)) frames += 1;
    if (occurrence.after && ACTION_AFTER.has(occurrence.after)) frames += 1;
  }
  return frames >= ACTION_FRAME_MIN && frames / occurrences.length >= ACTION_FRAME_SHARE;
}

interface Stats {
  count: number;
  byQuarter: Record<string, number>;
  byMonth: Record<string, number>;
  byDay: Record<string, number>;
  byState: Partial<Record<EmotionalState, number>>;
  firstAt?: string;
  lastAt?: string;
}

function bumpVocative(
  map: Map<string, Stats>,
  form: string,
  row: FingerprintRow,
  timeZone: string | null,
): void {
  const current = map.get(form) ?? { count: 0, byQuarter: {}, byMonth: {}, byDay: {}, byState: {} };
  current.count += 1;
  const at = asDate(row.timestamp);
  if (at) {
    const key = quarterKey(at, timeZone);
    current.byQuarter[key] = (current.byQuarter[key] ?? 0) + 1;
    const month = monthKey(at, timeZone);
    current.byMonth[month] = (current.byMonth[month] ?? 0) + 1;
    const day = zonedDateKey(at, timeZone);
    current.byDay[day] = (current.byDay[day] ?? 0) + 1;
    const iso = at.toISOString();
    if (!current.firstAt || iso < current.firstAt) current.firstAt = iso;
    if (!current.lastAt || iso > current.lastAt) current.lastAt = iso;
  }
  if (typeof row.emotion === "string" && (FINGERPRINT_STATES as readonly string[]).includes(row.emotion)) {
    const state = row.emotion as EmotionalState;
    current.byState[state] = (current.byState[state] ?? 0) + 1;
  }
  map.set(form, current);
}

function vocativesIn(text: string, known: Set<string>): string[] {
  const trimmed = text.trim();
  const chars = Array.from(trimmed);
  const found = new Set<string>();
  const bare = isBareReply(trimmed);
  // "树树在吗" has no comma. A repeated given name glued to the next
  // word is still a name. A whole-line "哈哈" is not.
  if (!bare && chars.length > 2 && isNameReduplication(chars.slice(0, 2).join(""))) {
    /**
     * 「树树在吗」 has no comma, but it is still talking to the person.
     *
     * A name that starts the line is only an address when it is the
     * person being talked to; the caller excludes the names of people
     * the record talks about (B3.8).
     */
    found.add(chars.slice(0, 2).join(""));
  }
  for (let n = 1; n <= 4 && n <= chars.length; n++) {
    const token = chars.slice(0, n).join("");
    const next = chars[n];
    if (!isVocativeToken(token)) continue;
    /**
     * A short Chinese run followed by a space is not a name by itself.
     *
     * 「要得 我到了」 and 「你胃不好 少吃点辣」 are two common openings in
     * the tone-controlled corpus; the miner counted them as vocatives and
     * the nickname line became 「称呼对方：要得」 (B3.8). A form of address
     * has to be a known term or look like a name; the rest of the line is
     * speech.
     */
    if (!looksLikeAddress(token, known)) continue;
    if (next !== undefined && !(START_AFTER.has(next) || /\s/.test(next))) continue;
    if (bare && !keepBare(token, known)) continue;
    found.add(token);
  }
  for (let n = 1; n <= 4 && n < chars.length; n++) {
    const token = chars.slice(chars.length - n).join("");
    const before = chars[chars.length - n - 1]!;
    if (!isVocativeToken(token) || !(before === "," || before === "，" || /\s/.test(before))) continue;
    // The same rule for a token at the end of the line: a known address
    // term or a name, never a clause that happens to follow a space.
    if (!looksLikeAddress(token, known)) continue;
    if (bare && !keepBare(token, known)) continue;
    found.add(token);
  }
  for (const form of known) {
    if (!form || !trimmed.startsWith(form)) continue;
    if (bare && !keepBare(form, known)) continue;
    found.add(form);
  }
  return [...found];
}

/**
 * A short reply standing alone: "晚安", "哦。", "随便。".
 * "树树在吗" is not one — the name is glued to another word.
 */
function isBareReply(text: string): boolean {
  const core = text.replace(new RegExp(`[${PUNCT_CLASS}]`, "gu"), "");
  const chars = Array.from(core);
  if (chars.length < 1 || chars.length > 4 || !isVocativeToken(core)) return false;
  if (chars.length > 2 && isNameReduplication(chars.slice(0, 2).join(""))) return false;
  const edged = text.replace(new RegExp(`^[${PUNCT_CLASS}]+|[${PUNCT_CLASS}]+$`, "gu"), "");
  return edged === core;
}

/**
 * Whether a token can be a form of address at all.
 *
 * A known term (the nickname, the two names, the address-word list)
 * always can. A name read from the line has to look like one: two
 * characters opening with 阿/小/老 or a surname, or a reduplication such
 * as 树树. Anything longer is speech unless it is already known — the
 * corpus's 「要得」「莫得事」「你胃不好」 all start sentences and none of
 * them is a name (B3.8).
 */
function looksLikeAddress(token: string, known: Set<string>): boolean {
  if (known.has(token)) return true;
  const chars = Array.from(token);
  if (chars.length !== 2) return false;
  /**
   * A reduplicated pair is a name only when it is not a common word
   * (树树 yes, 谢谢 no). The surname branch must not resurrect it: 谢谢
   * starts with the surname 谢, and 刚刚 with 刚 — neither is a name.
   */
  if (chars[0] === chars[1]) return isNameReduplication(token);
  return NICKNAME_PREFIXES.has(chars[0]!) || SURNAMES.has(chars[0]!);
}

function keepBare(token: string, known: Set<string>): boolean {
  return looksLikeAddress(token, known);
}

function isNameLike(token: string): boolean {
  const chars = Array.from(token);
  if (!isVocativeToken(token) || chars.length < 2 || chars.length > 3) return false;
  if (isNameReduplication(token)) return true;
  if (NICKNAME_PREFIXES.has(chars[0]!)) return true;
  return SURNAMES.has(chars[0]!);
}

function isNameReduplication(token: string): boolean {
  const chars = Array.from(token);
  if (chars.length !== 2 || chars[0] !== chars[1]) return false;
  if (NOT_NAME_REDUP.has(chars[0]!)) return false;
  return isVocativeToken(token);
}

function isVocativeToken(token: string): boolean {
  const chars = Array.from(token);
  if (chars.length < 1 || chars.length > 4) return false;
  return chars.every((char) => /[\u4e00-\u9fffA-Za-z]/.test(char));
}

function countOccurrences(text: string, form: string): number {
  if (!form) return 0;
  let n = 0;
  let from = 0;
  while (from <= text.length - form.length) {
    const at = text.indexOf(form, from);
    if (at < 0) break;
    n += 1;
    from = at + form.length;
  }
  return n;
}

function asDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function calendarParts(at: Date, timeZone: string | null): { year: number; month: number } {
  if (!timeZone) {
    return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1 };
  }
  const day = zonedDateKey(at, timeZone);
  const [year, month] = day.split("-").map((part) => Number(part));
  if (!year || !month) return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1 };
  return { year, month };
}

function quarterKey(at: Date, timeZone: string | null): string {
  const { year, month } = calendarParts(at, timeZone);
  const quarter = Math.floor((month - 1) / 3) + 1;
  return `${year}Q${quarter}`;
}

function monthKey(at: Date, timeZone: string | null): string {
  const { year, month } = calendarParts(at, timeZone);
  return `${year}-${String(month).padStart(2, "0")}`;
}

function latestQuarter(entries: AddressEntry[]): string | null {
  let latest: string | null = null;
  for (const entry of entries) {
    for (const [key, count] of Object.entries(entry.byQuarter)) {
      if (count < 1) continue;
      if (!latest || key > latest) latest = key;
    }
  }
  return latest;
}

function quarterBounds(key: string): { from: number; to: number } | null {
  const match = /^(\d{4})Q([1-4])$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const quarter = Number(match[2]);
  const month = (quarter - 1) * 3;
  return { from: Date.UTC(year, month, 1), to: Date.UTC(year, month + 3, 1) };
}

function sumOverlapping(byQuarter: Record<string, number>, from: number, to: number): number {
  let n = 0;
  for (const [key, count] of Object.entries(byQuarter)) {
    const bounds = quarterBounds(key);
    if (!bounds) continue;
    if (bounds.from < to && bounds.to > from) n += count;
  }
  return n;
}

function monthBounds(key: string): { from: number; to: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  if (month < 0 || month > 11) return null;
  return { from: Date.UTC(year, month, 1), to: Date.UTC(year, month + 1, 1) };
}

function sumMonths(byMonth: Record<string, number>, from: number, to: number): number {
  let n = 0;
  for (const [key, count] of Object.entries(byMonth)) {
    const bounds = monthBounds(key);
    if (!bounds) continue;
    if (bounds.from < to && bounds.to > from) n += count;
  }
  return n;
}

/** `YYYY-MM-DD` from a period bound; date-only values keep their own day. */
function dayKeyOf(value: string | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (match) return match[1] ?? null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function sumDays(byDay: Record<string, number>, from: string, to: string): number {
  let n = 0;
  for (const [key, count] of Object.entries(byDay)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    if (key >= from && key <= to) n += count;
  }
  return n;
}

function bestForm(entries: AddressEntry[], score: (entry: AddressEntry) => number): string | null {
  const ranked = entries
    .map((entry) => ({ form: entry.form, n: score(entry) }))
    .filter((row) => row.n > 0)
    .sort((a, b) => b.n - a.n || a.form.localeCompare(b.form));
  return ranked[0]?.form ?? null;
}

function quarterMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(value as Record<string, unknown>)) {
    if (typeof count === "number" && Number.isFinite(count) && count > 0) out[key] = count;
  }
  return out;
}

function stateMap(value: unknown): Partial<Record<EmotionalState, number>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Partial<Record<EmotionalState, number>> = {};
  for (const state of FINGERPRINT_STATES) {
    const count = (value as Record<string, unknown>)[state];
    if (typeof count === "number" && Number.isFinite(count) && count > 0) out[state] = count;
  }
  return out;
}

function isoOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
