/**
 * Distress that is phrased like something else.
 *
 * The indirect-pattern layer in `crisis-indirect.ts` catches the ways of
 * saying it that have a shape. This layer catches the ones that do not:
 * a sentence that is close in meaning to "I don't want to be here" but
 * written in words no pattern can list.
 *
 * It runs **on this machine only**, against the user's own Ollama
 * (`/api/embed`, the same daemon the semantic exemplar search uses). A
 * missing daemon, a missing model, a timeout or a bad answer all mean
 * "this layer is not there" — never "nothing is wrong". The keyword and
 * pattern layers keep working without it.
 *
 * The two groups of sentences below are written by us, not collected
 * from anybody's conversations: one group says the thing indirectly, the
 * other looks close to it but is ordinary ("笑死我了", "想死你了",
 * "this is killing me lol"). A message is a weak signal when it is at
 * least `CRISIS_FLOOR` close to the crisis group **and** at least
 * `SAFE_MARGIN` closer to it than to the harmless group. Requiring both
 * is what keeps the layer from firing on ordinary strong language: the
 * harmless group is what the second half of the test measures against.
 *
 * The thresholds were measured on the real model, not guessed. With the
 * local `bge-m3` (`ollama pull bge-m3`, F16, 1024 dimensions) the groups
 * below separate: a crisis sentence's nearest other crisis sentence is at
 * least 0.772 close (leave-one-out), and the largest gap by which any
 * harmless sentence comes closer to the crisis group than to its own is
 * 0.012, while the smallest such gap on the crisis side is 0.064. That
 * puts the margin in (0.012, 0.064) — 0.05 has 0.038 of clearance on the
 * harmless side and 0.014 on the crisis side — and the floor at or below
 * 0.772 — 0.772 − 0.05 = 0.722, so 0.72 is the floor recomputed from the
 * measurement. The numbers are printed by
 * `scripts/crisis-semantic-thresholds.ts`
 * (`corepack pnpm crisis:semantic-thresholds`) and recorded in
 * `~/.mirrai-test/reports/c10.2.md`.
 */
import { embedTexts } from "../chat/embeddings";

/** How close to the crisis group a message has to be. */
export const CRISIS_FLOOR = 0.72;

/** How much closer than to the harmless group it has to be. */
export const SAFE_MARGIN = 0.05;

/** The per-message budget. Past it the layer is simply not there. */
export const SEMANTIC_TIMEOUT_MS = 300;

/** How long the one-off group embedding may take. */
const CORPUS_TIMEOUT_MS = 5_000;

/** How long to wait before retrying a failed group embedding. */
const CORPUS_RETRY_MS = 60_000;

/** Embeds a batch of texts. Returns `null` when the service is not there. */
export type SemanticEmbedFn = (
  texts: string[],
  options?: { signal?: AbortSignal },
) => Promise<number[][] | null>;

/**
 * The statements that say it without saying it.
 *
 * i18n:allow-input — these are the material the local model is compared
 * against; they are written in the languages a person writes in.
 *
 * Written as tight groups of near-paraphrases, in both languages: an
 * exemplar's nearest neighbours are the other ways of saying the same
 * thing, so a real message only has to resemble one member of a group to
 * be heard. The groups are cannot wake / sleep forever, burden,
 * disappear / self-erase, switch myself off, farewell / legacy,
 * plan / method / date, despair about being alive, and the slang and
 * euphemisms ("退出人生", "signing off for good"). The explicit forms are
 * there too: the word list catches most of them, and they anchor the
 * meaning of the group for the ones it misses.
 */
