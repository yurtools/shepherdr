// Persistent workspace services belong to the tab controller's lifetime, not
// its visual description. Native mods run in independent JavaScript contexts.
import { exec, shared, setShared, readTextFile } from "herdr";
import { workspaceCall, watchTerminalClipboard } from "./workspace-store.js";
import { watchRoleInstructions } from "./role-launch.js";
import { watchBrowserTabs } from "./workspace-browser.js";
import { roleRestartCall } from "./core/role-restart.js";
import { sweep, spacesWithChats as spaces } from "./parked.js";
import { watchNewSpaces } from "./coordinator.js";
import { startTick, tickOnChange } from "./tick.js";
import { startInbox } from "./inbox.js";
import { serveRemote } from "./secrets.js";
import { watchService } from "./service.js";
import { startBridge } from "./bridge.js";
import { toast, plainError } from "./ui.js";
import { watchViews } from "./usage.js";
import { dirsReady } from "./dirs.js";
import { watchNativeSwitches } from "./native-switch-controller.js";
import { watchFeatures } from "./features.js";
import { watchSessionHistory } from "./session-history.js";
import { watchArtifactTabNames } from "./artifact-tabs.js";

export function startWorkspaceRuntime(cx) {
  // Observe interrupted restart receipts once after controller creation.
  // This never submits a restart or stops a live agent.
  cx.spawn(async () => {
    try { await roleRestartCall(argv => exec(argv[0], argv.slice(1)), { op: 'startup' }); }
    catch {} // Explicit Inspect retains the owner error; startup stays usable.
  });
  watchRoleInstructions(cx);
  watchTerminalClipboard(cx,e=>toast({title:"Clipboard action failed",body:plainError(e),level:"error"}));
  watchBrowserTabs(cx, e => toast({ title: "Browser did not open", body: plainError(e), level: "error" }));
  const closeFeatures = watchFeatures(cx, e => toast({ title: "Feature did not open", body: plainError(e), level: "error" }));
  watchSessionHistory(cx, e => toast({ title: "Session did not open", body: plainError(e), level: "error" }));
  watchArtifactTabNames(cx);
  const closeSwitches = watchNativeSwitches(cx, e => toast({ title: "View didn't switch", body: plainError(e), level: "error" }), { workspaceCall });
  // Agents parked behind a chat whose tab or space closed end, as their pane would have (the
  // Agents list did this; the layout has none now).
  cx.timer.every(5000, () => sweep());
  // Shepherdr's service, which does the background work while it runs (lib/service.js).
  watchService(cx);
  // The person's pins, sidebar sections, icons and Notify, in step with the web app (lib/bridge.js).
  startBridge(cx);
  // Tasks' queue and merge watcher (mods/tasks owns it): left to the service while it runs.
  startTick(cx);
  // What needs the person, for Tasks' "Needs you" and the red counts (inbox.js).
  const inboxWait = startInbox(cx);
  // Usage insights (lib/usage.js, the insights add-on): the space and tab shown, and the time on each.
  watchViews(cx);
  // The add-ons switched off (lib/addons.js): Everywhere's "off" in ~/.config/shepherdr/settings.json, as
  // the settings window last saved it (or pushed it here), into shared state the mods read.
  dirsReady().then((d) => readTextFile(d.settings)).then((s) => {
    const list = JSON.parse(s ?? "{}")?.everywhere?.off;
    const want = Array.isArray(list) ? list : [];
    if (JSON.stringify(want) !== JSON.stringify(shared("addons.off") ?? [])) setShared("addons.off", want);
  }).catch(() => {});
  return {
    // Reconciliation remains render-triggered, preserving event cadence and
    // current native snapshots. Startup never runs again on a redraw.
    reconcile(cx) { serveRemote(); tickOnChange(cx); watchNewSpaces(spaces()); },
    dispose() { inboxWait?.dispose(); closeFeatures?.(); closeSwitches?.(); },
  };
}
