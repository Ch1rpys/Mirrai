/**
 * Turns an uploaded chat file into rows in the record table.
 *
 * Detection picks a format; the wizard (C1.2) can override it. A zip is
 * unpacked first, then each chat file inside it is detected. A file
 * whose sides have not been confirmed stops at `needs_roles`. A guess
 * is stored for the wizard, and nothing is written until confirm
 * names both sides.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { copy, contentLocale, type Locale } from "@shared/copy";
import {
  CHAT_IMPORT_FILE_TYPES,
  isChatImportFileType,
  type ChatImportFileType,
  type RecordRole,
} from "@shared/records";
import { ENV } from "../_core/env";
import { resolveUploadPath } from "../_core/filename";
import {
  deleteRecordsByFile,
  getPersonaById,
  getPersonaFileById,
  getUserById,
  getUserTimezone,
  updatePersonaFile,
} from "../db";
import { importRecords, RecordLimitError } from "../collectors/db-store";
import { afterRecordsChanged } from "../_core/style-profile";
import { registerStickers } from "./stickers";
import { registerMedia, type RedactedMediaPathCandidates } from "./media";
import { resolveStoredPath } from "../storage";
import {
  importUnpackRelKey,
  unpackErrorCopyKey,
  unpackZip,
} from "./archive";
import { detectFormat, pickDetectedFormat } from "./detect";
import { parseCsv } from "./csv";
import {
  attachMediaPaths,
  cappedWarnings,
  importSourceFrom,
  yieldToEventLoop,
} from "./normalize";
import { importerById } from "./registry";
import { assignRoles, guessRoles } from "./roles";
import {
  isRedactionActive,
  redactRecords,
  redactTextWithOptions,
  redactionReportOf,
  type RedactionOptions,
} from "./redact";
import type {
  ColumnMap,
  ImportFormatId,
  ImportSource,
  ParseReport,
  ParseWarning,
  ParsedRecord,
} from "./types";
import { interfaceLocale } from "@shared/locale";

export { parseGenericLine } from "./formats/generic-line";
export { detectFormat, pickDetectedFormat } from "./detect";
export { IMPORTERS, importerById } from "./registry";
export { assignRoles, guessRoles } from "./roles";
export type { ParseResult, ParseReport, ImportFormatId, PluginFormatId, ColumnMap } from "./types";

export { CHAT_IMPORT_FILE_TYPES, isChatImportFileType };
export type { ChatImportFileType };

export interface StartImportInput {
  fileId: number;
  userId: number;
  /** The full file text. Upload may pass this so the truncated excerpt is not parsed. */
  text?: string;
  /** Raw bytes. Preferred over `text` so encoding is decided here. */
  bytes?: Uint8Array;
  locale?: Locale | string;
  format?: ImportFormatId;
  me?: string[];
  them?: string[];
  chatId?: string;
  columnMap?: ColumnMap;
  redaction?: Omit<RedactionOptions, "keepNames">;
  /**
   * A group chat export (C9.8).
   *
   * The wizard names me, TA, and leaves everyone else as `other`. Group
   * rows are stamped with `meta.register = "group"` so they never reach
   * the private one-to-one measurements. Without this the rows are the
   * ordinary private ones, byte for byte.
   */
  mode?: "private" | "group";
}

export interface StartImportResult {
  status: string;
  written: number;
}

function asIso(value: Date | undefined): string | undefined {
  return value ? value.toISOString() : undefined;
}

