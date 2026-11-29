/**
 * A few real exchanges, kept as reference targets rather than as turns.
 *
 * The first version put them in front of the live history as ordinary
 * `user` / `assistant` messages. Blind measurement measured that
 * framing as neutral (bgen §2.1, 13/24 = 54.2%): a model handed fake
 * history can continue it, and the line it is supposed to imitate sits
 * in the same place as the line it is supposed to answer.
 *
 * The layer now renders the same retrieved exchanges as a compact
 * "how you replied the last time" block in the instruction area: two or
 * three real replies of theirs, tied to the words that came before each,
 * with a fixed note that the situations are old and must not be brought
 * up. Prompt growth is capped: at most `SEED_TARGET_MAX` targets, each
 * pair at most `SEED_TARGET_PAIR_MAX_CHARS`, the block at most
 * `SEED_TARGETS_MAX_CHARS`.
 */
import { copy, type Locale } from "@shared/copy";
import { filterHarm, type HarmReport } from "@shared/harm";
import { isSafeSeedLine } from "@shared/seed-safety";
import type { Exemplar } from "./exemplars";
import type { LLMMessage } from "../llm/types";

export const SEED_MAX_EXCHANGES = 3;
export const SEED_MAX_EXCHANGE_CHARS = 120;
export const SEED_MAX_USER_BUBBLES = 3;
/** How many "they said → you replied" targets the prompt may carry. */
export const SEED_TARGET_MAX = 3;
/** One target's context plus reply, before the surrounding copy. */
export const SEED_TARGET_PAIR_MAX_CHARS = 120;
/** The whole block's cap, so the instruction area cannot grow without bound. */
export const SEED_TARGETS_MAX_CHARS = 420;

export interface SeedExchange {
  user: string[];
  them: string[];
  recordIds: number[];
  sceneKey: number;
  score: number;
}

function charCount(user: string[], them: string[]): number {
  let n = 0;
  for (const line of user) n += line.length;
  for (const line of them) n += line.length;
  return n;
}

export function selectSeedExchanges(params: {
  exemplars: Exemplar[];
  limit?: number;
  personaData?: { harmReport?: HarmReport | null } | null;
}): SeedExchange[] {
  const limit = params.limit ?? SEED_MAX_EXCHANGES;
  const usedScenes = new Set<number>();
  const out: SeedExchange[] = [];
  /**
   * The same decision the rest of the generation path reads.
   *
   * `keep` means the user asked to keep those lines. `pending` and
   * `remove` mean they must not be copied into a real turn; `soften`
   * keeps the voice but still filters the lines.
   */
  const allowHarm = params.personaData?.harmReport?.decision === "keep";
  for (const item of params.exemplars) {
    if (out.length >= limit) break;
    if (usedScenes.has(item.sceneKey)) continue;
    const user = (item.previousUserTurn.length > 0 ? item.previousUserTurn : [item.previousUser])
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-SEED_MAX_USER_BUBBLES);
    const them = (item.rawTurn?.length ? item.rawTurn : item.turn)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!user.length || !them.length) continue;
    if (charCount(user, them) > SEED_MAX_EXCHANGE_CHARS) continue;
    // The other person's lines are the ones the replica would learn.
    const keptThem = filterHarm(
      them.map((content) => ({ content, role: "assistant" as const })),
      params.personaData,
    );
    if (keptThem.length !== them.length) continue;
    /*
     * The cleaning rule is per line, not per role.
     *
     * A user line is context rather than something the replica learns,
     * but seed turns are the one place record text sits outside the
     * fence as real turns, and the manual requires every line of an
     * exchange to pass the cleaning. A hurtful sentence recorded in the
     * user's own words must not come back either — the one exception is
     * the user's `keep` decision on the harm report, which lets the
     * assistant side through and is honoured here the same way.
     */
    if (user.some((line) => !isSafeSeedLine(line, { allowHarm }))) continue;
    if (them.some((line) => !isSafeSeedLine(line, { allowHarm }))) continue;
    const recordIds = [
      ...(item.previousUserIds ?? []),
      ...(item.turnIds?.length ? item.turnIds : [item.id]),
    ];
    out.push({
      user,
      them,
      recordIds,
      sceneKey: item.sceneKey,
      score: item.score,
    });
    usedScenes.add(item.sceneKey);
  }
  return out;
}

/**
 * The selected exchanges as plain "what they said → what you replied"
 * targets. The order is the exemplar scorer's order, so the same turn
 * always renders the same block — no random draw is involved.
 */
export interface SeedTarget {
  context: string;
  reply: string;
  recordIds: number[];
  sceneKey: number;
}

export function seedTargetsFor(exchanges: SeedExchange[]): SeedTarget[] {
  const targets: SeedTarget[] = [];
  for (const exchange of exchanges.slice(0, SEED_TARGET_MAX)) {
    const context = exchange.user.join(" ").trim();
    const reply = exchange.them.join(" ").trim();
    if (!context || !reply) continue;
    targets.push({
      context,
      reply,
      recordIds: exchange.recordIds,
      sceneKey: exchange.sceneKey,
    });
  }
  return targets;
}

function clipTargetPair(context: string, reply: string): { context: string; reply: string } {
  const room = SEED_TARGET_PAIR_MAX_CHARS;
  if (context.length + reply.length <= room) return { context, reply };
  // Keep both sides visible: the situation is what makes the target
  // applicable, the reply is what the model copies.
  const contextRoom = Math.max(24, Math.floor(room * 0.4));
  const replyRoom = Math.max(16, room - contextRoom);
  return {
    context: context.slice(0, contextRoom),
    reply: reply.slice(0, replyRoom),
  };
}

/**
 * The instruction-area block: heading, two or three targets, and the
 * fixed note that the situations are old. Empty when nothing was
 * selected, so the layer adds nothing at all.
 */
export function renderSeedTargets(targets: SeedTarget[], locale: Locale): string {
  if (!targets.length) return "";
  const lines: string[] = [];
  let used = 0;
  for (const target of targets.slice(0, SEED_TARGET_MAX)) {
    const clipped = clipTargetPair(target.context, target.reply);
    const line = copy(locale, "prompt.seedTurnsTargetLine", {
      context: clipped.context,
      reply: clipped.reply,
    });
    // The heading and the note are always kept; the targets are the part
    // that gets dropped when the cap is reached.
    if (lines.length > 0 && used + line.length > SEED_TARGETS_MAX_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  if (!lines.length) return "";
  return [
    copy(locale, "prompt.seedTurnsTargetsHeading"),
    ...lines,
    copy(locale, "prompt.seedTurnsNote"),
  ].join("\n");
}

export function seedMessagesFor(exchanges: SeedExchange[], locale: Locale): LLMMessage[] {
  if (!exchanges.length) return [];
  const prefix = copy(locale, "prompt.seedTurnsPrefix");
  const messages: LLMMessage[] = [];
  for (const exchange of exchanges) {
    messages.push({
      role: "user",
      content: exchange.user.map((line) => `${prefix}${line}`).join("\n"),
    });
    for (const line of exchange.them) {
      messages.push({ role: "assistant", content: line });
    }
  }
  return messages;
}

export function spliceAfterSystem(
  messages: LLMMessage[],
  extra: LLMMessage[],
): LLMMessage[] {
  if (!extra.length) return messages;
  if (messages[0]?.role !== "system") return [...extra, ...messages];
  return [messages[0], ...extra, ...messages.slice(1)];
}
