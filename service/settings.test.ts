import * as APc from "../core/autopilot.js";
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// a throwaway settings file, never ~/.herdr/shepherdr.json
const file = join(mkdtempSync(join(tmpdir(), "shep-settings-")), "shepherdr.json");
writeFileSync(file, JSON.stringify({ everywhere: { machine: { start_load: 2 } }, spaces: { sp1: { folder: "/x" } } }));
process.env.HERDR_TASK_SETTINGS = file;
const { Settings } = await import("./settings.ts");
const CORE: any = await import("../core/settings.js");

test("the Tooling editor reads and saves only built-in guide pages and detects concurrent edits", () => {
  const dir = mkdtempSync(join(tmpdir(), "shep-guide-"));
  const page = join(dir, "planning.md");
  writeFileSync(page, "# Planning\n");
  const s = new Settings(dir);
  expect(s.toolingGuide("planning.md")).toBe("# Planning\n");
  expect(() => s.toolingGuide("../planning.md")).toThrow("Unknown Shepherdr guide page");
  expect(s.toolingGuide("planning.md", { text: "# Custom planning\n", expected: "# Planning\n" })).toBe("# Custom planning\n");
  expect(() => s.toolingGuide("planning.md", { text: "# Stale edit\n", expected: "# Planning\n" })).toThrow("changed while you were editing");
  expect(readFileSync(page, "utf8")).toBe("# Custom planning\n");
});

test('web settings consume the complete assigned bundle and keep its role edits in Profiles', async () => {
  const previous = readFileSync(file);
  const scope = { id: 'peer/sp', name: 'Linked', machine: 'peer', folder: '/repo' };
  const worker = { agent: 'codex', profile: 'account', installation: 'registered', model: 'worker-model' };
  const profile = { name: 'Shared', roles: { coordinator: null, feature: null, worker, reviewer: null }, approvals: { worker: 'assistant' } };
  const settings = { everywhere: { roleProfile: 'shared', reviewer: { agent: 'claude' } }, spaces: { [scope.id]: { roleProfile: 'shared' } }, roleProfiles: { shared: profile } };
  try {
    writeFileSync(file, JSON.stringify(settings));
    const s = new Settings();
    s.start();
    expect(s.role(scope.id, 'worker')).toEqual(worker);
    expect(s.role(scope.id, 'reviewer')).toBeNull();
    expect(s.approvalSelections(scope.id)).toMatchObject({ values: { mode: 'manual', worker: 'assistant' }, profileName: 'Shared' });
    expect(() => s.set('role.worker', null, scope.id, scope)).toThrow('assigned Agent Profile');
    expect(() => s.set('approvals.worker', 'manual', scope.id, scope)).toThrow('assigned Agent Profile');
    const { pushBody } = await import('./settings.ts');
    expect(JSON.parse(pushBody(settings, 'peer'))).toMatchObject({ spaces: { sp: { roleProfile: 'shared' } }, roleProfiles: { shared: profile } });
  } finally {
    writeFileSync(file, previous);
  }
});

test("the Tasks rows say the window's words, and a change keeps the rest of the file", () => {
  const s = new Settings();
  s.start();
  const tasks = s.sections("https://box/shepherdr/").find((x) => x.name === "Tasks" && x.level === "all")!;
  expect(tasks.rows.find((r) => r.key === "tasks.merge")).toMatchObject({ value: "On Accept", options: ["On Accept", "After checks pass", "Right away"] });
  s.set("tasks.merge", "After checks pass");
  s.set("tasks.max_running", "40");
  s.set("tasks.proof", "Off");
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.everywhere.tasks).toEqual({ merge: "checks", max_running: 10, proof: false });
  expect(f.everywhere.machine).toEqual({ start_load: 2 });
  expect(f.spaces.sp1.folder).toBe("/x");
  expect(() => s.set("tasks.merge", "Whenever")).toThrow();
  expect(() => s.set("secrets.vault", "x")).toThrow();
});

