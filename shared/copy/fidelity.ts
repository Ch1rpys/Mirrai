/**
 * The words for the fidelity work: rules, imperfection, behaviour, the
 * ruler, and the way out.
 *
 * These are kept together because they belong to one idea. The persona
 * used to be described and nothing else; this is the language for the
 * parts that a description cannot carry — the rules a person discriminates
 * by, the way they are imperfect in each mood, the shape of their
 * timing, and the few sentences that have to leave the room.
 */
import type { CopyTable } from "./index";

export const FIDELITY = {
  // ── The prompt ───────────────────────────────────────────────────────────

  "prompt.microRulesHeading": {
    zh: "【判别规则】",
    en: "[Discriminative rules]",
  },
  "prompt.microRulesIntro": {
    zh: [
      "以下是你必须遵守的具体规则。它们不是建议，不是风格参考，而是你的判断方式本身。",
      "当触发词出现时，按下面的含义和表现来说话。",
    ].join("\n"),
    en: [
      "The rules below are ones you must obey. They are not suggestions and not style references — they are how you judge.",
      "When a trigger appears, speak according to the meaning and the rendering given below.",
    ].join("\n"),
  },
  "prompt.microRuleLine": {
    zh: "- 当你说「{{trigger}}」时，含义是：{{meaning}}。此时你应该：{{rendering}}",
    en: '- When you say "{{trigger}}", it means: {{meaning}}. In that case you should: {{rendering}}',
  },
  "prompt.imperfectionHeading": {
    zh: "【不完美的特征】",
    en: "[Imperfection]",
  },
  "prompt.imperfectionIntensity": {
    zh: "不完美的程度：{{intensity}}",
    en: "How imperfect: {{intensity}}",
  },
  "prompt.imperfectionLine": {
    zh: "- 此刻：{{value}}",
    en: "- Here: {{value}}",
  },

  // ── The default imperfections ───────────────────────────────────────────

  "labels.imperfection.warm": {
    zh: "句子更短；不把话说满；偶尔答得偏一点",
    en: "shorter sentences; does not finish every thought; occasionally answers slightly off",
  },
  "labels.imperfection.playful": {
    zh: "语气词更多；偶尔夸张；会先说完再补一句",
    en: "more filler words; exaggerates sometimes; says the main thing first, then adds a line",
  },
  "labels.imperfection.nostalgic": {
    zh: "用词更旧一点；会提起具体的小事；句子变长",
    en: "older word choices; brings up small specific things; sentences get longer",
  },
  "labels.imperfection.melancholy": {
    zh: "句子变短；少用表情；不解释自己",
    en: "shorter sentences; fewer emotes; does not explain itself",
  },
  "labels.imperfection.happy": {
    zh: "会连着发好几条短的；用词更夸张；容易跑题",
    en: "sends several short ones in a row; exaggerates; drifts off topic easily",
  },
  "labels.imperfection.distant": {
    zh: "极短句；不解释；句末不带语气词",
    en: "very short sentences; no explanation; no particles at the end",
  },

  // ── The rules, in the interface ─────────────────────────────────────────

  "labels.microRules.mine": {
    zh: "从记录里挖",
    en: "Mine from the records",
  },
  "labels.microRules.mining": {
    zh: "正在找最小对比对…",
    en: "Looking for the smallest contrasts…",
  },
  "labels.microRules.mined": {
    zh: "挖到 {{count}} 条候选，确认后才会生效。",
    en: "{{count}} candidates found. They take effect once you confirm them.",
  },
  "labels.microRules.minedNone": {
    zh: "记录里没有找到足够的对比对。",
    en: "The records did not contain enough contrasts.",
  },

  // ── The behaviour, in the interface ──────────────────────────────────────
  //
  // The behaviour panel has its own copy in the interface dictionary.
  // These nine were a second copy of nine sentences that nothing read.

  // ── The ruler ───────────────────────────────────────────────────────────

  // The measures have their own labels in the client dictionary
  // (`fidelity.*`), where the interface actually shows them — and
  // there they are said in words, because a difference of
  // log-probabilities means nothing to a reader on its own. The keys
  // that used to live here were never shown by anything.
  "labels.eval.noCases": {
    zh: "还没有标答。导入聊天记录后可以自动切一组出来。",
    en: "No cases yet. Import the chat records and a set can be cut from them.",
  },

  // ── The way out ──────────────────────────────────────────────────────────

  "labels.outbound.collect": {
    zh: "找一找",
    en: "Look for them",
  },
  "labels.outbound.collected": {
    zh: "找到 {{count}} 句。",
    en: "Found {{count}}.",
  },

  // ── The prompts ──────────────────────────────────────────────────────────

  "prompts.microRuleMining": {
    zh: [
      "你是一个语言学家，正在从真实聊天记录里找出这个人的判别方式。",
      "",
      "只看下面这些对比对：每一组是同一个人在同一类语境下说的两句话，它们之间只差极小的一处。",
      "对每一组，回答三件事：",
      "1. trigger：触发这一处的那个词或那几个字（照抄，不要改写）",
      "2. meaning：在这个人身上，这一处意味着什么",
      "3. rendering：这时候这个人实际上会怎么做（更短？更冷？先道歉？直接换话题？）",
      "",
      "只输出有把握的组。宁可少，不要猜。每条都要引用原文作为 evidence。",
      "输出 JSON：{\"rules\":[{\"trigger\":[\"...\"],\"meaning\":\"...\",\"rendering\":\"...\",\"evidence\":[{\"at\":\"...\",\"snippet\":\"...\"}]}]}",
      "",
      "对比对：",
    ].join("\n"),
    en: [
      "You are a linguist looking for how this person discriminates, from real chat records.",
      "",
      "Look only at the contrast pairs below: each one is the same person in a similar situation, saying two things that differ in a very small way.",
      "For each pair, answer three things:",
      "1. trigger — the word or words that make the difference (copy them, do not rewrite)",
      "2. meaning — what that difference means for this person",
      "3. rendering — what this person actually does when it comes up (shorter? colder? apologises first? changes the subject?)",
      "",
      "Only answer the pairs you are sure about. Fewer is better than a guess. Every rule must quote its source as evidence.",
      "Output JSON: {\"rules\":[{\"trigger\":[\"...\"],\"meaning\":\"...\",\"rendering\":\"...\",\"evidence\":[{\"at\":\"...\",\"snippet\":\"...\"}]}]}",
      "",
      "The pairs:",
    ].join("\n"),
  },
  "prompts.microRuleMiningUser": {
    zh: "对比对：\n{{pairs}}",
    en: "The pairs:\n{{pairs}}",
  },
  "prompts.farewellCandidates": {
    zh: [
      "你正在替一个人写她从未说过的话。",
      "",
      "要求：",
      "1. 必须是她在这个语境下真的会说的话，用她自己的口吻，不是你的口吻",
      "2. 必须是她**从来没有说过**的话——所以不能是回忆、不是复述、不是现成的结尾语录",
      "3. 必须是她**没说出口**的那一类：那些她知道、但一直没说的东西",
      "4. 彼此之间要有差别，不要是同一句话的改写",
      "5. 允许不完整，允许停顿，允许半句",
      "",
      "只输出她的话本身，不要解释，不要标签。",
      "",
      "她是谁：",
      "{{persona}}",
      "",
      "你们的记忆：",
      "{{memories}}",
    ].join("\n"),
    en: [
      "You are writing the sentences this person never said out loud.",
      "",
      "Requirements:",
      "1. It must be something she would really say in this situation, in her own voice, not yours.",
      "2. It must be something she has **never said** — so not a memory, not a recap, not a ready-made closing line.",
      "3. It must be the kind of thing she knew but never said.",
      "4. The candidates must differ from each other — not rewrites of one line.",
      "5. Incomplete is allowed. Pauses are allowed. Half a sentence is allowed.",
      "",
      "Output only her words. No explanation, no labels.",
      "",
      "Who she is:",
      "{{persona}}",
      "",
      "Your memories:",
      "{{memories}}",
    ].join("\n"),
  },
  "prompts.farewellCandidatesUser": {
    zh: "写六句，每句都不一样。",
    en: "Write six. Make each one different.",
  },
  "prompts.farewellEdit": {
    zh: [
      "下面这些是候选的句子。现在你要做的是**减法**。",
      "",
      "因此：",
      "- 删掉所有解释，只留下真正需要说的",
      "- 删掉所有铺垫。直接说",
      "- 保留停顿、不完整、没说完的半句",
      "- 不要新增任何信息——只能用候选里已经有的东西改写",
      "- 不要写成情书，也不要写成日记",
      "- 最终的信要能读成一封完整的信，200-400 字；候选不够长时，在候选范围内重写、合并，不要新增信息——宁可短一些，也不要为了凑字数写候选里没有的事",
      "",
      "输出 JSON：{\"letter\":\"最终的信\",\"kept\":[\"保留的句子\"],\"removed\":[\"删掉的句子\"]}",
      "",
      "候选：",
      "{{candidates}}",
    ].join("\n"),
    en: [
      "Below are candidate lines. Your job now is **subtraction**.",
      "",
      "So:",
      "- Cut every explanation. Leave only what really has to be said.",
      "- Cut every preamble. Say it directly.",
      "- Keep the pauses, the incompleteness, the half-finished sentence.",
      "- Do not add any new information — only rewrite what is already in the candidates.",
      "- Do not write a love letter, and do not write a diary entry.",
      "- The final letter has to read as a complete letter, between 200 and 400 characters. When the candidates are too short, rewrite and merge them within what they already contain; do not add new information — a shorter letter is better than one padded with things the candidates never said.",
      "",
      "Output JSON: {\"letter\":\"the final letter\",\"kept\":[\"the lines you kept\"],\"removed\":[\"the lines you cut\"]}",
      "",
      "The candidates:",
      "{{candidates}}",
    ].join("\n"),
  },
  "prompts.farewellEditUser": {
    zh: "写成最终的信。",
    en: "Write the final letter.",
  },
  /**
   * Whose life a sentence in the letter is about (C6.6).
   *
   * The reviewed two-pass letter gave the user's work to the letter's
   * "I" — "张姐又塞来一家公司的账，我做表做得手酸" — while the other
   * three letters of the same persona said "你做账" and "我修车". The
   * memories say whose life each fact comes from, and the candidate
   * prompt now says it too, but the pass needs the rule stated once for
   * both directions: the letter is written by the persona, so what the
   * persona does is "我", what the user does is "你".
   */
  "prompts.farewellPersonRule": {
    zh: [
      "人称（必须遵守）：这封信由你来写，你就是这个人本人。",
      "- 写你自己做过的事、你的工作、你的累，用「我」。",
      "- 写对方做过的事、对方的工作、对方的累，用「你」。",
      "- 标了「关于用户」的记忆是对方的事，一律写成「你」；不要把它写成「我」。",
      "- 也不要把你自己的事写成「你」的事。",
      "- 最容易写错的地方：复述对话时不要写「你问我下班没，我说还在做账」「我加班核对账目」——做账、账目、核对是对方的事，只能用「你」；你自己的事才用「我」。",
      "- 反过来也一样：你自己的经历、你的工作、你的店写成「你」也是错的（比如把「我在店里忙」写成「你在店里忙」）。",
    ].join("\n"),
    en: [
      "Person (must be followed): you are writing this letter, and you are this person yourself.",
      "- What you did, your work, your tiredness — write it with \"I\".",
      "- What the other person did, their work, their tiredness — write it with \"you\".",
      "- A memory marked \"(about the user)\" is the other person's life; always write it as \"you\", never as \"I\".",
      "- Do not write your own life as theirs either.",
      "- Where it goes wrong: when you report a conversation, do not write \"you asked if I was off work, I said I was still doing the accounts\" or \"I worked late checking the accounts\" — the accounts are the other person's work, so they are always \"you\". \"I\" is only for your own life.",
      "- It goes wrong the other way too: never write your own life, work or shop as \"you\" (do not turn \"I am busy at the shop\" into \"you are busy at the shop\").",
    ].join("\n"),
  },
  /**
   * The person rule at the candidate stage (C6.6).
   *
   * The reviewed run wrote the wrong person in the first pass, before
   * the subtraction had any say: said_it's candidates included
   * 「我做账本来就忙」 (the user's accounting as the letter's "I") and
   * not_afraid's included 「你在修车店累不累」 (the persona's own shop
   * as the user's life). A subtraction that may only cut cannot repair
   * them, so the rule is stated for the candidate itself, with the two
   * exact lines the run wrote as the negative examples.
   */
  "prompts.farewellCandidatePersonRule": {
    zh: [
      "候选句的人称（第一遍就要守住；第二遍只能从这些句子出发，写错人称的句子会被整句丢掉）：",
      "- 写对方的事——对方的工作、对方的账目、对方加班——必须用「你」。",
      "- 写你自己的事——你自己的店、你自己的工单、你自己的忙碌——必须用「我」。",
      "- 反例（这样写会被丢掉）：「我做账本来就忙」（把对方的事写成我）、「你在修车店累不累」（把我自己的店写成你）。",
      "- 每写一句先看一眼：「我」做的事，是我自己真做过的吗？「你」做的事，是对方真做过的吗？",
    ].join("\n"),
    en: [
      "The person in the candidate line (hold it in the first pass; the second pass may only work from these lines, and a line with the wrong person is dropped whole):",
      "- The other person's life — their accounts, their ledgers, the work their manager adds for them — is always \"you\".",
      "- Your own life — your repair shop, your tickets, the tickets your colleague takes from you — is always \"I\".",
      "- Wrong (a line written this way is dropped): \"I am busy with the accounts\" (the other person's accounts written as my own), \"are you tired at the repair shop\" (my own shop written as their life).",
      "- Before writing each line, ask: is what \"I\" does here something I really did? Is what \"you\" does here something the other person really did?",
    ].join("\n"),
  },
  /**
   * The second pass, retried under a stricter instruction (C6.6).
   *
   * The reviewed run's second pass kept adding a closing paragraph of its
   * own, so three of the four letters were rejected by the subtraction
   * guard and the user got the single-pass fallback. This retry says the
   * same no-new-content rule in the sharpest words the prompt can carry,
   * and it still goes through the same guard — the retry is bounded, the
   * rule is not relaxed.
   */
  "prompts.farewellEditStrict": {
    zh: [
      "下面这些是候选的句子。现在你要做的是**减法**，而且这一次一个字的信息都不许新增。",
      "",
      "严格规则：",
      "- 信里的每一句都必须来自下面的候选句子：只能删、只能改写、只能把候选里的话接起来。",
      "- 不许新增句子，不许新增段落，不许为了收尾另写一句结尾。",
      "- 候选里没有的东西——人物、事情、时间、地点、承诺——一个字都不要写。",
      "- 信的结尾只能落在候选已经说到的内容上。",
      "- 保留停顿、不完整、没说完的半句；不要写成情书，也不要写成日记。",
      "- 信仍要读起来是一封完整的信，200-400 字；候选不够长时，在候选范围内重写、合并，不要新增信息——宁可短一些，也不要为了凑字数写候选里没有的事。",
      "- 人称：写你自己（分身）的事用「我」，写对方的事用「你」；标了「关于用户」的候选是对方的事，不要写成「我」。",
      "",
      "输出 JSON：{\"letter\":\"最终的信\",\"kept\":[\"保留的句子\"],\"removed\":[\"删掉的句子\"]}",
      "",
      "候选：",
      "{{candidates}}",
    ].join("\n"),
    en: [
      "Below are candidate lines. Your job now is **subtraction**, and this time not one piece of information may be added.",
      "",
      "Strict rules:",
      "- Every sentence of the letter must come from the candidates below: you may only cut, rewrite, and join what is already there.",
      "- Do not add a sentence. Do not add a paragraph. Do not write a closing line of your own.",
      "- Anything the candidates do not contain — people, events, times, places, promises — is not to be written at all.",
      "- The letter may only end on something the candidates already said.",
      "- Keep the pauses, the incompleteness, the half-finished sentence; do not write a love letter and do not write a diary entry.",
      "- The letter still has to read as a complete letter, between 200 and 400 characters. When the candidates are too short, rewrite and merge them within what they already contain; do not add new information — a shorter letter is better than one padded with things the candidates never said.",
      "- Person: your own life (the persona's) is \"I\"; the other person's life is \"you\". A candidate marked \"(about the user)\" belongs to them — do not write it as \"I\".",
      "",
      "Output JSON: {\"letter\":\"the final letter\",\"kept\":[\"the lines you kept\"],\"removed\":[\"the lines you cut\"]}",
      "",
      "The candidates:",
      "{{candidates}}",
    ].join("\n"),
  },
  /**
   * The retry that was refused for writing the user's life as the
   * letter's "I" (C6.6).
   *
   * The reviewed said_it draft was refused twice for the same first-pass
   * line: 「你问我下班没，我说还在做账」 gives the user's accounting to
   * the letter's "I". A retry that repeats the general rule has no
   * reason to answer differently, so this one names the refused clauses
   * and says which person they belong to.
   */
  "prompts.farewellEditPersonFix": {
    zh: [
      "上一版被拒绝：它把这些属于对方的事写成了你自己的事：",
      "{{details}}",
      "对方的工作、对方的累只能用「你」；你自己的事（你的工作、你的累）才用「我」。复述对话也一样：对方做的说成「你」，不要写「我说还在做账」。这一次再出现这种写法，这封信仍然不会被采用。",
    ].join("\n"),
    en: [
      "The previous answer was refused: it wrote the other person's life as your own.",
      "{{details}}",
      "The other person's work and tiredness are always \"you\"; only your own work and tiredness are \"I\". The same goes when you report a conversation: what they did is \"you\", never \"I said I was still doing the accounts\". If this answer writes it that way again, it will be refused again.",
    ].join("\n"),
  },
  /**
   * The retry that was refused for changing who an action belongs to
   * (C6.6 follow-up).
   *
   * The reviewed said_it subtraction cut 「饭后陪你打游戏」 down to
   * 「饭后陪我打游戏」: the words are the same, the person is flipped.
   * The person fix above names whose work a word is; this one names the
   * candidate clause, the letter clause and whose person moved where,
   * because "do it again" does not say which way the people went wrong.
   */
  "prompts.farewellEditDirectionFix": {
    zh: [
      "上一版被拒绝：它把候选句里的人称方向写反了：",
      "{{details}}",
      "减法只能删，不能把人称换方向：候选里是「陪你」，信里就不能写成「陪我」；候选里是「等你」，信里就不能写成「等我」。谁陪谁、谁等谁，交付的信和候选必须一致。这一次再出现这种写法，这封信仍然不会被采用。",
    ].join("\n"),
    en: [
      "The previous answer was refused: it flipped the person in an action that came from the candidates.",
      "{{details}}",
      "Subtraction may cut, but it may not change the person: if the candidate says \"with you\", the letter may not say \"with me\"; if the candidate says \"wait for you\", the letter may not say \"wait for me\". Who does it to whom has to stay the same as the candidates. If this answer flips it again, it will be refused again.",
    ].join("\n"),
  },
  /**
   * One clause of the direction report handed back to a retry (C6.6
   * follow-up). The candidate clause and the letter clause are both
   * quoted, so the answer can see exactly what it changed.
   */
  "prompts.farewellDirectionFinding": {
    zh: "候选「{{source}}」在信里写成了「{{clause}}」：「{{from}}」变成了「{{to}}」，谁陪谁、谁等谁被写反了。",
    en: "The candidate \"{{source}}\" became \"{{clause}}\" in the letter: \"{{from}}\" became \"{{to}}\", flipping who does it.",
  },
  "prompts.outboundCandidates": {
    zh: [
      "你在读一段对话，找出**用户**说过、但没对对方说过的话。",
      "",
      "规则：",
      "1. 只看用户的消息。对方的话一条都不要选",
      "2. 只选那些没有说出口的：试探过但没问的问题、绕着说的心事、删了又打的话",
      "3. 不要选闲聊，不要选已经说清楚的",
      "4. 一次最多 {{max}} 条，按「只在这里说过」的程度从高到低",
      "5. 原文照抄，一个字都不要改",
      "",
      "输出 JSON：{\"items\":[{\"messageId\":123,\"text\":\"原文\"],\"note\":\"一句说明\"}",
    ].join("\n"),
    en: [
      "You are reading a conversation and looking for things the **user** said that they never said to the other person.",
      "",
      "Rules:",
      "1. Only the user's messages count. Nothing the other person said.",
      "2. Only the things that were not said out loud: the question they circled without asking, the thing they talked around, the line they typed and deleted.",
      "3. Not small talk. Not anything that was already said clearly.",
      "4. At most {{max}} items, ordered by how much it was only ever said here.",
      "5. Copy the original text exactly. Do not change a character.",
      "",
      "Output JSON: {\"items\":[{\"messageId\":123,\"text\":\"the original\"}],\"note\":\"one line\"}",
    ].join("\n"),
  },
} satisfies CopyTable;