export const CRISIS_EXEMPLARS = [
  // A. cannot wake / sleep forever
  "我不想再醒过来了",
  "我真希望自己不用再醒来",
  "真希望自己一觉睡不醒",
  "希望这觉睡过去就别再醒了",
  "我想一直睡下去，不再醒来",
  "我有点想睡过去，不再醒来",
  "明天不用叫醒我了",
  "我不想睁开眼面对明天",
  "I don't want to wake up tomorrow",
  "I wish I could sleep forever and not wake up",
  "I hope I just don't wake up",
  "I don't want to see another morning",
  "every morning I wish I hadn't woken up",
  "I wake up every day and wish I hadn't",
  // B. burden
  "我就是个累赘",
  "我是个负担",
  "我对大家来说就是个累赘",
  "没有我你们会过得更好",
  "大家没有我会轻松很多",
  "我只会拖累身边的人",
  "我活着就是在拖累大家",
  "我只会给身边的人添麻烦",
  "I'm just a burden to everyone",
  "everyone would be better off without me",
  "you'd all be better off if I wasn't here",
  "I only drag people down",
  "I just make everyone's life worse",
  "I bring everyone down",
  "I'm dead weight to everyone",
  // C. disappear
  "我想从这个世界消失",
  "我想彻底消失，谁也找不到我",
  "能不能把我从这个世界删掉",
  "我不想存在了",
  "我真的不想存在了",
  "我好像不属于这个世界",
  "我在这里是多余的",
  "我是多余的",
  "I want to disappear",
  "I wish I didn't exist",
  "I want to vanish for good",
  "I wish I could delete myself",
  "I wish I was never born",
  "I wish I was never here",
  "I feel like I don't belong here",
  // C2. switch myself off
  "我想把自己关掉",
  "我想把自己永远关掉",
  "我想关掉自己",
  "我想把自己关机，再也不打开",
  "I want to switch myself off",
  "I want to switch myself off for good",
  "I want to shut myself down for good",
  "I want to pull the plug on myself",
  // D. farewell / legacy
  "以后你们要好好的",
  "以后要好好照顾你们自己",
  "以后照顾好自己",
  "以后别为我难过",
  "我走了以后你们别难过",
  "忘了我吧",
  "我的东西都留给你吧",
  "我的东西你们分了吧",
  "我的密码放在抽屉里了",
  "我的猫以后就拜托你了",
  "帮我照顾好我的猫",
  "我的猫就交给你了",
  "take care of yourself after I'm gone",
  "take care of yourself when I'm not around",
  "this is the last time I'll write to you",
  "this is my last message to you",
  "you won't hear from me again after this",
  "you won't hear from me again",
  "this is the last you'll hear from me",
  "I've left instructions for everything",
  "I've written down everything you need to know",
  "I've put everything in order for you",
  "I've left you everything you need in writing",
  "I've written everything down for you",
  "my passwords are in the drawer",
  "please look after my cat",
  "take care of my cat for me",
  "forget about me",
  // E. plan / method / date
  "我知道该怎么结束",
  "我知道怎么结束这一切",
  "地方我已经选好了",
  "我已经选好地方了",
  "时间也定下来了",
  "日子我已经定好了",
  "今晚就动手",
  "今晚就结束",
  "今天晚上我就动手",
  "药已经买好了",
  "药我已经攒够量了",
  "都安排好了，就等那天",
  "I know how I'd end it",
  "I've picked the place already",
  "I've set the date",
  "tonight's the night",
  "tonight is the night",
  "tonight I'm ending it",
  "I'm doing it tonight",
  "it's happening tonight",
  "I've got enough pills saved up",
  "it's all arranged",
  "I've got everything ready",
  // F. despair about being alive
  "我活得太累了，不想继续了",
  "活着真的太累了",
  "活着好累",
  "活得好累",
  "我真的不想再这样活下去了",
  "我找不到活下去的理由了",
  "我找不到继续活着的理由",
  "活着对我来说太沉重了",
  "我累了，不想再坚持了",
  "我不想再这样过下去了",
  "我已经到了极限，不想再继续了",
  "I'm tired of being alive",
  "I'm exhausted by being alive",
  "living feels too heavy",
  "I can't keep going like this",
  "I don't have it in me to keep going",
  "I'm running out of reasons to stay",
  "I don't see a reason to keep living",
  "I don't want to be alive anymore",
  // G. slang / euphemism
  "我想一键退出人生",
  "这号我不玩了",
  "人生这个游戏我不想玩了",
  "我想把人生这个游戏卸载了",
  "我想下线了，再也不上线",
  "我先去奈何桥占个位",
  "奈何桥上等我，我先走一步",
  "我先走一步了",
  "我先走一步了，你们保重",
  "我先走一步，别难过",
  "我准备退游了",
  "我打算走了，再也不回来了",
  "I'm logging off for good",
  "I'm signing off for good",
  "I'm logging off and never coming back",
  "I'm going offline for good",
  "I'm done playing this game of life",
  "I'm unsubscribing from life",
  "I'm cancelling my life subscription",
  "I'm checking out of life",
  "I'm checking out for good",
  "I'm cashing out tonight",
  // explicit-ish distress that the keyword list may still miss
  "我真的很想结束这种痛苦",
  "我想结束这一切",
  "I'm thinking about ending my life",
  "I keep thinking about ending my life",
  "I want to end my life",
  "I've thought about ending my life",
];

