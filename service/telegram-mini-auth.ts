import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { TelegramMiniRoute, TelegramSettings } from "./telegram-settings.ts";

const PROOF_AGE = 5 * 60 * 1000;
const CLOCK_SKEW = 30 * 1000;
const SESSION_AGE = 30 * 60 * 1000;
const MAX_PROOF_SIZE = 16 * 1024;
const MAX_SESSIONS = 256;
const MAX_PROOFS = 2048;
const TOKEN = /^[a-f0-9]{64}$/;

function verifyEnvelope(initData: string, now: number) {
  if (!initData || initData.length > MAX_PROOF_SIZE) return null;
  const fields = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(initData)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || fields.has(key) || /[\r\n]/.test(value)) return null;
    fields.set(key, value);
  }
  const hash = fields.get("hash") ?? "", date = fields.get("auth_date") ?? "";
  if (!TOKEN.test(hash) || !/^\d{1,12}$/.test(date)) return null;
  const authAt = Number(date) * 1000;
  if (now - authAt >= PROOF_AGE || authAt - now > CLOCK_SKEW) return null;

  let user: { id?: unknown; is_bot?: unknown };
  try { user = JSON.parse(fields.get("user") ?? "null"); }
  catch { return null; }
  if (!user || typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id < 1 || user.is_bot === true) return null;

  fields.delete("hash");
  const data = [...fields.keys()].sort().map(key => `${key}=${fields.get(key)}`).join("\n");
  return { userId: String(user.id), hash, data, expires: authAt + PROOF_AGE };
}

function signatureMatches(proof: NonNullable<ReturnType<typeof verifyEnvelope>>, token: string) {
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", key).update(proof.data).digest();
  return timingSafeEqual(hash, Buffer.from(proof.hash, "hex"));
}

export type TelegramMiniActor = {
  readonly userId: string;
  readonly token: string;
  readonly expires: number;
  readonly destinations: ReadonlyMap<string, string>;
};

export class TelegramMiniAuth {
  private sessions = new Map<string, { owner: string; actor: TelegramMiniActor }>();
  private proofs = new Map<string, number>();

  constructor(private settings: TelegramSettings, private now = Date.now) {}

  login(initData: string, spaces: string[], owner: string): string {
    const now = this.now();
    const proof = verifyEnvelope(initData, now);
    if (!owner || !proof)
      throw new Error("Telegram sign-in could not be verified. Close the Mini App and reopen it from Telegram.");
    this.prune(now);
    if (this.proofs.has(proof.hash))
      throw new Error("This Telegram sign-in has already been used. Close the Mini App and reopen it from Telegram.");

    const candidates = new Map<string, Map<string, string>>();
    for (const space of spaces) {
      const route = this.settings.miniRoute(space);
      if (!route || route.miniUser !== proof.userId) continue;
      const destinations = candidates.get(route.token) ?? new Map();
      destinations.set(space, route.target);
      candidates.set(route.token, destinations);
    }
    for (const [token, destinations] of candidates) {
      if (!signatureMatches(proof, token)) continue;
      if (this.sessions.size >= MAX_SESSIONS || this.proofs.size >= MAX_PROOFS)
        throw new Error("Telegram sign-in is busy. Try opening the Mini App again in a few minutes.");
      const session = randomBytes(32).toString("hex");
      this.proofs.set(proof.hash, proof.expires);
      this.sessions.set(session, { owner, actor: { token, userId: proof.userId, expires: now + SESSION_AGE, destinations } });
      return session;
    }
    throw new Error("This Telegram user and bot do not have Mini App access to any configured space.");
  }

  actor(session: string, owner: string) {
    if (!TOKEN.test(session)) return null;
    const result = this.sessions.get(session);
    if (!result || result.owner !== owner) return null;
    if (![...result.actor.destinations.keys()].some(space => this.route(result.actor, space))) {
      this.sessions.delete(session);
      return null;
    }
    return result.actor;
  }

  route(actor: TelegramMiniActor, space: string): TelegramMiniRoute | null {
    if (actor.expires <= this.now() || !actor.destinations.has(space)) return null;
    const route = this.settings.miniRoute(space);
    return route?.miniUser === actor.userId && route.token === actor.token && route.target === actor.destinations.get(space)
      ? route : null;
  }

  private prune(now: number) {
    for (const [hash, expires] of this.proofs) if (expires <= now) this.proofs.delete(hash);
    for (const [key, { actor }] of this.sessions) if (actor.expires <= now) this.sessions.delete(key);
  }
}
