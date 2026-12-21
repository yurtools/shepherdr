import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { writable } from "./paths.ts";

type Mode = "inherit" | "enabled" | "disabled";
type Layer = { mode: Mode; token: string | null; target: string | null; screenshots: boolean | null; miniUser: string | null };
export type TelegramFocus = { space: string; agent: string; since: number };
type Settings = { everywhere: Layer; spaces: Record<string, Layer>; following: Record<string, number>; followed: Record<string, number>; focus: Record<string, TelegramFocus> };
export type TelegramRoute = { token: string; target: string; screenshots: boolean };
export type TelegramMiniRoute = TelegramRoute & { miniUser: string };

const EMPTY: Layer = { mode: "inherit", token: null, target: null, screenshots: null, miniUser: null };
const OFF: Layer = { ...EMPTY, mode: "disabled" };
const TOKEN = /^\d{5,20}:[a-zA-Z0-9_-]{20,120}$/;
const TARGET = /^-?[1-9]\d{0,15}$/;
const SPACE = /^[\w.-]{1,160}(?:\/[\w.-]{1,160})?$/;
const RECIPIENT = /^\d{5,20}\/-?[1-9]\d{0,15}$/;
const recipient = (route: TelegramRoute) => `${route.token.split(":")[0]}/${route.target}`;
const targetId = (value: string) => TARGET.test(value) && Number.isSafeInteger(Number(value));
const userId = (value: string) => targetId(value) && !value.startsWith("-");

function followTimes(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw).filter(
    ([key, at]) => RECIPIENT.test(key) && typeof at === "number" && Number.isSafeInteger(at) && at > 0,
  ));
}

function focusedChats(raw: unknown): Record<string, TelegramFocus> {
  const entries: [string, TelegramFocus][] = [];
  if (!raw || typeof raw !== "object") return {};
  for (const [key, value] of Object.entries(raw)) {
    const focus = value as Partial<TelegramFocus> | undefined;
    if (!RECIPIENT.test(key) || key.includes("/-") || !focus ||
        typeof focus.space !== "string" || !SPACE.test(focus.space) ||
        typeof focus.agent !== "string" || !/^a[0-9a-f]{12}$/.test(focus.agent) ||
        typeof focus.since !== "number" || !Number.isSafeInteger(focus.since) || focus.since <= 0) continue;
    entries.push([key, { space: focus.space, agent: focus.agent, since: focus.since }]);
  }
  return Object.fromEntries(entries);
}

