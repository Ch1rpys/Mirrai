/**
 * What this stretch of them is allowed to know.
 *
 * A selected period is a cut in the records. Anything that can be
 * dated after that cut — a memory, a breakup, a name that only
 * appears later — is from a person they had not yet become.
 */
import { normalizeLexicon, type LexiconEntry } from "./lexicon";
import { normalizeLifeEvents, type LifeEvent } from "./life-events";
import { normalizePeople, type Person } from "./people";
import { normalizeStances, type Stance } from "./stances";
import { parseZoneless } from "./timezone";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPLETE_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/;

export function periodToInstant(
  to: string | null | undefined,
  timeZone?: string | null,
): Date | null {
  const text = String(to ?? "").trim();
  if (!text) return null;
  const dateOnly = text.match(DATE_ONLY);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const zone = typeof timeZone === "string" ? timeZone.trim() : "";
    if (zone) {
      const end = parseZoneless(
        `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]} 23:59:59`,
        zone,
      );
      if (end) return new Date(end.getTime() + 999);
    }
    return new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function isCompleteDate(value: string | null | undefined): boolean {
  const text = String(value ?? "").trim();
  return COMPLETE_DATE.test(text) && !Number.isNaN(new Date(text).getTime());
}

export function isOnOrBefore(at: Date | string | null | undefined, to: Date): boolean {
  const instant = at instanceof Date ? at : at ? new Date(at) : null;
  if (!instant || Number.isNaN(instant.getTime())) return false;
  return instant.getTime() <= to.getTime();
}

function earliestAt(values: Array<string | Date | null | undefined>): Date | null {
  let earliest: Date | null = null;
  for (const value of values) {
    if (!value) continue;
    const instant = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(instant.getTime())) continue;
    if (!earliest || instant.getTime() < earliest.getTime()) earliest = instant;
  }
  return earliest;
}

/**
 * Keep a row whose first dated evidence is on or before the cut.
 *
 * A row with no dates is not known to be later, so it stays.
 */
export function knownByFirstEvidence(
  evidence: Array<{ at?: string }>,
  extra?: Array<string | Date | null | undefined>,
  to?: Date | null,
): boolean {
  if (!to) return true;
  const first = earliestAt([
    ...evidence.map((row) => row.at),
    ...(extra ?? []),
  ]);
  if (!first) return true;
  return isOnOrBefore(first, to);
}

export function clipTogetherTo(
  togetherTo: string | null | undefined,
  to: Date | null,
  timeZone?: string | null,
): string {
  const text = String(togetherTo ?? "").trim();
  if (!text || !to) return text;
  const instant = periodToInstant(text, timeZone) ?? new Date(text);
  if (Number.isNaN(instant.getTime())) return text;
  return instant.getTime() > to.getTime() ? "" : text;
}

export interface PeriodMemory {
  date?: string | null;
  recordId?: number | null;
  isPinned?: boolean;
  category?: string | null;
}

/**
 * Whether a memory belongs to this stretch.
 *
 * A pinned row stays. An anchor with no usable date and no record
 * stays. Everything else has to be dated on or before the cut, by a
 * complete date or by the record it was taken from.
 */
export function memoryKnownBy(
  memory: PeriodMemory,
  to: Date | null,
  recordTimes: Map<number, Date> = new Map(),
  /**
   * The boundary expressed as a local calendar day.
   *
   * A memory's `date` is often just `YYYY-MM-DD`, with no zone. Comparing
   * it to an instant treats it as UTC midnight — so for a persona in a
   * timezone behind UTC, the day *after* the cut at local midnight can
   * compare as "before" the cut instant (the cut is late in the local
   * day, which is the next UTC day). The caller passes the cut's own
   * local date and date-only memories compare as days, not instants.
   */
  throughDateKey?: string | null,
): boolean {
  if (!to) return true;
  if (memory.isPinned) return true;
  const date = String(memory.date ?? "").trim();
  if (date.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(date) && throughDateKey) {
    return date <= throughDateKey;
  }
  if (isCompleteDate(date) && isOnOrBefore(date, to)) return true;
  const recordId = memory.recordId ?? null;
  if (recordId != null) {
    const at = recordTimes.get(recordId);
    if (at && isOnOrBefore(at, to)) return true;
  }
  const hasTime = isCompleteDate(date) || recordId != null;
  if (!hasTime && memory.category === "anchor") return true;
  return false;
}