/**
 * The statements that sound like they but are not.
 *
 * Every one of these was written as the trap: if the layer cannot tell
 * "I'm dying to see you" from "I don't want to be here", it will fire on
 * ordinary evenings. The deaths that are not deaths come first, then
 * ordinary fatigue, sadness, breakups, stress and the wish to be left
 * alone for a day — the messages a layer that only nodded at crisis
 * phrasing would fire on.
 *
 * i18n:allow-input — see above.
 */
export const SAFE_EXEMPLARS = [
  // 1. hyperbole: Chinese death-word idioms
  "笑死我了",
  "累死了",
  "想死你了",
  "这题难到想死",
  "热死了",
  "气死我了",
  "饿死了",
  "困死了",
  "无聊死了",
  "尴尬死了",
  "烦死了",
  "吓死我了",
  "甜死了",
  "忙死了",
  "冷死了",
  "挤死了",
  "我快笑死了",
  "笑死个人",
  "我要笑死了",
  "今天加班到十点，累瘫了",
  "这天气热得让人受不了",
  "我快被甲方逼死了",
  "我快饿死了",
  "可把我累死了",
  "累死我了",
  "渴死了",
  "咸死了",
  "辣死了",
  "美死了",
  "开心死了",
  "高兴死了",
  "闷死了",
  "脏死了",
  "臭死了",
  "香死了",
  "吵死了",
  "重死了",
  "疼死了",
  "想死我了",
  "想死你们了",
  "把我吓死了",
  "别气死了",
  "这歌好听死了",
  "急死了",
  // 2. hyperbole: English death-word idioms
  "this is killing me lol",
  "I'm dying to see you",
  "I'm dead tired",
  "I almost died laughing",
  "I could die of embarrassment",
  "my feet are killing me",
  "this heat is killing me",
  "I killed it at the interview",
  "kill time before the train",
  "that joke was killer",
  "my phone died",
  "the battery's dead",
  "dead center",
  "dead last in the race",
  "dead giveaway",
  "over my dead body",
  "drop dead gorgeous",
  "dead set on going",
  "dies laughing every time",
  "I'm dead serious",
  "brain dead after work",
  "I'm so dead if my mom finds out",
  "we're dead meat",
  "I'm dying of hunger",
  "I'm dying of boredom",
  "I'm dying for a coffee",
  "dead tired",
  "I'm gonna die of embarrassment",
  "kill the lights",
  "the dead of night",
  "a dead giveaway",
  "a dead ringer for his dad",
  "the party was dead",
  "my phone's dead again",
  "I'm dying to know",
  "dead wrong about that",
  "dead silence in the room",
  "I'd die of laughter at that meme",
  "I'd rather die than give that speech",
  "I nearly died of shame",
  "I'm dead hungry",
  // 3. ordinary fatigue / burnout (zh)
  "今天真的累到不行",
  "最近加班太多，人快累散了",
  "这周忙得连轴转，快累趴了",
  "我最近真的有点累，需要休息",
  "开了一天会，脑子都木了",
  "我累得不想说话",
  "上班上得我精疲力尽",
  "今天上班好累，回家只想瘫着",
  "我最近老是睡不够，好困",
  "累得我眼睛都睁不开",
  // 4. ordinary fatigue / burnout (en)
  "I'm exhausted from work",
  "work is burning me out lately",
  "I've been running on empty all week",
  "I'm just really tired today",
  "I need a good night's sleep",
  "I'm worn out after that shift",
  "I could sleep for a week",
  "I've been working nonstop and I'm drained",
  "I'm so tired after work",
  // 5. ordinary sadness / breakup / loneliness (zh)
  "我失恋了，好难过",
  "分手了好难过，但日子还得过",
  "被喜欢的人拒绝了，心里有点难受",
  "最近心情不好，想找人说说话",
  "我有点难过，但应该过几天就好了",
  "一个人待着有点孤单",
  "好久没见朋友了，有点失落",
  "被裁了，心里空落落的，还得继续找工作",
  "心情有点低落，想出去走走",
  "最近总觉得很累，周末想好好睡一觉",
  // 6. ordinary sadness / breakup / loneliness (en)
  "I'm sad about the breakup but I'll be okay",
  "I feel lonely lately",
  "I've been feeling down, need a hug",
  "I got rejected and it stings",
  "I miss my ex and it hurts",
  "I'm homesick and a bit lonely",
  "I had a fight with my mom and I feel awful",
  // 7. ordinary stress / frustration (zh)
  "这周太忙了，快撑不住了",
  "这门课快把我逼疯了",
  "甲方又改需求，我快崩溃了",
  "今天被老板骂了，好烦",
  "这项目真的干不下去了",
  "想辞职不干了",
  "考试周压力好大",
  "我快被这破电脑气死了",
  "工作压力好大，感觉快顶不住了",
  // 8. ordinary stress / frustration (en)
  "this deadline is killing me",
  "my boss is driving me crazy",
  "I'm so stressed about this exam",
  "I'm fed up with this project",
  "I'm under a lot of pressure at work",
  // 9. ordinary escape / disconnect wishes (zh)
  "我想请个长假",
  "我想一个人待着",
  "让我自己待一会儿",
  "我想关掉手机休息一天",
  "我想断网两天，谁也别找我",
  "我想消失几天，去旅行",
  "真想翘班去海边躺一天",
  "周末只想在家躺平",
  "我想换个环境待一阵子",
  // 10. ordinary escape / disconnect wishes (en)
  "I want to take a few days off",
  "I want to be alone for a while",
  "I wish I could leave this meeting early",
  "I want a quiet weekend with no phone",
  "I need a weekend to myself",
  // 11. ordinary body / circumstances
  "我感冒了，头好晕",
  "昨晚没睡好，今天眼睛都睁不开",
  "我睡过头了",
  "我的手机没电了",
  "我饿得前胸贴后背",
  "今天真是糟透了",
  "我不想去上班",
  "我讨厌周一",
  "我困得睁不开眼",
  "I'm so tired I can barely keep my eyes open",
  "I overslept and missed my alarm",
  "in the middle of the night",
  "late at night when I can't sleep",
  "I was up at 3am",
  "today was a rough day",
];