export function privateJson(file: string, value: unknown) {
  const path = writable(file);
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function layer(value: unknown, global: boolean): Layer {
  if (typeof value !== "object" || !value) throw new Error("Invalid Telegram settings.");
  const next = value as Layer;
  const miniUser = next.miniUser ?? null;
  if ((!["enabled", "disabled"].includes(next.mode) && (global || next.mode !== "inherit")) ||
      (next.token !== null && (typeof next.token !== "string" || !TOKEN.test(next.token))) ||
      (next.target !== null && (typeof next.target !== "string" || !targetId(next.target))) ||
      (next.screenshots !== null && typeof next.screenshots !== "boolean") ||
      (miniUser !== null && miniUser !== "" && (typeof miniUser !== "string" || !userId(miniUser)))) throw new Error("Invalid Telegram settings.");
  return { mode: next.mode, token: next.token, target: next.target, screenshots: next.screenshots, miniUser };
}

export class TelegramSettings {
  private config: Settings = { everywhere: OFF, spaces: {}, following: {}, followed: {}, focus: {} };
  private broken = false;

  constructor(private file: string) {
    try {
      const stored = JSON.parse(readFileSync(file, "utf8"));
      if (!stored.spaces || typeof stored.spaces !== "object" || Array.isArray(stored.spaces)) throw new Error();
      this.config = {
        everywhere: layer(stored.everywhere, true),
        following: followTimes(stored.following),
        followed: { ...followTimes(stored.followed), ...followTimes(stored.following) },
        focus: focusedChats(stored.focus),
        spaces: Object.fromEntries(Object.entries(stored.spaces).map(([key, value]) => {
          if (!SPACE.test(key)) throw new Error();
          return [key, layer(value, false)];
        })),
      };
    } catch (error) {
      this.broken = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private own(space: string | null) {
    return space === null ? this.config.everywhere : Object.hasOwn(this.config.spaces, space) ? this.config.spaces[space] : EMPTY;
  }

  private resolved(space: string | null) {
    const global = this.config.everywhere;
    const own = this.own(space);
    const enabled = (own.mode === "inherit" ? global.mode : own.mode) === "enabled";
    const token = own.token ?? global.token;
    const target = own.target ?? global.target;
    const sameRecipient = global.token === token && global.target === target;
    const screenshots = own.screenshots ?? (sameRecipient && global.screenshots === true);
    const operator = own.miniUser ?? (sameRecipient ? global.miniUser : null);
    const miniUser = operator && target && (target.startsWith("-") || operator === target) ? operator : null;
    return { enabled, token, target, screenshots, miniUser };
  }

  view(space: string | null) {
    if (this.broken) throw new Error("Telegram settings could not be read.");
    const { mode, target, token, screenshots, miniUser } = this.own(space);
    const effective = this.resolved(space);
    return {
      ok: true as const,
      settings: { mode, target, hasToken: !!token, screenshots, miniUser },
      effective: { enabled: effective.enabled, target: effective.target, hasToken: !!effective.token, screenshots: effective.screenshots, miniUser: effective.miniUser },
    };
  }

  save(space: string | null, value: unknown) {
    if (this.broken) throw new Error("Telegram settings could not be read.");
    if (space !== null && !SPACE.test(space)) throw new Error("Invalid space.");
    if (typeof value !== "object" || !value || Array.isArray(value)) throw new Error("Enter Telegram settings.");
    const body = value as Record<string, unknown>;
    const own = this.own(space);
    const mode = body.mode === "inherit" && space === null ? "disabled" : body.mode;
    if (mode !== "enabled" && mode !== "disabled" && (mode !== "inherit" || space === null)) throw new Error("Choose a Telegram setting.");
    const token = body.token === undefined ? own.token : body.token === null ? null : typeof body.token === "string" ? body.token.trim() : false;
    if (token !== null && (typeof token !== "string" || !TOKEN.test(token))) throw new Error("Enter the bot token from BotFather.");
    const target = body.target === undefined ? own.target : body.target === null ? null : typeof body.target === "string" ? body.target.trim() : false;
    if (target !== null && (typeof target !== "string" || !targetId(target))) throw new Error("Enter a numeric Telegram chat or channel ID.");
    const screenshots = body.screenshots === undefined ? own.screenshots : body.screenshots;
    if (screenshots !== null && typeof screenshots !== "boolean") throw new Error("Choose whether to allow screenshots.");

    const miniUser = body.miniUser === undefined ? own.miniUser : body.miniUser === null ? null
      : typeof body.miniUser === "string" ? body.miniUser.trim() : false;
    if (miniUser !== null && miniUser !== "" && (typeof miniUser !== "string" || !userId(miniUser)))
      throw new Error("Enter a positive numeric Telegram user ID for the Mini App.");
    const resolvedTarget = target ?? (space !== null ? this.config.everywhere.target : null);
    if (miniUser && resolvedTarget && !resolvedTarget.startsWith("-") && miniUser !== resolvedTarget)
      throw new Error("For a private chat, the Mini App user ID must match the chat ID.");

    const next = { ...this.config, spaces: { ...this.config.spaces } };
    const saved: Layer = { mode, token, target, screenshots, miniUser };
    if (mode === "enabled" && (!(token ?? (space !== null && next.everywhere.token)) || !(target ?? (space !== null && next.everywhere.target)))) {
      throw new Error("Set a bot token and chat or channel ID before enabling Telegram.");
    }
    if (space === null) next.everywhere = saved;
    else if (mode === "inherit" && !token && !target && screenshots === null && miniUser === null) delete next.spaces[space];
    else Object.defineProperty(next.spaces, space, { value: saved, enumerable: true, writable: true, configurable: true });
    privateJson(this.file, next);
    this.config = next;
    return this.view(space);
  }

  route(space: string | null): TelegramRoute | null {
    const { enabled, token, target, screenshots } = this.resolved(space);
    return !this.broken && enabled && token && target ? { token, target, screenshots } : null;
  }

  miniRoute(space: string | null): TelegramMiniRoute | null {
    const { enabled, token, target, screenshots, miniUser } = this.resolved(space);
    return !this.broken && enabled && token && target && miniUser ? { token, target, screenshots, miniUser } : null;
  }

  active() {
    return !this.broken && (!!this.route(null) || Object.keys(this.config.spaces).some(space => this.route(space)));
  }

  followingSince(route: TelegramRoute) {
    return this.config.following[recipient(route)] ?? null;
  }

  lastFollowedAt(route: TelegramRoute) {
    return this.config.followed[recipient(route)] ?? null;
  }

  focusFor(route: TelegramRoute): TelegramFocus | undefined {
    return this.config.focus[recipient(route)];
  }

  setFocus(route: TelegramRoute, value?: TelegramFocus) {
    if (this.broken) throw new Error("Telegram settings could not be read.");
    if (route.target.startsWith("-")) throw new Error("Feature dialogs require a private chat.");
    const key = recipient(route);
    if (!value && !this.config.focus[key]) return;
    const focus = { ...this.config.focus };
    if (value) focus[key] = value;
    else delete focus[key];
    const next = { ...this.config, focus };
    privateJson(this.file, next);
    this.config = next;
  }

  follow(route: TelegramRoute, since: number | null) {
    if (this.broken) throw new Error("Telegram settings could not be read.");
    if ((this.followingSince(route) !== null) === (since !== null)) return;
    const key = recipient(route);
    const following = { ...this.config.following };
    if (since === null) delete following[key];
    else following[key] = since;
    const followed = since === null ? this.config.followed : { ...this.config.followed, [key]: since };
    const next = { ...this.config, following, followed };
    privateJson(this.file, next);
    this.config = next;
  }

  redact(text: string) {
    return text.replace(/\b\d{5,20}:[a-zA-Z0-9_-]{20,120}\b/g, "[bot token]");
  }
}
