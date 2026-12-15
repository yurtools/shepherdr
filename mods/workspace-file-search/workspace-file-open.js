import { exec, focused, panes, run, setShared, shared, spaces } from "herdr";

export function fileTab(context) {
  const space = spaces().find(s => s.active);
  if (!space || space.id !== context.space || (space.machine ?? null) !== context.on) return null;
  const active = space.tabs?.find(t => t.active);
  if (active) return active.id;
  const focus = focused();
  return focus?.space === space.id && space.tabs?.some(t => t.id === focus.tab) ? focus.tab : null;
}

export async function openWorkspaceFile(context, tab, path, another = false) {
  if (!tab || fileTab(context) !== tab) throw Error("The selected tab changed.");
  const all = panes(), target = !another && all.find(p => p.tab === tab && p.mod === "workspace-document");
  const file = context.cwd.replace(/[\\/]$/, "") + "/" + path;
  const args = { file, root: context.cwd, space: context.space, on: context.on };
  if (target) {
    setShared("workspace.document.open", { pane: target.pane, ...args, at: Date.now() });
    run("pane.focus", { pane: target.pane });
    return;
  }
  const anchor = all.find(p => p.tab === tab && p.focused) ?? all.find(p => p.tab === tab);
  const slot = `doc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const props = { ...args, slot }, mod = "workspace-document";
  const placement = anchor ? { pane: anchor.pane, direction: "right", mod, props }
    : { space: context.space, name: path.split("/").at(-1), mod, props };
  const result = await exec("herdr-app", ["do", anchor ? "pane.split" : "tab.new", JSON.stringify(placement)]);
  const out = JSON.parse(result.stdout || "{}");
  if (result.code !== 0 || !out.pane) throw Error(out.error ?? result.stderr ?? "Document pane did not open");
  setShared("workspace.documents", { ...(shared("workspace.documents") ?? {}), [slot]: out.pane });
}