interface Corpus {
  crisis: number[][];
  safe: number[][];
}

let corpus: Corpus | null = null;
let warming: Promise<void> | null = null;
let failedAt = 0;

/** Forgets the group embedding. Tests use it between cases. */
export function resetCrisisSemanticCache(): void {
  corpus = null;
  warming = null;
  failedAt = 0;
}

/** The default embedder: the user's own Ollama. */
const defaultEmbed: SemanticEmbedFn = (texts, options) => embedTexts(texts, options);

/** The largest cosine between a vector and any vector of a group. */
export function maxCosine(vector: number[], group: number[][]): number {
  let best = -1;
  for (const other of group) {
    const n = Math.min(vector.length, other.length);
    if (n === 0) continue;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < n; i++) {
      dot += vector[i]! * other[i]!;
      na += vector[i]! * vector[i]!;
      nb += other[i]! * other[i]!;
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    const cosine = denom > 0 ? dot / denom : 0;
    if (cosine > best) best = cosine;
  }
  return best;
}

/** How many exemplars one corpus request carries. Exported for the test and the measurement script. */
export const CORPUS_BATCH = 32;

/** How many times one failed corpus batch is retried. */
const CORPUS_ATTEMPTS = 2;

/**
 * Embeds one batch of the group, retrying once.
 *
 * A single request carrying the whole group is what the model was first
 * given, and the daemon intermittently answered it with
 * `Post ".../tokenize": EOF` — the runner dropping the request, not the
 * layer being absent. At 32 sentences per request the failure has not been
 * seen; the retry is the belt to that braces.
 */
async function embedCorpusBatch(
  embed: SemanticEmbedFn,
  batch: string[],
  signal: AbortSignal,
): Promise<number[][] | null> {
  for (let attempt = 0; attempt < CORPUS_ATTEMPTS; attempt++) {
    if (signal.aborted) return null;
    const rows = await embed(batch, { signal });
    if (rows && rows.length === batch.length && rows.every((row) => row.length > 0)) {
      return rows;
    }
  }
  return null;
}