function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) {
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

function reportOf(partial: ParseReport): ParseReport {
  return partial;
}

/**
 * The media file names redaction replaced, in the other direction (C1.7).
 *
 * A record's `meta.path` is the file's name inside the import directory,
 * and it is text the person's own phone wrote: `IMG_13800138000.jpg`.
 * The stored record is redacted, but the file on disk keeps its name for
 * the import, so the two registrars, which run after the rows are
 * written, are handed the original names for the redacted ones they
 * read back. Two names can redact to one token ("IMG_13800138000.jpg"
 * and "IMG_13900139000.jpg"); both stay in the list, each tagged with
 * the source line that wrote it, so a registrar can give every row back
 * its own file instead of both rows hitting the first one on disk.
 */
function redactedMediaPaths(
  before: Array<{ meta?: Record<string, unknown> | null; lineNo?: number | null }>,
  after: Array<{ meta?: Record<string, unknown> | null; lineNo?: number | null }>,
): RedactedMediaPathCandidates {
  const candidates: RedactedMediaPathCandidates = new Map();
  const keys = ["path", "relativePath"];
  for (let index = 0; index < after.length; index += 1) {
    const oldMeta = before[index]?.meta ?? {};
    const newMeta = after[index]?.meta ?? {};
    const lineNoRaw = before[index]?.lineNo;
    const lineNo = typeof lineNoRaw === "number" ? lineNoRaw : null;
    for (const key of keys) {
      const original = typeof oldMeta[key] === "string" ? oldMeta[key].trim() : "";
      const redacted = typeof newMeta[key] === "string" ? newMeta[key].trim() : "";
      if (!original || !redacted || original === redacted) continue;
      const list = candidates.get(redacted) ?? [];
      if (!list.some((entry) => entry.original === original && entry.lineNo === lineNo)) {
        list.push({ original, lineNo });
      }
      candidates.set(redacted, list);
    }
  }
  return candidates;
}

/**
 * The first eight data rows of a delimiter-separated file.
 *
 * The column-map wizard needs a table without parsing the rest of a
 * large export. A slice is enough for headers and those rows; a quote
 * cut in half only spoils the last one.
 */
/**
 * The report the user can see, with the originals replaced (C1.7).
 *
 * The records are written redacted, but the report kept the speaker
 * names and the first rows of a raw table exactly as they were in the
 * file — and `import.status` sends the report back to the browser. So
 * the number a person asked to be replaced was still in the database,
 * next to the sentence that says it cannot be found again.
 */
function redactedReport(report: ParseReport, options: RedactionOptions): ParseReport {
  const text = (value: string) => redactTextWithOptions(value, options);
  const next: ParseReport = { ...report };
  if (next.rawTable) {
    next.rawTable = {
      headers: next.rawTable.headers.map(text),
      rows: next.rawTable.rows.map((row) => row.map(text)),
    };
  }
  if (next.speakers) {
    next.speakers = next.speakers.map((row) => ({ ...row, name: text(row.name) }));
  }
  if (next.suggested) {
    next.suggested = {
      me: next.suggested.me.map(text),
      them: next.suggested.them.map(text),
    };
  }
  if (next.chats) {
    next.chats = next.chats.map((chat) => ({
      ...chat,
      id: text(chat.id),
      title: text(chat.title),
    }));
  }
  if (next.chatFiles) {
    next.chatFiles = next.chatFiles.map((entry) => ({ ...entry, path: text(entry.path) }));
  }
  /**
   * The media files a zip unpacked (C1.7).
   *
   * The names come from the person's own phone, so they carry the same
   * people and numbers as the messages: `相册/琪琪_13800138000.jpg` is
   * how a phone names a photo. The records were written redacted, but
   * this list was not, and `import.status` sends it back to the browser.
   */
  if (next.mediaFiles) {
    next.mediaFiles = next.mediaFiles.map(text);
  }
  if (next.warnings) {
    next.warnings = next.warnings.map((warning) =>
      warning.detail ? { ...warning, detail: text(warning.detail) } : warning,
    );
  }
  return next;
}

function rawTableFrom(text: string): ParseReport["rawTable"] | undefined {
  const slice = text.length > 16_000 ? text.slice(0, 16_000) : text;
  const { headers, rows } = parseCsv(slice);
  if (headers.length === 0) return undefined;
  return { headers, rows: rows.slice(0, 8) };
}

async function loadSource(
  file: { originalName?: string | null; fileKey?: string | null },
  input: StartImportInput,
): Promise<ImportSource | null> {
  let bytes: Uint8Array | undefined = input.bytes;
  if (!bytes && input.text != null) bytes = Buffer.from(input.text, "utf8");
  if (!bytes && file.fileKey) {
    const disk = resolveStoredPath(file.fileKey);
    if (disk) {
      try {
        bytes = await readFile(disk);
      } catch {
        bytes = undefined;
      }
    }
  }
  if (!bytes) return null;
  return importSourceFrom(file.originalName ?? "file", bytes, input.bytes ? undefined : input.text);
}

async function sourceFromArchive(
  file: { id: number; userId: number; personaId: number; originalName?: string | null; fileKey?: string | null },
  input: StartImportInput,
): Promise<
  | { status: "ok"; source: ImportSource; report: ParseReport }
  | { status: "needs_format" | "needs_chat" | "failed"; report: ParseReport; reason?: string }
> {
  const zipSource = await loadSource(file, input);
  if (!zipSource) {
    return { status: "failed", report: {}, reason: copy(interfaceLocale(input.locale), "errors.importFailed") };
  }

  const locale: Locale = interfaceLocale(input.locale);
  let destDir: string;
  try {
    destDir = resolveUploadPath(
      ENV.uploadDir,
      importUnpackRelKey(file.userId, file.personaId, file.id),
    );
  } catch {
    return { status: "failed", report: {}, reason: copy(locale, "errors.importFailed") };
  }

  const unpacked = await unpackZip(zipSource.bytes, destDir);
  const report: ParseReport = {
    mediaFiles: unpacked.mediaFiles.map((row) => row.relativePath),
    chatFiles: [],
    skipped: unpacked.skipped,
    warnings: unpacked.warnings,
    progress: 0,
  };

  if (!unpacked.ok) {
    return {
      status: "failed",
      report,
      reason: copy(locale, unpackErrorCopyKey(unpacked.errorCode)),
    };
  }

  const chats: Array<{
    path: string;
    format?: ImportFormatId;
    confidence?: number;
    source: ImportSource;
  }> = [];
  for (const entry of unpacked.chatFiles) {
    const bytes = await readFile(entry.absPath);
    const chatSource = importSourceFrom(entry.relativePath, bytes);
    const detected = detectFormat(chatSource);
    chats.push({
      path: entry.relativePath,
      format: detected[0]?.id,
      confidence: detected[0]?.confidence,
      source: chatSource,
    });
    await yieldToEventLoop();
  }
  report.chatFiles = chats.map((row) => ({
    path: row.path,
    format: row.format,
    confidence: row.confidence,
  }));

  if (chats.length === 0) {
    return { status: "needs_format", report };
  }
  /**
   * What the picker calls each conversation (C1.7).
   *
   * The report is stored — and read back by `import.status` — so a zip
   * path that carries a phone number cannot be the picker's id when the
   * user asked for redaction. The list is rebuilt from the same archive
   * in the same order, so the index is a stable name: `chat-1`,
   * `chat-2`. Without redaction the id is the archive path, exactly as
   * before.
   */
  const redacting = isRedactionActive(input.redaction);
  const chatIdOf = (row: { path: string }, index: number): string =>
    redacting ? `chat-${index + 1}` : row.path;

  if (chats.length > 1 && !input.chatId) {
    let timeZone: string | null = null;
    try {
      timeZone = await getUserTimezone(input.userId);
    } catch {
      timeZone = null;
    }
    const listed: Array<{ id: string; title: string; count: number }> = [];
    for (let index = 0; index < chats.length; index += 1) {
      const row = chats[index]!;
      let count = 0;
      const importer = row.format ? importerById(row.format) : undefined;
      if (importer) {
        const parsed = await importer.parse(row.source, { timeZone: timeZone ?? undefined });
        count = parsed.records.length;
      }
      listed.push({
        id: chatIdOf(row, index),
        title: path.posix.basename(row.path),
        count,
      });
    }
    report.chats = listed;
    return { status: "needs_chat", report };
  }

  /**
   * A resume names the conversation it picked.
   *
   * A redacted picker sent back `chat-N`; a caller that kept an archive
   * path from before redaction, or a request that never redacted,
   * still matches the path. `chat-N` cannot collide with a path: a chat
   * file always has an extension.
   */
  let chosen: (typeof chats)[number] | undefined;
  if (input.chatId) {
    const byPath = chats.findIndex((row) => row.path === input.chatId);
    if (byPath >= 0) {
      chosen = chats[byPath];
    } else {
      const match = /^chat-(\d+)$/.exec(input.chatId);
      const index = match ? Number(match[1]) - 1 : -1;
      if (Number.isInteger(index) && index >= 0 && index < chats.length) {
        chosen = chats[index];
      }
    }
  } else {
    chosen = chats[0];
  }
  if (!chosen) {
    return { status: "failed", report, reason: copy(locale, "errors.importFailed") };
  }
  return { status: "ok", source: chosen.source, report };
}

/**
 * Parses one uploaded file and writes the rows it can already assign.
 *
 * Stops at `needs_format` when detection cannot pick a format, at
 * `needs_chat` when a file holds several conversations (or a zip holds
 * several chat files), and at `needs_roles` when the two sides cannot
 * be named.
 */
export async function startImport(input: StartImportInput): Promise<StartImportResult> {
  const locale: Locale = interfaceLocale(input.locale);
  const file = await getPersonaFileById(input.fileId, input.userId);
  if (!file) {
    return { status: "failed", written: 0 };
  }

  const persona = await getPersonaById(file.personaId, input.userId);
  const user = await getUserById(input.userId);
  const keepNames = [
    ...(input.me ?? []),
    ...(input.them ?? []),
    persona?.name,
    user?.name,
  ].filter((name): name is string => Boolean(name && name.trim()));
  const redactionOptions: RedactionOptions = {
    ...(input.redaction ?? {}),
    keepNames,
  };
  /**
   * The report is redacted in the same pass as the records (C1.7).
   *
   * Everything written from here on — the chat picker, the role
   * confirmation, the running import and the finished one — carries only
   * the replaced text. The rows and the report have to agree; a report
   * that kept the original would be the same data in another column.
   *
   * The redaction options are built before the file is read, because a
   * zip reports the paths it unpacked before any parsing happens: a zip
   * that stops at `needs_chat` or `needs_format` writes the chat and
   * media file names straight away, and those names are the person's own.
   */
  const safeReport = (report: ParseReport): ParseReport =>
    isRedactionActive(input.redaction) ? redactedReport(report, redactionOptions) : report;

  const fail = async (reason: string, extra: ParseReport = {}): Promise<StartImportResult> => {
    await updatePersonaFile(file.id, input.userId, {
      parseStatus: "failed",
      parseReport: reportOf({ ...safeReport(extra), failedReason: reason, progress: 0 }),
    });
    return { status: "failed", written: 0 };
  };

  await updatePersonaFile(file.id, input.userId, {
    parseStatus: "detecting",
    parseReport: reportOf({ progress: 0 }),
  });

  let source: ImportSource | null = null;
  let archiveReport: ParseReport = {};

  if (file.fileType === "archive") {
    const fromZip = await sourceFromArchive(file, input);
    archiveReport = fromZip.report;
    if (fromZip.status !== "ok") {
      if (fromZip.status === "failed") {
        return fail(fromZip.reason ?? copy(locale, "errors.importFailed"), fromZip.report);
      }
      await updatePersonaFile(file.id, input.userId, {
        parseStatus: fromZip.status,
        parseReport: reportOf(safeReport(fromZip.report)),
      });
      return { status: fromZip.status, written: 0 };
    }
    source = fromZip.source;
  } else {
    source = await loadSource(file, input);
  }

  if (!source) {
    return fail(copy(locale, "errors.importFailed"), archiveReport);
  }

  const detected = detectFormat(source);
  const picked = input.format
    ? { id: input.format, confidence: 1 }
    : pickDetectedFormat(detected);

  if (!picked || picked === "ambiguous") {
    await updatePersonaFile(file.id, input.userId, {
      parseStatus: "needs_format",
      parseReport: reportOf(safeReport({
        format: detected[0]?.id,
        confidence: detected[0]?.confidence,
        progress: 0,
        rawTable: rawTableFrom(source.text),
      })),
    });
    return { status: "needs_format", written: 0 };
  }

  const importer = importerById(picked.id);
  if (!importer) {
    await updatePersonaFile(file.id, input.userId, {
      parseStatus: "needs_format",
      parseReport: reportOf(
        safeReport({ format: picked.id, confidence: picked.confidence, progress: 0 }),
      ),
    });
    return { status: "needs_format", written: 0 };
  }

  const parsed = await importer.parse(source, {
    timeZone: (await getUserTimezone(input.userId)) ?? undefined,
    chatId: input.chatId,
    columnMap: input.columnMap,
    mediaFiles: archiveReport.mediaFiles,
  });
  parsed.records = attachMediaPaths(parsed.records, archiveReport.mediaFiles);
  const speakers = parsed.speakers.map((row) => row.name);
  const times = parsed.records
    .map((row) => row.timestamp)
    .filter((value): value is Date => value instanceof Date);
  const timeRange = {
    firstAt: asIso(times.length ? new Date(Math.min(...times.map((d) => d.getTime()))) : undefined),
    lastAt: asIso(times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : undefined),
  };
  const warnings: ParseWarning[] = cappedWarnings([
    ...(archiveReport.warnings ?? []),
    ...parsed.warnings,
  ]);
  const baseReport: ParseReport = {
    format: importer.id,
    confidence: picked.confidence,
    speakers: parsed.speakers.map((row) => ({
      name: row.name,
      count: row.count,
      firstAt: row.firstAt,
      lastAt: row.lastAt,
    })),
    timeRange,
    skipped: (archiveReport.skipped ?? 0) + parsed.skipped,
    warnings,
    kindCounts: countBy(parsed.records.map((row) => row.kind)),
    chats: parsed.chats ?? archiveReport.chats,
    chatFiles: archiveReport.chatFiles,
    mediaFiles: archiveReport.mediaFiles,
    progress: 0,
    rawTable: importer.id === "column-map" ? rawTableFrom(source.text) : undefined,
  };

  const safeBaseReport = safeReport(baseReport);

  if (parsed.chats && parsed.chats.length > 1 && !input.chatId) {
    await updatePersonaFile(file.id, input.userId, {
      parseStatus: "needs_chat",
      parseReport: reportOf({ ...safeBaseReport, progress: 0 }),
    });
    return { status: "needs_chat", written: 0 };
  }

  if (parsed.records.length === 0) {
    return fail(copy(locale, "errors.importFailed"), safeBaseReport);
  }

  const confirmed = Boolean(
    input.me && input.them && input.me.length > 0 && input.them.length > 0,
  );
  /**
   * A monologue has no two sides.
   *
   * Every row is the persona's own written words, so there is nobody to
   * confirm on the other side and the file is written as it was parsed.
   * It is a format the person chose — detection never offers it — and the
   * wizard explains what it can and cannot tell the persona.
   */
  const writtenOnly = importer.id === "monologue";
  const guessed = guessRoles(speakers, {
    personaName: persona?.name,
    userName: user?.name,
  }, parsed.records);
  // A guess is not a confirmation. Upload, resume, and backfill stop
  // here even when the two sides are obvious, so the person sees the
  // preview and the redaction boxes before any row is stored.
  if (!confirmed && !writtenOnly) {
    await updatePersonaFile(file.id, input.userId, {
      parseStatus: "needs_roles",
      parseReport: reportOf({
        ...safeBaseReport,
        suggested: guessed ? safeReport({ suggested: guessed }).suggested : undefined,
        progress: 0,
      }),
    });
    return { status: "needs_roles", written: 0 };
  }
  const mapping = { me: input.me ?? [], them: input.them ?? [] };

  const assigned: Array<ParsedRecord & { role: RecordRole }> = writtenOnly
    ? parsed.records.map((record) => ({ ...record, role: "assistant" as RecordRole }))
    : assignRoles(parsed.records, mapping);
  const redacted = isRedactionActive(input.redaction)
    ? redactRecords(assigned, redactionOptions)
    : { records: assigned, counts: undefined };
  /**
   * Group rows say so on the row (C9.8).
   *
   * A group export names me and TA, and every other speaker becomes
   * `other`. Stamping the register here keeps those rows out of the
   * one-to-one voice: `iterateRecords` and the measurements read only
   * the private register. Redaction has already run, so a redacted row
   * keeps both its redacted text and its register.
   *
   * Any other mode is the ordinary import, unchanged — no register key
   * is added.
   */
  const toWrite = input.mode === "group"
    ? redacted.records.map((row) => ({
        ...row,
        meta: { ...row.meta, register: "group" as const },
      }))
    : redacted.records;
  /** The file names redaction replaced, for the media/sticker registrars (C1.7). */
  const pathCandidates: RedactedMediaPathCandidates = redacted.counts
    ? redactedMediaPaths(assigned, redacted.records)
    : new Map();
  const redactionReport = redacted.counts
    ? redactionReportOf(redactionOptions, redacted.counts)
    : undefined;
  const withRoles: ParseReport = {
    ...safeBaseReport,
    roleCounts: countBy(assigned.map((row) => row.role)),
    ...(redactionReport ? { redaction: redactionReport } : {}),
  };

  await updatePersonaFile(file.id, input.userId, {
    parseStatus: "importing",
    parseReport: reportOf({ ...withRoles, progress: 0 }),
  });

  try {
    // A second confirm of this file replaces its rows. Redaction changes
    // the text, so the old idempotency key would otherwise keep the
    // original phone number beside the token.
    await deleteRecordsByFile(file.personaId, input.userId, file.id);
    const written = await importRecords({
      personaId: file.personaId,
      userId: input.userId,
      source: importer.source,
      fileId: file.id,
      records: toWrite,
      onProgress: async (soFar, total) => {
        await updatePersonaFile(file.id, input.userId, {
          parseStatus: "importing",
          parseReport: reportOf({
            ...withRoles,
            written: soFar,
            progress: total === 0 ? 100 : Math.round((soFar / total) * 100),
          }),
        });
      },
    });
    await updatePersonaFile(file.id, input.userId, {
      parseStatus: "done",
      parseReport: reportOf({
        ...withRoles,
        written,
        existing: toWrite.length - written,
        progress: 100,
      }),
    });
    try {
      await afterRecordsChanged({
        personaId: file.personaId,
        userId: input.userId,
        added: written,
        // The tone summary is written by a model that only takes the two
        // content languages; interface words elsewhere keep zh-Hant.
        locale: contentLocale(locale),
      });
    } catch (error) {
      console.warn("[Import] The style profile could not be updated:", error);
    }
    try {
      /**
       * The recordings and pictures of the import (B7.3).
       *
       * Registered after the rows are written, so every media row has
       * the record it belongs to. The files stay in the import
       * directory; deleting that import removes the rows with it.
       */
      await registerMedia({
        personaId: file.personaId,
        userId: input.userId,
        timeZone: user?.timezone ?? persona?.timezone ?? null,
        // The stored path is redacted; the registrar maps back to the file's
        // own name and stores a content-addressed key instead (C1.7).
        ...(pathCandidates.size > 0 ? { pathCandidates } : {}),
      });
    } catch (error) {
      console.warn("[Import] The media rows could not be stored:", error);
    }
    try {
      /**
       * The stickers the record uses (B7.1).
       *
       * Registered from the rows that were just written, and copied
       * out of the import directory so deleting the import does not
       * empty the library.
       */
      await registerStickers({
        personaId: file.personaId,
        userId: input.userId,
        ...(pathCandidates.size > 0 ? { pathCandidates } : {}),
      });
    } catch (error) {
      console.warn("[Import] The sticker library could not be updated:", error);
    }
    return { status: "done", written };
  } catch (error) {
    if (error instanceof RecordLimitError) {
      return fail(
        copy(locale, "errors.recordsLimit", {
          current: error.current,
          incoming: error.incoming,
          max: error.max,
        }),
        withRoles,
      );
    }
    return fail(copy(locale, "errors.importFailed"), withRoles);
  }
}

export interface ImportStatus {
  fileId: number;
  personaId: number;
  parseStatus: string | null;
  parseReport: ParseReport | null;
  originalName: string;
  fileType: string;
  fileSize: number;
}

export async function getImportStatus(
  fileId: number,
  userId: number,
): Promise<ImportStatus | null> {
  const file = await getPersonaFileById(fileId, userId);
  if (!file) return null;
  return {
    fileId: file.id,
    personaId: file.personaId,
    parseStatus: file.parseStatus ?? null,
    parseReport: (file.parseReport as ParseReport | null) ?? null,
    originalName: file.originalName,
    fileType: file.fileType,
    fileSize: file.fileSize,
  };
}

export async function cancelImport(
  fileId: number,
  userId: number,
  locale: Locale | string = "zh",
): Promise<{ status: string } | null> {
  const file = await getPersonaFileById(fileId, userId);
  if (!file) return null;
  const lang: Locale = interfaceLocale(locale);
  const reason = copy(lang, "errors.importCancelled");
  await updatePersonaFile(file.id, userId, {
    parseStatus: "failed",
    parseReport: reportOf({
      ...((file.parseReport as ParseReport | null) ?? {}),
      failedReason: reason,
      progress: 0,
    }),
  });
  return { status: "failed" };
}

export interface PreviewRow {
  timestamp: string | null;
  speaker: string;
  content: string;
  kind: string;
  lineNo: number;
}

export interface PreviewResult {
  status: string;
  records: PreviewRow[];
  total: number;
  report: ParseReport;
}

function previewRowsOf(records: Array<{ timestamp: Date | null; speaker: string; content: string; kind: string; lineNo: number }>): PreviewRow[] {
  return records.slice(0, 20).map((row) => ({
    timestamp: row.timestamp ? row.timestamp.toISOString() : null,
    speaker: row.speaker,
    content: row.content,
    kind: row.kind,
    lineNo: row.lineNo,
  }));
}

/**
 * Parses a file the way startImport does, without writing records or
 * touching parseStatus.
 *
 * `mode` changes only what startImport writes: the preview shows the
 * rows as they were parsed, because the person is checking speakers and
 * text, not the register they will be stored under (C9.8).
 */
export async function previewImport(input: StartImportInput): Promise<PreviewResult | null> {
  const locale: Locale = interfaceLocale(input.locale);
  const file = await getPersonaFileById(input.fileId, input.userId);
  if (!file) return null;

  let source: ImportSource | null = null;
  let archiveReport: ParseReport = {};

  if (file.fileType === "archive") {
    const fromZip = await sourceFromArchive(file, input);
    archiveReport = fromZip.report;
    if (fromZip.status !== "ok") {
      return {
        status: fromZip.status,
        records: [],
        total: 0,
        report: fromZip.report,
      };
    }
    source = fromZip.source;
  } else {
    source = await loadSource(file, input);
  }

  if (!source) {
    return {
      status: "failed",
      records: [],
      total: 0,
      report: { ...archiveReport, failedReason: copy(locale, "errors.importFailed") },
    };
  }

  const detected = detectFormat(source);
  const picked = input.format
    ? { id: input.format, confidence: 1 }
    : pickDetectedFormat(detected);

  if (!picked || picked === "ambiguous") {
    return {
      status: "needs_format",
      records: [],
      total: 0,
      report: {
        ...archiveReport,
        format: detected[0]?.id,
        confidence: detected[0]?.confidence,
        rawTable: rawTableFrom(source.text),
      },
    };
  }

  const importer = importerById(picked.id);
  if (!importer) {
    return {
      status: "needs_format",
      records: [],
      total: 0,
      report: { ...archiveReport, format: picked.id, confidence: picked.confidence },
    };
  }

  const parsed = await importer.parse(source, {
    timeZone: (await getUserTimezone(input.userId)) ?? undefined,
    chatId: input.chatId,
    columnMap: input.columnMap,
    mediaFiles: archiveReport.mediaFiles,
  });
  parsed.records = attachMediaPaths(parsed.records, archiveReport.mediaFiles);
  const times = parsed.records
    .map((row) => row.timestamp)
    .filter((value): value is Date => value instanceof Date);
  const report: ParseReport = {
    ...archiveReport,
    format: importer.id,
    confidence: picked.confidence,
    speakers: parsed.speakers,
    timeRange: {
      firstAt: asIso(times.length ? new Date(Math.min(...times.map((d) => d.getTime()))) : undefined),
      lastAt: asIso(times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : undefined),
    },
    skipped: (archiveReport.skipped ?? 0) + parsed.skipped,
    warnings: cappedWarnings([...(archiveReport.warnings ?? []), ...parsed.warnings]),
    kindCounts: countBy(parsed.records.map((row) => row.kind)),
    chats: parsed.chats ?? archiveReport.chats,
    rawTable: importer.id === "column-map" ? rawTableFrom(source.text) : archiveReport.rawTable,
  };

  if (parsed.chats && parsed.chats.length > 1 && !input.chatId) {
    return { status: "needs_chat", records: [], total: parsed.records.length, report };
  }

  if (input.me && input.them && input.me.length > 0 && input.them.length > 0) {
    const assigned = assignRoles(parsed.records, { me: input.me, them: input.them });
    report.roleCounts = countBy(assigned.map((row) => row.role));
  }

  return {
    status: "ok",
    records: previewRowsOf(parsed.records),
    total: parsed.records.length,
    report,
  };
}