test("a space's own values go in its layer with its folder, and Reset drops them", () => {
  const s = new Settings();
  s.start();
  const scope = { id: "sp2", name: "web", machine: null, folder: "/repo" };
  s.set("tasks.merge", "Right away", "sp2", scope);
  s.set("role.worker", JSON.stringify({ agent: "codex", model: "gpt-5", effort: "high" }), "sp2", scope);
  let f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces.sp2).toEqual({ folder: "/repo", name: "web", tasks: { merge: "auto" }, worker: { agent: "codex", model: "gpt-5", effort: "high", fast: false, perm: null } });
  const tasks = s.sections(null, [scope]).find((x) => x.name === "Tasks" && x.level === "sp2")!;
  // as the window's: "Set for this space · Reset", Reset back to Everywhere's; Base branch only in a space's own
  expect(tasks.rows.find((r) => r.key === "tasks.merge")).toMatchObject({ value: "Right away", inherits: { from: "Everywhere" } });
  expect(tasks.rows.find((r) => r.key === "tasks.base")).toMatchObject({ label: "Base branch", text: true, placeholder: "Its current branch" });
  s.set("tasks.merge", null, "sp2", scope);
  f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces.sp2.tasks).toBeUndefined();
  expect(() => s.set("tasks.merge", "Right away", "sp3", null)).toThrow();
});

test("Tooling edits own entries, with the built-in guide and Everywhere skills inherited", () => {
  const previous = readFileSync(file);
  const scope = { id: "peer/project", name: "Project", folder: "/repo", machine: "peer" };
  const build = { name: "Build", path: "~/skills/build/SKILL.md", roles: ["worker"] };
  const review = { name: "Review", path: "/repo/skills/review/SKILL.md", roles: ["reviewer", "planner"] };
  const checks = { name: "Checks", path: "/repo/skills/checks/SKILL.md" };
  try {
    writeFileSync(file, JSON.stringify({ everywhere: { machine: { start_load: 2 } } }));
    const first = new Settings();
    const second = new Settings();
    first.start();
    second.start();
    first.set("tooling.add", JSON.stringify(build));
    first.set("tooling.add", JSON.stringify(review), scope.id, scope);
    second.set("tooling.add", JSON.stringify(checks), scope.id, scope);
    second.set("tooling.add", JSON.stringify(checks), scope.id, scope);
    const rows = (level: string) => second.sections(null, [scope]).find((x) => x.name === "Tooling" && x.level === level)?.tooling;
    expect(rows("all")).toEqual([
      { name: "Shepherdr", path: CORE.TOOLING.path, source: "built-in" },
      { ...build, source: "everywhere" },
    ]);
    expect(rows(scope.id)).toEqual([
      ...rows("all")!,
      { ...review, roles: ["planner", "reviewer"], source: "space" },
      { ...checks, source: "space" },
    ]);
    const updated = { ...checks, description: "Run for changes to the build." };
    second.set("tooling.edit", JSON.stringify({ previous: checks, entry: updated }), scope.id, scope);
    second.set("tooling.edit", JSON.stringify({ previous: checks, entry: updated }), scope.id, scope);
    expect(() => second.set("tooling.edit", JSON.stringify({ previous: checks, entry: { ...checks, description: "Stale edit" } }), scope.id, scope))
      .toThrow("entry changed");
    expect(() => second.set("tooling.add", JSON.stringify({ ...checks, name: "Duplicate" }), scope.id, scope)).toThrow("already added");
    expect(() => second.set("tooling.add", JSON.stringify({ name: "Relative", path: "SKILL.md" }), scope.id, scope)).toThrow("Markdown file");
    expect(() => second.set("tooling.remove", JSON.stringify({ name: "Shepherdr", path: CORE.TOOLING.path }))).toThrow();
    second.set("tooling.remove", JSON.stringify(build), scope.id, scope);
    second.set("tooling.remove", JSON.stringify(review), scope.id, scope);
    second.set("tooling.remove", JSON.stringify(review), scope.id, scope);
    expect(rows(scope.id)).toEqual([...rows("all")!, { ...updated, source: "space" }]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.everywhere).toEqual({ machine: { start_load: 2 }, tooling: [build] });
    expect(saved.spaces[scope.id]).toEqual({ folder: "/repo", name: "Project", machine: "peer", tooling: [updated] });
  } finally {
    writeFileSync(file, previous);
  }
});

