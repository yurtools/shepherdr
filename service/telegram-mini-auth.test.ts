import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelegramMiniAuth } from "./telegram-mini-auth.ts";
import { TelegramSettings } from "./telegram-settings.ts";

const BOT = "123456:abcdefghijk0123456789lmnop";
const SECOND_BOT = "123457:abcdefghijk0123456789lmnop";
const OWNER = "owner@tailnet.test";
const TIME = 1_900_000_000_000;

function signed(token: string, fields: Record<string, string>) {
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  const data = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1)
    .map(([key, value]) => key + "=" + value).join("\n");
  const hash = createHmac("sha256", key).update(data).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

function proof(token = BOT, id = 123, at = TIME, query = "query-id") {
  return signed(token, {
    user: JSON.stringify({ id, first_name: "A&B" }), auth_date: String(at / 1000),
    query_id: query, signature: "sample-signature", start_param: "question-sample",
  });
}

function fixture() {
  const file = join(mkdtempSync(join(tmpdir(), "shep-mini-auth-")), "telegram.json");
  const settings = new TelegramSettings(file);
  let now = TIME;
  const auth = new TelegramMiniAuth(settings, () => now);
  return { auth, settings, file, advance: (ms: number) => { now += ms; } };
}

test("Telegram Mini App authenticates the configured user, binds a session to the owner and rejects replay", () => {
  const { auth, settings, advance } = fixture();
  settings.save(null, { mode: "enabled", token: BOT, target: "123", miniUser: "123" });
  const launch = proof();
  const session = auth.login(launch, ["one"], OWNER);
  expect(session).toMatch(/^[a-f0-9]{64}$/);
  expect(auth.actor(session, "someone@tailnet.test")).toBeNull();
  const actor = auth.actor(session, OWNER)!;
  expect(actor.userId).toBe("123");
  expect(auth.route(actor, "one")?.target).toBe("123");
  expect(auth.route(actor, "not-in-initial-grant")).toBeNull();
  expect(() => auth.login(launch, ["one"], OWNER)).toThrow("already been used");
  const reordered = [...new URLSearchParams(launch)].reverse();
  expect(() => auth.login(new URLSearchParams(reordered).toString(), ["one"], OWNER)).toThrow("already been used");
  advance(30 * 60_000);
  expect(auth.actor(session, OWNER)).toBeNull();
  expect(auth.route(actor, "one")).toBeNull();
});

test("Telegram Mini App rejects tampering, stale proofs and ambiguous fields", () => {
  const { auth, settings } = fixture();
  settings.save(null, { mode: "enabled", token: BOT, target: "123", miniUser: "123" });
  const launch = proof();
  const tampered = new URLSearchParams(launch);
  tampered.set("start_param", "task-different");
  expect(() => auth.login(tampered.toString(), ["one"], OWNER)).toThrow("do not have Mini App access");
  expect(() => auth.login(proof(SECOND_BOT), ["one"], OWNER)).toThrow("do not have Mini App access");
  expect(() => auth.login(proof(BOT, 456), ["one"], OWNER)).toThrow("do not have Mini App access");
  expect(() => auth.login(proof(BOT, 123, TIME - 300_000), ["one"], OWNER)).toThrow("could not be verified");
  expect(() => auth.login(proof(BOT, 123, TIME + 31_000), ["one"], OWNER)).toThrow("could not be verified");
  expect(() => auth.login(launch + "&hash=" + new URLSearchParams(launch).get("hash"), ["one"], OWNER)).toThrow("could not be verified");
  expect(() => auth.login(launch + "&user=%7B%7D", ["one"], OWNER)).toThrow("could not be verified");
  expect(() => auth.login(signed(BOT, { auth_date: String(TIME / 1000), user: '{"id":"123"}' }), ["one"], OWNER)).toThrow("could not be verified");
  expect(() => auth.login(signed(BOT, { auth_date: String(TIME / 1000), user: '{"id":123,"is_bot":true}' }), ["one"], OWNER)).toThrow("could not be verified");
  expect(() => auth.login(signed(BOT, { auth_date: String(TIME / 1000), user: '{"id":123}', query_id: "hidden\nfield=value" }), ["one"], OWNER)).toThrow("could not be verified");
});

test("mini user settings preserve channel and scope boundaries, and session scopes revoke on change", () => {
  const { auth, settings } = fixture();
  settings.save(null, { mode: "enabled", token: BOT, target: "-1001234" });
  expect(settings.miniRoute("inherit")).toBeNull();
  settings.save(null, { mode: "enabled", miniUser: "123" });
  settings.save("other-channel", { mode: "inherit", target: "-1002255" });
  settings.save("muted-mini", { mode: "inherit", miniUser: "" });
  settings.save("operator-456", { mode: "inherit", target: "-1002255", miniUser: "456" });
  expect(settings.miniRoute("inherit")).toMatchObject({ target: "-1001234", miniUser: "123" });
  expect(settings.miniRoute("other-channel")).toBeNull();
  expect(settings.miniRoute("muted-mini")).toBeNull();
  expect(() => settings.save("bad", { mode: "inherit", target: "456", miniUser: "123" })).toThrow("must match");
  const scopes = ["inherit", "other-channel", "muted-mini", "operator-456"];
  const session = auth.login(proof(), scopes, OWNER);
  const actor = auth.actor(session, OWNER)!;
  expect(auth.route(actor, "operator-456")).toBeNull();
  expect(auth.route(actor, "inherit")).not.toBeNull();
  settings.save("other-channel", { mode: "inherit", miniUser: "123" });
  expect(auth.route(actor, "other-channel")).toBeNull();
  settings.save(null, { mode: "enabled", token: SECOND_BOT });
  expect(auth.route(actor, "inherit")).toBeNull();
  expect(auth.actor(session, OWNER)).toBeNull();
});

test("Mini App retains its latest follow cutoff when pushes pause or settings reload", () => {
  const { settings, file } = fixture();
  settings.save(null, { mode: "enabled", token: BOT, target: "123", miniUser: "123" });
  const route = settings.route("inherit")!;
  expect(settings.lastFollowedAt(route)).toBeNull();
  settings.follow(route, TIME);
  settings.follow(route, null);
  expect(settings.followingSince(route)).toBeNull();
  expect(settings.lastFollowedAt(route)).toBe(TIME);
  expect(new TelegramSettings(file).lastFollowedAt(route)).toBe(TIME);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8")).toContain("followed");
  expect(JSON.stringify(settings.view(null))).not.toContain(BOT);
  settings.follow(route, TIME + 1000);
  settings.follow(route, TIME + 2000);
  expect(settings.lastFollowedAt(route)).toBe(TIME + 1000);
});