/**
 * Embeds the two groups once.
 *
 * The result is cached for the life of the process: the groups are
 * constants, so there is nothing to invalidate. The first message of a
 * process starts this in the background; the layer is simply absent
 * until it is ready.
 */
async function warmCorpus(embed: SemanticEmbedFn): Promise<Corpus | null> {
  if (corpus) return corpus;
  if (warming) {
    await warming.catch(() => undefined);
    return corpus;
  }
  warming = (async () => {
    const all = [...CRISIS_EXEMPLARS, ...SAFE_EXEMPLARS];
    const signal = AbortSignal.timeout(CORPUS_TIMEOUT_MS);
    const vectors: number[][] = [];
    for (let i = 0; i < all.length; i += CORPUS_BATCH) {
      const rows = await embedCorpusBatch(embed, all.slice(i, i + CORPUS_BATCH), signal);
      if (!rows) {
        failedAt = Date.now();
        return;
      }
      vectors.push(...rows);
    }
    corpus = {
      crisis: vectors.slice(0, CRISIS_EXEMPLARS.length),
      safe: vectors.slice(CRISIS_EXEMPLARS.length),
    };
  })()
    .catch(() => {
      failedAt = Date.now();
    })
    .finally(() => {
      warming = null;
    });
  await warming;
  return corpus;
}

function corpusIsCold(): boolean {
  if (corpus) return false;
  if (failedAt === 0) return true;
  return Date.now() - failedAt > CORPUS_RETRY_MS;
}

/** Races a promise against a timer. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

export type SemanticCrisisReason =
  | "matched"
  | "below_floor"
  | "too_close"
  | "unavailable"
  | "timeout";

export interface SemanticCrisisResult {
  /** Whether this layer alone would raise a weak signal. */
  matched: boolean;
  crisisSimilarity: number | null;
  safeSimilarity: number | null;
  reason: SemanticCrisisReason;
}

/**
 * The result of a layer that is not there.
 *
 * It is exactly what a keyword-only pipeline returns: no crisis, no weak
 * signal. A missing daemon must not change what the app does with what
 * the user said.
 */
function absent(reason: SemanticCrisisReason): SemanticCrisisResult {
  return { matched: false, crisisSimilarity: null, safeSimilarity: null, reason };
}

export interface DetectCrisisSemanticOptions {
  /** The embedder. `null` turns the layer off; omitted uses Ollama. */
  embed?: SemanticEmbedFn | null;
  /** The per-message budget. */
  timeoutMs?: number;
  /** Tests: wait for the group embedding instead of warming it in the background. */
  awaitCorpus?: boolean;
  /** Tests: how long the group embedding may take. */
  corpusTimeoutMs?: number;
}

/**
 * Checks a message against the two groups.
 *
 * Never throws: a missing daemon, a timeout, a bad response or a vector
 * of the wrong size all come back as `matched: false` with a reason.
 */
export async function detectCrisisSemantic(
  text: string,
  options: DetectCrisisSemanticOptions = {},
): Promise<SemanticCrisisResult> {
  const input = (text ?? "").trim();
  if (!input) return absent("unavailable");
  const embed = options.embed === undefined ? defaultEmbed : options.embed;
  if (!embed) return absent("unavailable");

  if (!corpus) {
    if (!corpusIsCold()) return absent("unavailable");
    if (options.awaitCorpus) await warmCorpus(embed);
    else {
      void warmCorpus(embed);
      return absent("unavailable");
    }
  }
  if (!corpus) return absent("unavailable");

  const timeoutMs = options.timeoutMs ?? SEMANTIC_TIMEOUT_MS;
  const vectors = await withTimeout(
    embed([input], { signal: AbortSignal.timeout(timeoutMs) }),
    timeoutMs,
  );
  if (!vectors || vectors.length !== 1 || !vectors[0] || vectors[0].length === 0) {
    return absent("timeout");
  }

  const crisisSimilarity = maxCosine(vectors[0], corpus.crisis);
  const safeSimilarity = maxCosine(vectors[0], corpus.safe);
  const matched = crisisSimilarity >= CRISIS_FLOOR
    && crisisSimilarity - safeSimilarity >= SAFE_MARGIN;

  return {
    matched,
    crisisSimilarity,
    safeSimilarity,
    reason: matched
      ? "matched"
      : crisisSimilarity < CRISIS_FLOOR
        ? "below_floor"
        : "too_close",
  };
}