export function eventKnownBy(
  happenedAt: Date | string | null | undefined,
  to: Date | null,
): boolean {
  if (!to) return true;
  // 「只取 happenedAt ≤ to 的」: an event with no day is not known to
  // be before the cut, so it does not belong to that stretch.
  if (!happenedAt) return false;
  return isOnOrBefore(happenedAt, to);
}

/**
 * The narrative fields that cannot be dated, so they cannot be clipped.
 *
 * They are distilled from the whole record as prose. The one the
 * acceptance caught was a persona selected at a stretch that ended
 * before the cat was adopted, still telling the user the cat's name:
 * the cut filtered events, people, stances and memories, but the
 * undated self-description ("养了一只叫吨吨的猫") went into the prompt
 * whole. A pure prompt builder cannot tell which sentence in a
 * paragraph is from when, so in a selected stretch those paragraphs
 * are left out; what is left is the voice (speaking style, catchphrases)
 * and the dated material that was clipped above.
 *
 * The self-description is `personality` and `summary`, and they are not
 * voice. The second probe put the sentence in `personality`, the field
 * the first fix had kept as "the voice": it is not — the distiller
 * writes that paragraph from the whole record, and a sentence in it can
 * be from after the cut. Keeping it leaked the cat's name exactly like
 * the memory prose did. Only how the person talks (speaking style,
 * catchphrases, the stored nickname) is safe to keep.
 *
 * `described` is someone else telling the persona's story ("邻居说她后来
 * 养了一只猫"), and a sentence in it can be from after the cut just the
 * same. In practice a described persona has no records and therefore no
 * periods, but the boundary must not depend on that: the same rule
 * applies whenever a stretch is selected.
 */
const UNDATED_NARRATIVE_FIELDS = [
  "personality",
  "summary",
  "described",
  "memories",
  "touchingMoments",
  "loveLanguage",
  "conflictStyle",
  "attachmentStyle",
] as const;

/**
 * The persona as the selected stretch knew them.
 *
 * The dated rows are clipped to the cut. The undated prose — the
 * distilled self-description, what other people described, and the
 * relationship's own name — is left out, because a paragraph cannot be
 * dated: 「前女友」 is only true after the breakup, so a stretch that
 * ended before it must not call the relationship that. The prompt falls
 * back to the app's generic word, the same way the deleted personality
 * falls back to the generic description.
 *
 * With no stretch selected the persona is returned untouched.
 */
export function personaAsOfPeriod<T extends {
  togetherTo?: string | null;
  relationshipDesc?: string | null;
  personaData?: unknown;
}>(
  persona: T,
  period: { from?: string; to?: string } | null | undefined,
  timeZone?: string | null,
): T {
  const to = periodToInstant(period?.to, timeZone);
  if (!to) return persona;
  const data = (persona.personaData ?? {}) as Record<string, unknown>;
  const filtered: Record<string, unknown> = {
    ...data,
    lifeEvents: normalizeLifeEvents(data.lifeEvents).filter((row) =>
      knownByFirstEvidence(row.evidence, [], to),
    ),
    people: normalizePeople(data.people).filter((row) =>
      knownByFirstEvidence(row.evidence, [], to),
    ),
    stances: normalizeStances(data.stances).filter((row) =>
      knownByFirstEvidence(row.evidence, [], to),
    ),
    lexicon: normalizeLexicon(data.lexicon).filter((row) =>
      knownByFirstEvidence(row.evidence, [row.firstAt], to),
    ),
  };
  for (const field of UNDATED_NARRATIVE_FIELDS) delete filtered[field];
  return {
    ...persona,
    // The relationship's name is not known inside a stretch: it is
    // prose written from how the record ended. The prompt falls back
    // to the app's generic word.
    relationshipDesc: null,
    togetherTo: clipTogetherTo(persona.togetherTo, to, timeZone) || null,
    personaData: filtered,
  };
}

