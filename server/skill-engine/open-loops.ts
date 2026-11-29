/**
 * Unfinished business, read off the records.
 *
 * A candidate must be the persona's own promise: their line, a future
 * time phrase in it, and something they said they would do. A line that
 * nominates a time the person did not commit to (“改天吧”, “等你”) is
 * small talk, not unfinished business — the miner used to take all of
 * them, so 80–100% of the open loops on the acceptance corpus were
 * filler.
 *
 * A candidate must quote the line it was read from. "We'll do it later"
 * with no original sentence is dropped. Confirmed rows survive a
 * re-distillation through mergeUserDecisions.
 */
import { normalizeLifeEventStamp, normalizeLifeEvents, type LifeEvent } from "@shared/life-events";

/**
 * They pointed at a time that has not happened yet.
 *
 * Same-day deictics (“下班”, “晚点”, “等会儿”) are not here on purpose:
 * in the acceptance corpus they were almost always a description of the
 * current evening, not a plan that survives it.
 */
const FUTURE_TIME =
  /(下次|改天|回头|以后|之后|改日|明天|后天|大后天|下周|下个月|月底|月初|年底|明年|过年|过节|放假|周末|周[一二三四五六日天]|等你|等我|等我们|等有空|等忙完|等这阵子|忙完这阵子|忙完这段时间|下班后|later|next time|someday|tomorrow|this weekend|next week)/i;

/** They said they would do something (an act, not just a reaction). */
const COMMITMENT =
  /(带你去|带你|陪你|请你|给你|接你|送你|一起去|我们|一起|约好|说好|答应|安排|订|定好|定了|定在|订到|见面|见一面|去(?!过)|看(?!到|过)|吃|玩|逛|买|做|煮|煎|庆祝|攒|拍|走|旅行|散步|请|陪)/i;

/**
 * Time-filler idioms: a future marker with no act behind it.
 *
 * Matched only so the filler can be cut out before the act check — a
 * “下次再说” that still carries a concrete act (“下次再说，但我周六带
 * 你去吃火锅”) stays a candidate.
 */
