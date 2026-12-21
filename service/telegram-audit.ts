import { readFileSync } from "node:fs";
import type { TelegramAuditEntry } from "../web/shared/telegram-audit.ts";
import { privateJson } from "./telegram-settings.ts";

const HISTORY_AGE = 7 * 86_400_000;
const GROUP_LIMIT = 100;
const PREVIEW_LIMIT = 480;

function isEntry(value: unknown): value is TelegramAuditEntry {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<TelegramAuditEntry>;
  return typeof row.at === "number" && Number.isSafeInteger(row.at) && row.at > 0 && row.at <= 8.64e15 &&
    (row.direction === "incoming" ? row.result === "admitted" || row.result === "ignored" :
      row.direction === "outgoing" && row.result === "sent") &&
    (row.chat === null || typeof row.chat === "string") && (row.sender === null || typeof row.sender === "string") &&
    (row.preview === undefined || (row.result !== "ignored" && typeof row.preview === "string")) &&
    (row.reason === undefined || typeof row.reason === "string");
}

export class TelegramAudit {
  private entries: TelegramAuditEntry[] = [];
  private unreadable = false;
  private writeFailed = false;

  constructor(private file: string, private now: () => number) {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(saved) || !saved.every(isEntry)) throw new Error("Invalid Telegram audit log.");
      this.entries = this.recent(saved);
      if (this.entries.length !== saved.length) this.persist();
    } catch (error) {
      this.unreadable = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private recent(rows: TelegramAuditEntry[]) {
    const earliest = this.now() - HISTORY_AGE;
    // Ignored traffic has a separate limit so it cannot evict the authorized history.
    const counts = { ignored: 0, activity: 0 };
    return rows.filter(row => {
      if (row.at < earliest) return false;
      const group = row.result === "ignored" ? "ignored" : "activity";
      return ++counts[group] <= GROUP_LIMIT;
    });
  }

  record(entry: Omit<TelegramAuditEntry, "at">) {
    const preview = entry.result !== "ignored" && entry.preview
      ? entry.preview.replace(/\/accept\s+[a-f0-9]{12}(?![a-f0-9])/gi, "/accept [code hidden]").slice(0, PREVIEW_LIMIT)
      : undefined;
    this.entries = this.recent([{ ...entry, preview, at: this.now() }, ...this.entries]);
    this.persist();
  }

  expire() {
    const earliest = this.now() - HISTORY_AGE;
    if (!this.entries.some(entry => entry.at < earliest)) return;
    this.entries = this.recent(this.entries);
    this.persist();
  }

  private persist() {
    if (this.unreadable) return;
    try {
      privateJson(this.file, this.entries);
      this.writeFailed = false;
    } catch {
      this.writeFailed = true;
    }
  }

  snapshot() {
    const warning = this.unreadable ? "The saved message log could not be read. Showing new entries from this service session." :
      this.writeFailed ? "The message log could not be saved. Recent entries may be lost when the service restarts." : undefined;
    return { entries: this.recent(this.entries).sort((a, b) => b.at - a.at), ...(warning ? { warning } : {}) };
  }
}