test("Branch names (#570): Everywhere's or a space's own pattern, checked before it's kept", () => {
  const s = new Settings();
  s.start();
  const scope = { id: "sp6", name: "api", machine: null, folder: "/api" };
  const row = (level: string) => s.sections(null, [scope]).find((x) => x.name === "Tasks" && x.level === level)!.rows.find((r) => r.key === "tasks.branch")!;
  expect(row("all")).toMatchObject({ label: "Branch names", text: true, value: "", placeholder: "task/{n}-{slug}" });
  s.set("tasks.branch", "feat/{key}-{slug}", "all");
  s.set("tasks.branch", " {key} ", "sp6", scope);
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.everywhere.tasks.branch).toBe("feat/{key}-{slug}");
  expect(f.spaces.sp6.tasks.branch).toBe("{key}");
  expect(row("sp6")).toMatchObject({ value: "{key}", inherits: { value: "feat/{key}-{slug}", from: "Everywhere" } });
  expect(() => s.set("tasks.branch", "feat/{slug}", "all")).toThrow("Put {n} or {key} in it");
  expect(() => s.set("tasks.branch", "a b/{n}", "all")).toThrow("isn't a name git allows");
  s.set("tasks.branch", "", "sp6", scope);
  expect(JSON.parse(readFileSync(file, "utf8")).spaces.sp6.tasks).toBeUndefined();
});

test("Temporary folder validates, inherits, resets, and mirrors the override for the owning machine", async () => {
  const previous = readFileSync(file);
  try {
    writeFileSync(file, "{}");
    const s = new Settings();
    s.start();
    const space = { id: "peer/sp", name: "API", machine: "peer", folder: "/api" };
    const row = (level: string) => s.sections(null, [space], ["peer"])
      .find((section) => section.name === "Storage" && section.level === level)!.rows[0];
    expect(row("all")).toMatchObject({ key: "storage.temp_folder", label: "Temporary folder", value: "", text: true, placeholder: "System temporary folder" });
    s.set("storage.temp_folder", " /global scratch ", "all");
    expect(row(space.id)).toMatchObject({ value: "/global scratch", from: "Everywhere" });
    s.set("storage.temp_folder", "~/api scratch", space.id, space);
    const config = JSON.parse(readFileSync(file, "utf8"));
    expect(JSON.parse((await import("./settings.ts")).pushBody(config, "peer"))).toMatchObject({
      everywhere: { storage: { temp_folder: "/global scratch" } },
      spaces: { sp: { storage: { temp_folder: "~/api scratch" } } },
    });
    expect(row(space.id)).toMatchObject({ value: "~/api scratch", inherits: { value: "/global scratch", from: "Everywhere" } });
    expect(row("all").others).toEqual([{ id: space.id, name: "API" }]);
    for (const invalid of ["relative", "~other/scratch", "/bad\npath", "/bad\0path", "\t/scratch"]) {
      expect(() => s.set("storage.temp_folder", invalid, space.id, space)).toThrow("Enter an absolute path");
    }
    expect(row(space.id).value).toBe("~/api scratch");
    s.set("storage.temp_folder", "", space.id, space);
    expect(row(space.id)).toMatchObject({ value: "/global scratch", from: "Everywhere" });
    expect(JSON.parse(readFileSync(file, "utf8")).spaces[space.id]).not.toHaveProperty("storage");
    s.set("storage.temp_folder", null, "all");
    expect(row("all").value).toBe("");
  } finally {
    writeFileSync(file, previous);
  }
});