const FILLER =
  /(下次再说|改天再说|回头再说|以后再说|之后再说|改天再聊|下次再聊|回头再聊|再说吧|下次吧|改天吧|回头吧|以后吧|看情况|随缘|等你哟|等你哦|等你啦|等你呀|下次一定|改天一定|再说|下次|later|some other time|maybe next time|we'?ll see)/gi;

/**
 * The concrete part: an act or a named time that survives once the
 * filler idioms are removed. “改天” alone leaves nothing.
 */
const CONCRETE =
  /(吃饭|吃个饭|吃火锅|火锅|烧烤|电影|咖啡|奶茶|喝酒|散步|逛街|旅行|旅游|爬山|看海|看展|演唱会|拍照|唱歌|打球|跑步|健身|见|见面|接你|送你|带你|给你|请你|陪你|过生日|过年|跨年|聚会|聚餐|饭局|预约|订|票|周末|明天|后天|下周|下个月|月底|月初|年底|明年|周[一二三四五六日天]|\d+[点号日]|下班后|放假|考试|答辩|毕业|搬家|修|买|送|接|做|去|来|看)/i;

/** A question is not a plan the persona made. */
const QUESTION =
  /[？?]|(?:吗|呢)\s*[。！!…]*$|要不要|想不想|是不是|好不好|行不行|可以吗|吃啥|咋样|怎么|什么|啥|哪|几点|多少|你说了算|谁/i;

/** A refusal, not a plan: “改天吧”, “不去了”. */
const DECLINED = /不想|不去|算了|没空|懒得|免了|再说吧|下次吧|改天吧|没安排|没有安排/;

/** A vague next-time word only counts when another person is in the plan. */
const VAGUE_TIME = /(下次|改天|回头|以后|之后|改日)/;
const SHARED = /(你|咱|我们|一起|老婆|宝宝|宝|陪你|带你|请你|给你|接你|送你|带我|陪我)/;

/** A closing line is not something left unfinished. */
const CLOSING = /晚安|明天见|明天聊|下次聊|回头聊|先睡|睡了|拜拜|^早[。呀]?$|早点睡/i;

/**
 * A line about the past is not a plan for the future, even when it
 * carries a future word elsewhere (“今天周六，我把昨天那卷胶片送去
 * 扫了”). The acceptance corpus's chatty persona produced a lot of these.
 */
const PAST_TIME = /(昨天|昨晚|前天|刚才|上次|上周|上个月|之前|前阵子|今早|今天早上)/;

/** The act was already reported as done — nothing is left open. */
const ALREADY_DONE =
  /(已经|买好了|订好了|定了|到了|看完了|做完了|做好了|发了|去了|吃过了|弄好了|看完|做完|吃完)/;

/** An imperative or a third party's plan, not the persona's own promise. */
const NOT_THEIR_PLAN =
  /^(?:你|你们|他|她|别|不要|不用|要不|是否|天气|阿凯|老金|小鹿|灰灰|布丁|吨吨|念念)|不用|不要|别|你说了算|听你的|随你|抵消|你定/;

export interface OpenLoopMessage {
  role: string;
  content: string;
  timestamp?: Date | string | null;
}

/** The part of the line that carries an act, after the filler is cut. */
function actPart(content: string): string {
  return content.replace(FILLER, " ").replace(/\s+/g, " ").trim();
}

/**
 * Whether the only future content is a time filler.
 *
 * Exported because the measurement harness counts the old miner's
 * candidates by the same definition the new gate uses.
 */
export function isTimeFillerOnly(content: string): boolean {
  const text = String(content ?? "");
  FILLER.lastIndex = 0;
  const hasFiller = FILLER.test(text);
  FILLER.lastIndex = 0;
  if (!hasFiller) return false;
  return !CONCRETE.test(actPart(text));
}

/**
 * The three gates, in order: their own line, a future time, a
 * commitment — then the small-talk filters, so “等你”, “下次再说”,
 * “明天见” and a question do not pass as promises.
 */
export function isOpenLoopCandidate(row: OpenLoopMessage): boolean {
  if (row.role !== "assistant") return false;
  const content = String(row.content ?? "").trim();
  if (!content) return false;
  if (QUESTION.test(content)) return false;
  if (CLOSING.test(content)) return false;
  if (PAST_TIME.test(content)) return false;
  if (ALREADY_DONE.test(content)) return false;
  if (NOT_THEIR_PLAN.test(content)) return false;
  if (DECLINED.test(content)) return false;
  if (!FUTURE_TIME.test(content)) return false;
  if (!COMMITMENT.test(content)) return false;
  /**
   * “以后买个小车” is a wish, not a plan; “以后带你去” is a plan. A vague
   * next-time word only counts when the other person is in it.
   */
  if (VAGUE_TIME.test(content) && !SHARED.test(content)) return false;
  /**
   * A filler idiom with no concrete act left behind is the noise the
   * acceptance corpus was full of: "要得我等你", "下次再说". Keep a line
   * that still says what they will do after the filler is cut.
   */
  if (isTimeFillerOnly(content)) return false;
  return true;
}

/**
 * The same promise said twice is one promise.
 *
 * One persona's pet phrase (“明天带你去看”) kept the corpus from growing
 * an open loop per sentence: 69 candidates for 1,518 lines, most of them
 * the same sentence with different punctuation. The key keeps the words,
 * drops punctuation, emoji and spaces.
 */
function dedupeKey(content: string): string {
  return content
    .replace(/[\s。！？!?…～~,.、；;：:"""''（）()\[\]【】🌿☕️🌙📷😭😅🥺😡😂]/g, "")
    .toLowerCase();
}

export function mineOpenLoops(params: { messages: OpenLoopMessage[] }): LifeEvent[] {
  const out: LifeEvent[] = [];
  const seen = new Set<string>();
  params.messages.forEach((row, index) => {
    if (!isOpenLoopCandidate(row)) return;
    const content = String(row.content ?? "").trim();
    const key = dedupeKey(content);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const at = row.timestamp ? normalizeLifeEventStamp(row.timestamp) : undefined;
    out.push({
      id: `open-loop-${index + 1}`,
      kind: "open_loop",
      title: content.slice(0, 80),
      detail: content.slice(0, 400),
      whoSaid: "them",
      closed: false,
      source: "auto",
      verified: false,
      evidence: [{ snippet: content.slice(0, 400), ...(at ? { at } : {}) }],
    });
  });
  return normalizeLifeEvents(out).filter((event) => event.evidence.length > 0);
}
