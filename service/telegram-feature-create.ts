import { join } from "node:path";
import { appHome, underTest } from "./paths.ts";
import { TelegramInputError } from "./telegram-commands.ts";

const unconfirmed = "The local IDE did not confirm creation. Check /agents before trying again.";
const errors: Record<string, string> = {
  "owner-unavailable": "The local IDE owner is unavailable. Open the IDE before trying again.",
  "space-unavailable": "The local IDE space list is unavailable.",
  "space-not-found": "This space is unavailable in the local IDE.",
  "window-unavailable": "The local IDE is unavailable. Open the IDE before trying again.",
  "invalid-title": "Enter a Feature name of one to eighty characters.",
  "open-failed": "The IDE could not create the Feature. Check the space and its Feature Assistant settings.",
};

export async function createTelegramFeature(
  space: string, name: string, allowed: () => boolean,
): Promise<{ id: string; pending?: boolean }> {
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(space) || space === "." || space === "..")
    throw new TelegramInputError("Choose a space in the local IDE.");
  name = name.trim();
  if (!name || [...name].length > 80 || name.includes("\0"))
    throw new TelegramInputError(errors["invalid-title"]);
  if (underTest()) throw new Error("Tests must use a fake Feature creator.");
  if (!allowed()) throw new TelegramInputError("Telegram access to this space has changed.");

  const helper = join(appHome(), "mods", "workspace-launchers", "bin", "workspace-state");
  let reply: Record<string, unknown> | null;
  let exit: number;
  try {
    const proc = Bun.spawn(["python3", helper, "feature-create-open", JSON.stringify({ space, name })], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore", signal: AbortSignal.timeout(40_000),
    });
    const [stdout, status] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    reply = JSON.parse(stdout);
    exit = status;
  } catch {
    throw new TelegramInputError(unconfirmed);
  }
  if (exit !== 0) {
    const code = reply?.code;
    throw new TelegramInputError(typeof code === "string" && Object.hasOwn(errors, code) ? errors[code] : unconfirmed);
  }
  const id = reply?.id;
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id) || reply?.space !== space || reply.request !== id)
    throw new TelegramInputError(unconfirmed);
  if (reply.pending === true) return { id, pending: true };
  if (reply.opened === true && typeof reply.terminal === "string" && reply.terminal) return { id };
  throw new TelegramInputError(unconfirmed);
}