test("Autopilot: Everywhere's unless a space sets its own, kept with the rest and sent to its machine", async () => {
  const { pushBody } = await import("./settings.ts");
  const s = new Settings();
  s.start();
  const web = { id: "sp4", name: "web", machine: null, folder: "/web" }, api = { id: "pi/sp5", name: "api", machine: "pi", folder: "/api" };
  const pilot = { everywhere: { every: "every 60 minutes", events: ["ready"], words: "Keep it green." } };
  s.set("autopilot.every", "weekdays 9:00", "pi/sp5", api);
  s.set("autopilot.heartbeat", "Only the API.", "pi/sp5", api);
  s.set("autopilot.events", "merged,ready", "all");
  let f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces["pi/sp5"].autopilot).toEqual({ every: "weekdays 9:00", heartbeat: "Only the API." });
  expect(f.everywhere.autopilot).toEqual({ events: ["ready", "merged"] });
  expect(JSON.parse(pushBody(f, "pi")).spaces.sp5.autopilot.every).toBe("weekdays 9:00");
  const page = (level: string) => s.sections(null, [web, api], ["pi"], "box", pilot).find((x) => x.name === "Autopilot" && x.level === level)!;
  const row = (level: string, key: string) => page(level).rows.find((r) => r.key === key)!;
  expect(row("pi/sp5", "autopilot.every")).toMatchObject({ value: "weekdays 9:00", inherits: { value: "Every hour", from: "Everywhere" } });
  expect(row("pi/sp5", "autopilot.events")).toMatchObject({ value: "ready,merged", from: "Everywhere" });
  expect(row("sp4", "autopilot.every")).toMatchObject({ value: "every 60 minutes", from: "Everywhere" });
  expect(row("sp4", "autopilot.heartbeat")).toMatchObject({ value: "Keep it green." });
  expect(row("all", "autopilot.every").others).toEqual([{ id: "pi/sp5", name: "api" }]);
  expect(() => s.set("autopilot.events", "lunch", "all")).toThrow();
  // a space's Direction: one line; empty, none (Everywhere's page has no Direction row)
  s.set("autopilot.direction", "  Launch the\n  shop ", "sp4", web);
  expect(JSON.parse(readFileSync(file, "utf8")).spaces.sp4.autopilot).toEqual({ direction: "Launch the shop" });
  expect(row("sp4", "autopilot.direction")).toMatchObject({ value: "Launch the shop", text: true });
  expect(row("all", "autopilot.direction")).toBeUndefined();
  s.set("autopilot.direction", "", "sp4", web);
  expect(JSON.parse(readFileSync(file, "utf8")).spaces.sp4.autopilot).toBeUndefined();
  // an earlier version's starter in Settings shows as today's
  s.set("autopilot.heartbeat", APc.OLD_STARTERS[0], "sp4", web);
  expect(row("sp4", "autopilot.heartbeat").value).toBe(APc.STARTER);
  s.set("autopilot.heartbeat", null, "sp4", web);
  expect(page("all").about).toContain("push the project forward");
  expect(page("all").about).toContain("never asking you");
  // Reset: back to Everywhere's
  s.set("autopilot.every", null, "pi/sp5", api);
  s.set("autopilot.heartbeat", null, "pi/sp5", api);
  f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces["pi/sp5"].autopilot).toBeUndefined();
  // without its add-on, no page
  expect(s.sections(null, [web], [], "box", null).some((x) => x.name === "Autopilot")).toBe(false);
});

test("machine limits: percents on the page, the file's own units, and this computer as local", () => {
  const s = new Settings();
  s.start();
  s.sections(null, [], [], "box");
  s.set("machine.start_load", "150", "all");
  s.set("machine.start_memory", "off", "m:box");
  s.set("machine.worker_memory", "4 GB", "m:box");
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.everywhere.machine.start_load).toBe(1.5);
  expect(f.machines.local.machine).toEqual({ start_memory: null, worker_memory: 4 });
  expect(() => s.set("machine.worker_memory", "3 GB", "all")).toThrow();
});

test("another machine's space keeps its machine/id key, and its machine is sent only its own", async () => {
  const { pushBody } = await import("./settings.ts");
  const s = new Settings();
  s.start();
  s.set("tasks.merge", "Right away", "vm/sp9", { id: "vm/sp9", name: "api", machine: "vm", folder: "/srv/api" });
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces["vm/sp9"]).toMatchObject({ machine: "vm", folder: "/srv/api", tasks: { merge: "auto" } });
  const sent = JSON.parse(pushBody(f, "vm"));
  expect(sent).toMatchObject({ pushed_from: "herdr-app", here: "vm", spaces: { sp9: { folder: "/srv/api" } } });
  expect(Object.keys(sent.spaces)).toEqual(["sp9"]);
});

test("a machine that isn't connected, a prototype key, or an unreadable file is refused, and nothing is written", () => {
  const s = new Settings();
  s.start();
  s.sections(null, [], ["vm"], "box");
  const before = readFileSync(file, "utf8");
  expect(() => s.set("machine.start_load", "150", "m:__proto__")).toThrow();
  expect(() => s.set("machine.start_load", "150", "m:typo")).toThrow();
  expect(({} as any).machine).toBeUndefined();
  expect(readFileSync(file, "utf8")).toBe(before);
  writeFileSync(file, "{ half");
  expect(() => s.set("tasks.merge", "Right away")).toThrow();
  expect(readFileSync(file, "utf8")).toBe("{ half");
  writeFileSync(file, before);
});

