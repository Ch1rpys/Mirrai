/**
 * What a push notification says, shared by browser and native delivery
 * (C8.1, C8.8).
 *
 * The default carries no name and no message text: a notification says
 * only that there is something to read, and the person opens the app to
 * read it. A subscription or a device can ask for a preview instead, and
 * then the name and the first characters go to the push service.
 */
export const PREVIEW_CHARS = 40;

export type PushKind = "reply" | "proactive" | "letter" | "reminder" | "capsule" | "followup";

export interface PushEvent {
  kind: PushKind;
  personaId: number;
  personaName: string;
  text?: string;
}

/** The first 40 characters, counting code points rather than UTF-16 units. */
export function previewText(text: string): string {
  return Array.from(text).slice(0, PREVIEW_CHARS).join("");
}

/**
 * The browser payload, before encryption.
 *
 * Kept here rather than in `push.ts` so the native delivery path can use
 * the same preview rule without importing the web-push library.
 */
export function buildPushPayload(event: PushEvent, showPreview: boolean): string {
  const payload: Record<string, string | number> = {
    kind: event.kind,
    personaId: event.personaId,
    url: `/chat/${event.personaId}`,
  };
  if (showPreview) {
    payload.title = event.personaName;
    if (event.text) payload.body = previewText(event.text);
  }
  return JSON.stringify(payload);
}
