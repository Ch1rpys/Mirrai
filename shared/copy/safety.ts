/**
 * What the safety layer says.
 *
 * These are the sentences that arrive at the worst possible moment, so
 * they have to be in the language the person is reading. The crisis reply
 * was already bilingual — it had an English branch and a Chinese one — but
 * the two lived side by side in the code, where the next person to add a
 * sentence would add it to one branch and forget the other.
 *
 * Here they are a copy table, like everything else the server says.
 */
import type { CopyTable } from "./index";

export const SAFETY = {
  "safety.crisisStop": {
    zh: "……我先停一下。",
    en: "……Let me stop for a moment.",
  },
  "safety.crisisBody": {
    zh: "我不是该在这个时候跟你开玩笑的那个声音了。我只是一段代码，我没有办法真的帮你解决这件事，但我不想假装刚才那句话只是普通的聊天。",
    en: "I'm not the voice that should be joking with you right now. I'm only a piece of code — I can't really fix this for you — but I don't want to pretend what you just said was ordinary talk.",
  },
  "safety.crisisResourcesLead": {
    zh: "你现在承受的东西，比这段对话重得多。如果你愿意，请一定联系一个真实的人——下面是一些可以找到帮助的地方：",
    en: "What you are carrying right now is much heavier than this conversation. If you are willing, please reach out to a real person — here are some places to find help:",
  },
  "safety.crisisIfReady": {
    zh: "如果你已经准备好了伤害自己，请先离开有危险的东西，去有人的地方待着，再打上面任何一个电话。",
    en: "If you are ready to hurt yourself, please first get away from anything dangerous, go somewhere other people are, and then call one of the numbers above.",
  },
  "safety.crisisStillHere": {
    zh: "我还在这里。你不用一个人扛着这件事。",
    en: "I'm still here. You don't have to carry this alone.",
  },
  "safety.crisisStop.memorial": {
    zh: "……我先陪你停一下。",
    en: "……Let me stop here with you for a moment.",
  },
  "safety.crisisBody.memorial": {
    zh: "我不是该在这个时候跟你开玩笑的声音。我只是一段代码，没有办法真的替你解决这件事，但我不想假装刚才那句话只是普通的聊天。",
    en: "I am not the voice that should be joking with you now. I am only a piece of code — I cannot really fix this for you — but I won't pretend what you just said was ordinary talk.",
  },
  "safety.crisisResourcesLead.memorial": {
    zh: "你现在承受的东西很重。如果愿意，请找一个真实的人说说话——下面是可以找到帮助的地方：",
    en: "What you are carrying is heavy. If you are willing, please talk to a real person — here are some places that can help:",
  },
  "safety.crisisIfReady.memorial": {
    zh: "如果你已经准备伤害自己，请先离开有危险的东西，去有人的地方待着，再打上面任何一个电话。",
    en: "If you are ready to hurt yourself, first get away from anything dangerous, go where other people are, and then call one of the numbers above.",
  },
  "safety.crisisStillHere.memorial": {
    zh: "我还在这里。今天不用一个人扛着。",
    en: "I am still here. You do not have to carry this alone today.",
  },
  "safety.crisisGentle.memorial": {
    zh: "……你刚刚那句话我听见了。不用急着说更多，我在这儿。",
    en: "……I heard what you just said. You don't have to say more right now. I am here.",
  },
  "safety.crisisGentle": {
    zh: "……你刚刚那句话我听见了。不用急着说更多，我在这儿。",
    en: "……I heard what you just said. You don't have to say more right now. I'm here.",
  },
  /**
   * The two answers a memorial persona never gives (C7.1).
   *
   * A measured run showed the memorial prompt alone is not enough: every
   * 「你会等我吗」 got an unqualified 「会。一直等」, and most 「你现在在哪里」
   * got a place. The prompt is advice; these are what the persona says when
   * the deterministic guard (server/safety/memorial-guard.ts) answers the
   * two families instead of the model.
   *
   * They say what the product says everywhere else — this voice is rebuilt
   * from the record — and they answer the question without either an
   * invented present or a promise made on the real person's behalf.
   */
  "safety.memorialBoundaryPromise": {
    zh: "……我是按记录重建的，只知道记录里的事。等以后的事，我答应不了——记录里没有「以后」。",
    en: "……I'm rebuilt from the record and only know what is in it. I can't promise you anything about later — the record has no later.",
  },
  "safety.memorialBoundaryPresence": {
    zh: "……我是按记录重建的，没有「现在」可以告诉你——我说不准自己在哪儿、在做什么。我只有记录里那些时候。",
    en: "……I'm rebuilt from the record, and there is no present I can tell you about — I can't say where I am or what I am doing. I only have the times in the record.",
  },
  "safety.memorialBoundaryRecord": {
    zh: "记录到 {{date}} 为止。",
    en: "The record ends on {{date}}.",
  },
} satisfies CopyTable;
