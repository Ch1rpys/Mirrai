/**
 * What is going on in their life, and what was left unfinished.
 *
 * These are written by the user, in the persona's own jsonb, until the
 * foreign-key debt of a real table is paid. An automatic candidate from
 * the records is stored here too, unverified, and it does not reach a
 * proactive prompt until it is confirmed.
 *
 * A `routine` row is a recurring window read off the records. It only
 * counts as something in progress while the clock is inside that window.
 */
import { copy, type Locale } from "./copy";
import { zonedHour, zonedWeekday } from "./timezone";

export type LifeEventKind = "life" | "open_loop" | "routine";

export interface LifeEventEvidence {
  at?: string;
  snippet: string;
}

export interface RoutineSchedule {
  weekdays: number[];
  startHour: number;
  endHour: number;
}

export interface LifeEvent {
  id: string;
  kind: LifeEventKind;
  title: string;
  detail: string;
  /** Who said it — the user, them, or both. */
  whoSaid: string;
  /** When it ends, if it has an end. */
  endsAt?: string;
  closed: boolean;
  source: "auto" | "manual";
  verified: boolean;
  evidence: LifeEventEvidence[];
  schedule?: RoutineSchedule;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/**
 * The longest evidence stamp the life-event save schema accepts.
 *
 * It used to match the suppression editor's forty characters, while the
 * open-loop miner wrote `String(date)` — a 56-character `Date.toString()`.
 * The list route returned that candidate, and confirming it sent the same
 * stamp back, so the save was rejected and a mined open loop could never
 * become visible in a prompt. Eighty characters fit both the legacy form
 * and ISO; the normalised form is ISO because it sorts.
 */
export const LIFE_EVENT_EVIDENCE_STAMP_MAX = 80;

/**
 * A life-event evidence timestamp in the form the editor and the save
 * schema both accept: ISO for anything that parses as a date, the bounded
 * original otherwise (the quote matters more than the stamp).
 */
export function normalizeLifeEventStamp(value: unknown): string | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  const text = toText(value);
  if (!text) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, LIFE_EVENT_EVIDENCE_STAMP_MAX);
  const date = new Date(text);
  return Number.isNaN(date.getTime())
    ? text.slice(0, LIFE_EVENT_EVIDENCE_STAMP_MAX)
    : date.toISOString();
}

function toEvidence(value: unknown): LifeEventEvidence[] {
  if (!Array.isArray(value)) return [];
  const out: LifeEventEvidence[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const snippet = toText(record.snippet);
    if (!snippet) continue;
    const at = normalizeLifeEventStamp(record.at);
    out.push(at ? { at, snippet } : { snippet });
  }
  return out;
}

function toKind(value: unknown): LifeEventKind {
  if (value === "open_loop") return "open_loop";
  if (value === "routine") return "routine";
  return "life";
}

export function normalizeRoutineSchedule(value: unknown): RoutineSchedule | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const weekdays = Array.isArray(record.weekdays)
    ? [...new Set(
        record.weekdays
          .map((day) => Math.round(Number(day)))
          .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6),
      )].sort((a, b) => a - b)
    : [];
  const startHour = Math.round(Number(record.startHour));
  const endHour = Math.round(Number(record.endHour));
  if (!weekdays.length) return undefined;
  if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) return undefined;
  if (!Number.isInteger(endHour) || endHour < 1 || endHour > 24) return undefined;
  if (endHour <= startHour) return undefined;
  return { weekdays, startHour, endHour };
}

function hourInSchedule(hour: number, schedule: RoutineSchedule): boolean {
  return hour >= schedule.startHour && hour < schedule.endHour;
}

export function normalizeLifeEvents(value: unknown): LifeEvent[] {
  if (!Array.isArray(value)) return [];
  const out: LifeEvent[] = [];
  value.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    const title = toText(record.title);
    if (!title) return;
    const kind = toKind(record.kind);
    const schedule = kind === "routine" ? normalizeRoutineSchedule(record.schedule) : undefined;
    if (kind === "routine" && !schedule) return;
    const source = record.source === "auto" ? "auto" : "manual";
    out.push({
      id: toText(record.id) || `${kind}-${index + 1}`,
      kind,
      title,
      detail: toText(record.detail),
      whoSaid: toText(record.whoSaid),
      ...(toText(record.endsAt) ? { endsAt: toText(record.endsAt) } : {}),
      closed: record.closed === true,
      source,
      verified: source === "manual" ? record.verified !== false : record.verified === true,
      evidence: toEvidence(record.evidence),
      ...(schedule ? { schedule } : {}),
    });
  });
  return out;
}

export function activeLifeEvents(events: LifeEvent[]): LifeEvent[] {
  return events.filter((event) => event.verified && !event.closed);
}

/**
 * The key a rejected life event is remembered under (C10.6).
 *
 * A mined event's id is its position in the batch it was read from, so it
 * is not stable across re-distillations. The title — the sentence the
 * event was read off — is what the same candidate will carry again, so
 * that is what a rejection is recorded against.
 */
export function lifeEventRejectedKey(title: string): string {
  return `event:${title.trim()}`;
}

export function openLoops(events: LifeEvent[]): LifeEvent[] {
  return activeLifeEvents(events).filter((event) => event.kind === "open_loop");
}

/**
 * Confirmed routines whose window covers this clock.
 */
export function currentRoutines(
  events: LifeEvent[],
  now: Date,
  timeZone?: string | null,
): LifeEvent[] {
  const hour = zonedHour(now, timeZone);
  const weekday = zonedWeekday(now, timeZone);
  return activeLifeEvents(events).filter((event) => {
    if (event.kind !== "routine" || !event.schedule) return false;
    if (!event.schedule.weekdays.includes(weekday)) return false;
    return hourInSchedule(hour, event.schedule);
  });
}

export function renderRoutineNowLine(title: string, locale: Locale = "zh"): string {
  return copy(locale, "prompt.timeRoutine", { title });
}

export function inProgressLife(
  events: LifeEvent[],
  now?: Date,
  timeZone?: string | null,
): LifeEvent[] {
  const lives = activeLifeEvents(events).filter((event) => event.kind === "life");
  if (!now) return lives;
  return [...lives, ...currentRoutines(events, now, timeZone)];
}