test("Machines is one page as the window's: every machine's limits, then each machine's block (key@machine)", () => {
  const s = new Settings();
  s.start();
  const page = s.sections(null, [], ["vm"], "box").filter((x) => x.name === "Machines");
  expect(page.length).toBe(1);
  expect(page[0].rows.find((r) => r.key === "machine.home@local")).toMatchObject({ group: "This computer", value: "on" });
  expect(page[0].rows.find((r) => r.key === "machine.home@vm")).toMatchObject({ group: "vm", value: "off" });
  s.set("machine.worker_memory@vm", "8 GB");
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.machines.vm.machine.worker_memory).toBe(8);
  // the window's steppers: "Off"/"80%" stepping through percents; a percent back from the page sets the file's units
  const load = s.sections(null, [], ["vm"], "box").find((x) => x.name === "Machines")!.rows.find((r) => r.key === "machine.start_load")!;
  expect(load.steps?.[0]).toBe("25%");
  s.set("machine.start_load", "175%", "all");
  expect(JSON.parse(readFileSync(file, "utf8")).everywhere.machine.start_load).toBe(1.75);
});

test("Agents and Tasks say the window's words: the model button, Other CLI, Must fix only with a review", async () => {
  const C: any = await import("../core/settings.js");
  const s = new Settings();
  s.start();
  s.choices = C.choicesFrom({ claude: { model: "opus[1m]", effort: "high", per: {} }, codex: { models: [{ id: "gpt-5", label: "GPT-5", efforts: ["low", "high"] }] } });
  const agents = s.sections(null).find((x) => x.name === "Agents" && x.level === "all")!;
  expect(agents.rows.map((r) => r.label)).toEqual(["Common instructions", "Assistant", "Feature Assistant", "Planner", "Workers", "Reviewer", "Backup agent", "Reactions", "Suggested next message", "Feedback offers", "Feedback repo"]);
  expect(agents.rows.find(row => row.key === "role.coordinator")?.value).toBe("Opus 5.5 · 1M · High");
  expect(agents.rows.find(r=>r.label==="Reviewer")).toMatchObject({ value: "Other CLI (Codex)", agent: { unset: true, other: false } });
  const tasks = s.sections(null).find((x) => x.name === "Tasks" && x.level === "all")!;
  expect(tasks.rows.some((r) => r.key === "tasks.must_fix")).toBe(false);
  expect(tasks.rows.find((r) => r.key === "tasks.max_running")).toMatchObject({ hint: C.ABOUT["tasks.max_running"], steps: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"] });
  const web = s.sections({ on: true, link: "https://box/shepherdr/", why: null }).find((x) => x.name === "Web")!;
  expect(web.rows.map((r) => r.label)).toEqual(["Shepherdr on the web", "Link"]);
  expect(web.rows[0].hint).toBe("On, private to your tailnet.");
});

test("Planner settings inherit by field and keep spec approval, plan approval and Worker review separate", () => {
  writeFileSync(file, "{}");
  const s = new Settings();
  s.start();
  const space = { id: "planner-space", name: "Project", machine: null, folder: "/project" };
  const rows = (name: string, level = space.id) => s.sections(null, [space])
    .find((page) => page.name === name && page.level === level)!.rows;
  const planner = (field: string) => rows("Planner").find((row) => row.key === `planning.${field}`);

  expect(planner("require_plan")).toMatchObject({ label: "Require Assistant to make plan", value: "Off" });
  expect(planner("enable_spec")).toMatchObject({ value: "Off" });
  expect(planner("spec_approval")).toMatchObject({ value: "On ready", options: ["On accept", "On ready"] });
  expect(planner("must_fix")).toBeUndefined();
  expect(planner("approve")).toMatchObject({ value: "On accept", options: ["On accept", "Right away"] });
  expect(planner("proof")).toMatchObject({ value: "On" });
  s.set("planning.enable_spec", "On");
  s.set("planning.spec_approval", "On accept");
  s.set("planning.approve", "Right away");
  s.set("planning.review_rounds", "2 rounds", space.id, space);
  s.set("tasks.plan_review_rounds", "1 round", space.id, space);
  s.set("planning.spec_approval", "On ready", space.id, space);

  expect(planner("spec_approval")).toMatchObject({ value: "On ready", inherits: { value: "On accept", from: "Everywhere" } });
  expect(planner("approve")).toMatchObject({ value: "Right away", from: "Everywhere" });
  expect(planner("must_fix")).toMatchObject({ value: "Major and up" });
  expect(rows("Tasks").find((row) => row.key === "tasks.review_rounds")).toMatchObject({ value: "Off" });
  expect(rows("Tasks").find((row) => row.key === "tasks.plan_review_rounds")).toMatchObject({ value: "1 round" });
  s.set("planning.spec_approval", null, space.id, space);
  expect(planner("spec_approval")).toMatchObject({ value: "On accept", from: "Everywhere" });
  s.set("planning.enable_spec", "Off", space.id, space);
  expect(planner("spec_approval")).toMatchObject({ value: "On accept", from: "Everywhere" });
  expect(() => s.set("planning.spec_approval", "Right away")).toThrow("Not one of its choices.");
});

test("Planner uses the existing Agents profile assignment and resets to the Everywhere role", () => {
  writeFileSync(file, "{}");
  const s = new Settings();
  s.start();
  const space = { id: "planner-profile", name: "Project", machine: null, folder: "/project" };
  expect(s.sections(null).find((page) => page.name === "Agents")!.rows.find((row) => row.key === "role.planner"))
    .toMatchObject({ label: "Planner", file: "planner.md", agent: { role: "planner" } });
  s.set("role.planner", JSON.stringify({ agent: "codex", profile: "planning-account" }));
  s.set("role.planner", JSON.stringify({ agent: "claude", model: "sonnet" }), space.id, space);
  expect(s.role(space.id, "planner")).toMatchObject({ agent: "claude", model: "sonnet" });
  expect(s.role(space.id, "planner")).not.toHaveProperty("profile");
  s.set("role.planner", null, space.id, space);
  expect(s.role(space.id, "planner")).toMatchObject({ agent: "codex", profile: "planning-account" });
});

// SHEP-48: Reactions, one Agents row for every agent: on by default, off Everywhere, a space's own on, Reset back
test("Reactions: on by default for every agent, Everywhere's or a space's own", () => {
  writeFileSync(file, "{}");
  const s = new Settings();
  s.start();
  const sp = { id: "sp7", name: "shop", machine: null, folder: "/shop" };
  const row = (level: string) => s.sections(null, [sp]).find((x) => x.name === "Agents" && x.level === level)!.rows;
  expect(row("all").find((r) => r.key === "agents.reactions")).toMatchObject({ key: "agents.reactions", label: "Reactions", value: "on", options: ["on", "off"], hint: CORE.REACTIONS.about });
  expect(CORE.REACTIONS.about).not.toMatch(/Assistant/);
  s.set("agents.reactions", "off", "all");
  let f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.everywhere.agents).toEqual({ reactions: false });
  expect(row("sp7").find((r) => r.key === "agents.reactions")).toMatchObject({ value: "off", from: "Everywhere" });
  s.set("agents.reactions", "on", "sp7", sp);
  f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces.sp7.agents).toEqual({ reactions: true });
  expect(row("sp7").find((r) => r.key === "agents.reactions")).toMatchObject({ value: "on", inherits: { value: "off", from: "Everywhere" } });
  expect(row("all").find((r) => r.key === "agents.reactions")?.others).toEqual([{ id: "sp7", name: "shop" }]);
  // the same as what it would inherit unsets it; Reset too; back on Everywhere is the default again
  s.set("agents.reactions", null, "sp7", sp);
  s.set("agents.reactions", "on", "all");
  f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces.sp7.agents).toBeUndefined();
  expect(f.everywhere.agents).toBeUndefined();
  expect(() => s.set("agents.reactions", "maybe", "all")).toThrow();
});

