import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execTemplate } from "./spaces.ts";

// #1051: a space's Assistant started from the web ran the stock template's `claude`, whatever Settings › Agents chose.
// A hub whose machine.exec runs here, with HOME a throwaway (its templates folder) and PATH only the CLIs given.
function machine(clis: string[]) {
  const home = mkdtempSync(join(tmpdir(), "shep-assistant-start-")), bin = join(home, "bin"), dir = join(home, ".config", "herdr-core", "templates");
  mkdirSync(bin); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "assistant.md"), "---\nname: assistant\ndescription: The Assistant\ncommand: claude\n---\nYou are the Assistant.\n");
  for (const c of clis) { writeFileSync(join(bin, c), "#!/bin/sh\n"); chmodSync(join(bin, c), 0o755); }
  const calls: any[] = [];
  const hub: any = {
    call: async (_: string, a: { argv: string[] }) => {
      calls.push(a);
      // hermetic: where agents install system-wide (core/clean-env.js AGENT_PATH) left out, this VM has them there
      if (a.argv[0] === "sh" && a.argv[2]?.includes("command -v")) {
        return { code: clis.includes(a.argv.at(-1)!) ? 0 : 1, stdout: "", stderr: "" };
      }
      const argv = a.argv[0]==="herdr-task"?["/usr/bin/python3",fileURLToPath(new URL("../mods/tasks/bin/herdr-task",import.meta.url)),...a.argv.slice(1)]:a.argv.map((x) => x.replace(":/opt/homebrew/bin:/usr/local/bin", ""));
      const p = Bun.spawnSync(argv, { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
      const b64 = (x: Uint8Array) => Buffer.from(x).toString("base64");
      return { code: p.exitCode, stdout: b64(p.stdout), stderr: b64(p.stderr) };
    },
  };
  const made = () => readdirSync(dir).filter((f) => f !== "assistant.md").map((f) => readFileSync(join(dir, f), "utf8"));
  return { hub, made, home, calls };
}
const commandOf = (file: string) => /^command:(.*)$/m.exec(file)?.[1] ?? "";

test("the Assistant runs the agent its settings choose, with its model, effort and permissions", async () => {
  const { hub, made } = machine(["codex"]);
  const t = await execTemplate(hub, "assistant", null, { agent: "codex", model: "gpt-5.5", effort: "high", fast: false, perm: "full" });
  const [file] = made();
  expect(commandOf(file)).toContain("exec env -u CODEX_HOME");
  expect(commandOf(file)).toContain("codex --no-daemon -m gpt-5.5");
  expect(commandOf(file)).toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(commandOf(file)).not.toMatch(/exec claude/);
  expect(t.words).toStartWith("You are the Assistant.\n\n## Tooling");
});

test("an Assistant template without a command uses the configured agent and includes Tooling", async () => {
  const { hub, home, made } = machine(["codex"]);
  writeFileSync(join(home, ".config/herdr-core/templates/assistant.md"), "---\nname: assistant\n---\nYou are the Assistant.\n");
  const template = await execTemplate(hub, "assistant", null, { agent: "codex" });
  expect(commandOf(made()[0])).toContain("codex --no-daemon");
  expect(template.words).toContain("## Tooling");
});

test("no choice: the template's own command, as before", async () => {
  const { hub, made } = machine(["claude"]);
  await execTemplate(hub, "assistant", null, null);
  expect(commandOf(made()[0])).toMatch(/exec claude\s*$/);
});

test("the chosen agent missing there: the template's own; neither there: a plain refusal, never a dead start", async () => {
  const a = machine(["claude"]);
  await execTemplate(a.hub, "assistant", null, { agent: "codex", model: null, effort: null, fast: false, perm: "auto" });
  expect(commandOf(a.made()[0])).toMatch(/exec claude\s*$/);
  const b = machine([]);
  await expect(execTemplate(b.hub, "assistant", null, { agent: "codex", perm: "full" })).rejects.toThrow("Codex isn't installed on this computer");
  expect(b.made()).toEqual([]);
});

test('a web-started Assistant receives global instructions followed by the space addition without changing the global template',async()=>{
 const {hub,made}=machine(['claude']);const t=await execTemplate(hub,'assistant',null,null,'Space-only instruction with literal $(printf ignored)');
 const file=made()[0];expect(t.words).toContain('You are the Assistant.\n\n## Space-specific instructions\n\nSpace-only instruction');expect(file).toContain('literal $(printf ignored)');expect(file.indexOf('You are the Assistant.')).toBeLessThan(file.indexOf('Space-only instruction'));
});

test("a linked web Assistant gets its owner's built-in and applicable skill paths in its first message", async () => {
  const { hub, home, calls, made } = machine(["claude"]);
  const settingsDir = join(home, ".herdr");
  const guideDir = join(home, ".config/herdr-core/tooling/shepherdr");
  mkdirSync(guideDir, { recursive: true });
  writeFileSync(join(guideDir, "SKILL.md"), "---\ndescription: Use the owner’s Shepherdr procedures.\n---\n");
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(join(settingsDir, "shepherdr.json"), JSON.stringify({
    everywhere: { instructions: { common: "Use shared verification." }, tooling: [{ name: "Everywhere guide", path: "~/guides/everywhere.md" }] },
    spaces: {
      project: { instructions: { common: "Use project branches." }, tooling: [
        { name: "Project guide", path: "~/guides/project.md", description: "Use for project coordination.", roles: ["coordinator"] },
        { name: "Worker guide", path: "~/guides/worker.md", roles: ["worker"] },
      ] },
      other: { tooling: [{ name: "Other guide", path: "~/guides/other.md" }] },
    },
  }));

  const t = await execTemplate(hub, "assistant", "destination", null, "Space-only instructions.", { space: "project", folder: home });
  expect(t.words).toStartWith([
    "You are the Assistant.", "## Common instructions", "Use shared verification.",
    "## Common instructions for this space", "Use project branches.",
    "## Space-specific instructions", "Space-only instructions.", "## Tooling",
  ].join("\n\n"));
  expect(t.words).toContain(join(home, ".config/herdr-core/tooling/shepherdr/SKILL.md"));
  expect(t.words).toContain(join(home, "guides/everywhere.md"));
  expect(t.words).toContain(join(home, "guides/project.md"));
  expect(t.words).toContain('"description": "Use the owner’s Shepherdr procedures."');
  expect(t.words).toContain('"description": "Use for project coordination."');
  expect(t.words).not.toMatch(/Worker guide|Other guide/);
  expect(made()[0]).toContain(t.words);
  expect(calls.find(c => c.argv.includes("--launch-context"))).toMatchObject({ on: "destination" });
});

test('remote account selection uses destination profile metadata and refuses missing CLI or deleted profiles', async () => {
  const m = machine(['codex']);
  const data = join(m.home, '.config/herdr-app/data'), account = join(m.home, 'destination account');
  mkdirSync(data, { recursive: true }); mkdirSync(account);
  writeFileSync(join(data, 'agent-profiles.json'), JSON.stringify({ profiles: [{ id: 'two', agent: 'codex', home: account }] }));
  await execTemplate(m.hub, 'assistant', 'destination', { agent: 'codex', profile: 'two', model: 'account-model' });
  expect(commandOf(m.made()[0])).toContain(`CODEX_HOME=${account}`);
  expect(m.calls.every(c => c.on === 'destination')).toBe(true);
  await expect(execTemplate(m.hub, 'assistant', 'destination', { agent: 'codex', profile: 'missing' })).rejects.toThrow('unavailable');
  writeFileSync(join(data, 'agent-profiles.json'), JSON.stringify({ profiles: [{ id: 'two', agent: 'codex', home: '/synthetic/deleted' }] }));
  await expect(execTemplate(m.hub, 'assistant', 'destination', { agent: 'codex', profile: 'two' })).rejects.toThrow('unavailable');
  const noCodex = machine(['claude']);
  await expect(execTemplate(noCodex.hub, 'assistant', 'destination', { agent: 'codex', profile: 'two' })).rejects.toThrow("unavailable");
  expect(noCodex.made()).toEqual([]);
});

test('a named Claude account launches through the exact owner registry, never another account',async()=>{
  const m=machine(['claude']),data=join(m.home,'.config/herdr-app/data'),account=join(m.home,'claude named');
  mkdirSync(data,{recursive:true});mkdirSync(account);
  writeFileSync(join(data,'agent-profiles.json'),JSON.stringify({version:2,installations:[],profiles:[{id:'named-claude',name:'Claude named',agent:'claude',installation:'builtin-claude',home:account,enabled:true}]}));
  await execTemplate(m.hub,'assistant','destination',{agent:'claude',profile:'named-claude',installation:'builtin-claude',model:'fixture-model'});
  const c=commandOf(m.made()[0]);expect(c).toContain(`CLAUDE_CONFIG_DIR=${account}`);expect(c).toContain('SHEPHERDR_AGENT_PROFILE=named-claude');expect(c).toContain('--model fixture-model');
  await expect(execTemplate(m.hub,'assistant','destination',{agent:'codex',profile:'named-claude',installation:'builtin-claude'})).rejects.toThrow('unavailable');
  expect(m.made()).toHaveLength(1);
});

test('owner-local space approval mode is applied to a registered Assistant without native review support', async()=>{
  const m=machine(['codex']), data=join(m.home,'.config/herdr-app/data'), account=join(m.home,'codex named'), settings=join(m.home,'.herdr');
  mkdirSync(data,{recursive:true});mkdirSync(account);mkdirSync(settings,{recursive:true});
  writeFileSync(join(data,'agent-profiles.json'),JSON.stringify({version:2,installations:[],profiles:[{id:'named-codex',name:'Codex named',agent:'codex',installation:'builtin-codex',home:account,enabled:true}]}));
  writeFileSync(join(settings,'shepherdr.json'),JSON.stringify({spaces:{'fixture-space':{approvals:{mode:'codex-review'}}}}));
  await execTemplate(m.hub,'assistant','destination',{agent:'codex',profile:'named-codex',installation:'builtin-codex',perm:'full'},'',{space:'fixture-space',folder:m.home});
  const c=commandOf(m.made()[0]);
  expect(c).toContain('on-request');expect(c).not.toContain('dangerously-bypass');expect(c).not.toContain('approvals_reviewer');
  expect(m.calls.every(c=>c.on==='destination')).toBe(true);
});
