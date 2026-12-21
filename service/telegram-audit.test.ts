import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelegramAudit } from "./telegram-audit.ts";

test("ignored messages cannot crowd out authorized Telegram history", () => {
  const dir = mkdtempSync(join(tmpdir(), "telegram-audit-"));
  try {
    let now = 1_900_000_000_000;
    const file = join(dir, "audit.json");
    const log = new TelegramAudit(file, () => now);
    log.record({ direction: "outgoing", result: "sent", chat: "10", sender: null, preview: "Send /accept 012345abcdef" });
    for (let i = 0; i < 105; i++) {
      now++;
      log.record({ direction: "incoming", result: "ignored", chat: "11", sender: "11", reason: "Unconfigured chat", preview: "Untrusted content" });
    }
    const afterRestart = new TelegramAudit(file, () => now).snapshot();
    expect(afterRestart.entries).toHaveLength(101);
    expect(afterRestart.entries[0]).toMatchObject({ at: now, result: "ignored", sender: "11" });
    expect(afterRestart.entries.at(-1)?.preview).toBe("Send /accept [code hidden]");
    expect(readFileSync(file, "utf8")).not.toMatch(/012345abcdef|Untrusted content/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    now += 8 * 86_400_000;
    log.expire();
    expect(log.snapshot().entries).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("an unreadable Telegram audit file is preserved while new activity is visible", () => {
  const dir = mkdtempSync(join(tmpdir(), "telegram-audit-"));
  try {
    const file = join(dir, "audit.json");
    writeFileSync(file, "interrupted data");
    const log = new TelegramAudit(file, Date.now);
    log.record({ direction: "incoming", result: "admitted", chat: "10", sender: "10", preview: "/start" });
    expect(log.snapshot().warning).toContain("could not be read");
    expect(log.snapshot().entries).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe("interrupted data");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