// SHEP-48: SHEP-42 kept it as the Assistant's (assistant.reactions): read as the Agents row, moved on the next change
test("Reactions set as the Assistant's before still apply, and move to agents on a change", () => {
  writeFileSync(file, JSON.stringify({ everywhere: { assistant: { reactions: false } }, spaces: { sp7: { folder: "/shop", assistant: { reactions: true } } } }));
  const s = new Settings();
  s.start();
  const sp = { id: "sp7", name: "shop", machine: null, folder: "/shop" };
  const row = (level: string) => s.sections(null, [sp]).find((x) => x.name === "Agents" && x.level === level)!.rows.find((r) => r.key === "agents.reactions");
  expect(row("all")).toMatchObject({ value: "off" });
  expect(row("sp7")).toMatchObject({ value: "on", inherits: { value: "off", from: "Everywhere" } });
  // its old key still sets it (a page from before), written as agents'
  s.set("assistant.reactions", "on", "all");
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.everywhere).toEqual({});
  expect(f.spaces.sp7).toEqual({ folder: "/shop", agents: { reactions: true } });
  expect(CORE.upgradeReactions({ everywhere: { assistant: { reactions: false }, agents: { reactions: true } } })).toEqual({ everywhere: { agents: { reactions: true } } });
});

// SHEP-78: Feedback offers, on by default, per space as Reactions; the repo Everywhere's only, checked
test("Feedback offers and its repo", () => {
  writeFileSync(file, "{}");
  const s = new Settings();
  s.start();
  const sp = { id: "sp7", name: "shop", machine: null, folder: "/shop" };
  const row = (level: string) => s.sections(null, [sp]).find((x) => x.name === "Agents" && x.level === level)!.rows;
  expect(row("all").find((r) => r.key === "agents.feedback")).toMatchObject({ label: "Feedback offers", value: "on", options: ["on", "off"] });
  expect(row("all").find((r) => r.key === "agents.feedback_repo")).toMatchObject({ label: "Feedback repo", value: "", text: true, placeholder: "eliasstravik/shepherdr" });
  expect(row("sp7").find((r) => r.key === "agents.feedback_repo")).toBeUndefined();
  s.set("agents.feedback", "off", "sp7", sp);
  s.set("agents.feedback_repo", "https://github.com/acme/shep", "all");
  const f = JSON.parse(readFileSync(file, "utf8"));
  expect(f.spaces.sp7.agents).toEqual({ feedback: false });
  expect(f.everywhere.agents).toEqual({ feedback_repo: "acme/shep" });
  expect(() => s.set("agents.feedback_repo", "nope nope", "all")).toThrow();
  expect(() => s.set("agents.feedback_repo", "acme/x", "sp7", sp)).toThrow();
  s.set("agents.feedback_repo", "", "all");
  expect(JSON.parse(readFileSync(file, "utf8")).everywhere?.agents).toBeUndefined();
});

test('Feature inherits the Assistant account until explicitly primary; selected role profile IDs survive save and only its machine body changes',async()=>{
 const {pushBody}=await import('./settings.ts');
 const s=new Settings();s.start();
 const alpha={id:'alpha/sp5',name:'alpha',machine:'alpha',folder:'/same'}, beta={id:'beta/sp5',name:'beta',machine:'beta',folder:'/same'};
 s.set('role.coordinator',JSON.stringify({agent:'codex',model:'gpt-5',profile:'alpha-account'}),alpha.id,alpha);
 s.set('role.coordinator',JSON.stringify({agent:'claude',model:'sonnet'}),beta.id,beta);
 expect(s.role(alpha.id,'feature').profile).toBe('alpha-account');
 const before=JSON.parse(readFileSync(file,'utf8'));
 s.set('role.feature',JSON.stringify({agent:'codex',model:'gpt-5',profile:'other-alpha'}),alpha.id,alpha);
 expect(s.role(alpha.id,'feature').profile).toBe('other-alpha');
 expect(pushBody(JSON.parse(readFileSync(file,'utf8')),'beta')).toBe(pushBody(before,'beta'));
 s.set('role.feature',JSON.stringify({agent:'codex',model:'gpt-5',profile:null}),alpha.id,alpha);
 expect(s.role(alpha.id,'feature')).not.toHaveProperty('profile');
 expect(s.role(beta.id,'feature').agent).toBe('claude');
 s.set('role.feature',null,alpha.id,alpha);
 expect(s.role(alpha.id,'feature').profile).toBe('alpha-account');
});

test('deferred linked role push refuses a replacement core before touching its settings',async()=>{
 const {ROLE_PUSH,PUSH}=await import('./settings.ts');
 const root=mkdtempSync(join(tmpdir(),'role-push-')), target=join(root,'settings.json'), fake=join(root,'hc');
 writeFileSync(fake,'#!/bin/sh\nprintf \'%s\\n\' \'{"core":{"id":"new-core"}}\'\n',{mode:0o755});
 const before='{"pushed_from":"herdr-app","everywhere":{}}', after='{"pushed_from":"herdr-app","everywhere":{"feature":{"agent":"codex"}}}';
 writeFileSync(target,before);
 // Real checked push body, with the existing path resolver supplied its
 // scratch destination and a fake owner-core command, never a live core.
 const guard=ROLE_PUSH.slice(0,ROLE_PUSH.length-PUSH.length).replace('hc server status --json',`"${fake}" server status --json`);
 const script=guard+PUSH.slice(PUSH.indexOf('f="$SHEP_SETTINGS";'));
 const run=(owner:string)=>Bun.spawnSync(['sh','-c',script,'role-push',after,owner],{env:{...process.env,SHEP_SETTINGS:target}});
 expect(run('old-core').exitCode).not.toBe(0);expect(readFileSync(target,'utf8')).toBe(before);
 expect(run('new-core').exitCode).toBe(0);expect(readFileSync(target,'utf8').trim()).toBe(after);
});

test('named installations and Claude profiles remain exact through space inheritance, with provider-neutral approval intent',()=>{
 const s=new Settings();s.start();
 const scope={id:'registry-space',name:'Registry space',machine:null,folder:'/registry-fixture'};
 const pick={agent:'claude',profile:'named-claude',installation:'alt-claude',model:'fixture-model',effort:'high'};
 s.set('role.coordinator',JSON.stringify(pick),'registry-space',scope);
 expect(s.role(scope.id,'coordinator')).toMatchObject(pick);
 expect(s.role(scope.id,'feature')).toMatchObject({agent:'claude',profile:'named-claude',installation:'alt-claude'});
 s.set('role.feature',JSON.stringify({agent:'codex',model:'another'}),scope.id,scope);
 expect(s.role(scope.id,'feature')).not.toHaveProperty('profile');
 expect(s.role(scope.id,'feature')).not.toHaveProperty('installation');
 s.set('approvals.mode','codex-review');
 s.set('approvals.worker','assistant',scope.id,scope);
 expect(s.approvalSelections(scope.id)).toMatchObject({values:{mode:'codex-review',worker:'assistant'},own:{worker:true},roles:{coordinator:pick}});
 s.set('approvals.worker',null,scope.id,scope);
 expect(s.approvalSelections(scope.id).own.worker).toBe(false);
 expect(()=>s.set('approvals.mode','auto-bypass')).toThrow('Invalid approval mode');
});


test("Common instructions have an independent multiline setting at each scope and mirror to the agent's machine", async () => {
  const previous = readFileSync(file);
  const scope = { id: "peer/project", name: "Project", folder: "/repo", machine: "peer" };
  try {
    writeFileSync(file, JSON.stringify({ spaces: { [scope.id]: { instructions: { worker: "Role addition" } } } }));
    const guide = mkdtempSync(join(tmpdir(), "shep-common-instructions-"));
    writeFileSync(join(guide, "common-instructions.md"), "Shipped common rules.\n");
    const s = new Settings(guide);
    s.start();
    expect(s.sections(null, [scope]).find(row => row.name === "Agents" && row.level === "all")?.rows[0].value)
      .toBe("Shipped common rules.");
    s.set("instructions.common", "Shared rule.\nAnother line.");
    s.set("instructions.common", "$persistent-context project", scope.id, scope);
    const sections = s.sections(null, [scope]);
    const rows = (level: string) => sections.find(row => row.name === "Agents" && row.level === level)?.rows;
    expect(rows("all")?.find(row => row.key === "instructions.common")).toMatchObject({
      label: "Common instructions", value: "Shared rule.\nAnother line.", multiline: true,
    });
    expect(rows(scope.id)?.find(row => row.key === "instructions.common")?.value).toBe("$persistent-context project");
    const { pushBody } = await import("./settings.ts");
    expect(JSON.parse(pushBody(JSON.parse(readFileSync(file, "utf8")), "peer"))).toMatchObject({
      everywhere: { instructions: { common: "Shared rule.\nAnother line." } },
      spaces: { project: { instructions: { common: "$persistent-context project", worker: "Role addition" } } },
    });
    s.set("instructions.common", "", scope.id, scope);
    expect(JSON.parse(readFileSync(file, "utf8")).spaces[scope.id].instructions).toEqual({ worker: "Role addition" });
    s.set("instructions.common", "");
    expect(s.sections(null, [scope]).find(row => row.name === "Agents" && row.level === "all")?.rows[0].value).toBe("");
  } finally {
    writeFileSync(file, previous);
  }
});
