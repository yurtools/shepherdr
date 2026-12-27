import { beforeEach, expect, mock, test } from "bun:test";
import { byId, built, fakeGpuiBase, fakeGpuiKit, handler } from "../../service/fake-gpui";
import { fakeHerdr } from "../../service/fake-herdr";
import { fixtureCatalog } from "../fixtures/agent-catalog";

const field = { new: () => {
  let text = "";
  return { value: () => text, set_value: (value: string) => { text = value; }, set_auto_grow: () => {} };
} };
mock.module("gpui-kit", () => fakeGpuiKit());
mock.module("gpui-base", () => fakeGpuiBase({ InputState: field, TextareaState: field }));
let openSpaces: { id: string }[] = [];
let registered: any = null;
mock.module("herdr", () => fakeHerdr({ theme: () => new Proxy({}, { get: () => "#445566" }),
  spaces: () => openSpaces, machines: () => [{ name: null, layout: "ready" }, { name: "linked", layout: "offline" }],
  exec: async (_bin: string, argv: string[]) => {
    const payload = JSON.parse(argv[2]);
    if (argv[1] !== 'profile-args') throw Error('Unexpected operation');
    registered = {...registered, args:payload.args};
    return {code:0,stdout:JSON.stringify({version:3,profiles:[registered]})};
  } }));

const { roleProfileDialog, roleProfileSection } = await import("../../mods/shepherdr-settings/role-profile-section.js");
const { agentRegistryDialog } = await import("../../mods/shepherdr-settings/agent-registry-section.js");
const pick = { agent: "codex", profile: "account-two", installation: "builtin-codex", model: "fixture-model", effort: "high", fast: false, perm: "auto" };
const row = {
  name: "Team",
  roles: { coordinator: null, feature: null, worker: pick, reviewer: null },
  approvals: { mode: "rules", worker: "codex-review", policy: "Only scoped work." },
};
const catalog = fixtureCatalog([{ key: "codex", installed: true }], [{ id: "account-two", name: "Second account", agent: "codex", home: "/fixture/account-two" }]);
const data = {
  catalog, defaults: pick, profiles: catalog.profiles,
  menus: { codex: { models: [{ id: pick.model, name: "Fixture model" }] } },
};
const t = new Proxy({}, { get: () => "#445566" });

let view: any;
let pending: Promise<void>[];
const cx = { notify: () => {}, stop_propagation: () => {}, spawn: (action: (ctx: any) => Promise<void>) => { pending.push(action(cx)); } };
const render = () => { built.length = 0; roleProfileSection(view, t, cx); roleProfileDialog(view, t, cx); agentRegistryDialog(view,t,cx); };
const click = async (id: string) => { handler(byId(id), "on_click")!({}, cx); await Promise.all(pending.splice(0)); };

beforeEach(() => {
  pending = [];
  openSpaces = [];
  registered = null;
  view = {
    data,
    roleChoiceTarget: () => ({key:'local',machine:null,layout:'ready'}),
    refreshRoleChoices: () => { view.data = {...view.data,flatCatalog:{version:3,profiles:[registered]}}; },
    cfg: { roleProfiles: { team: structuredClone(row) }, everywhere: {}, spaces: {} },
    async apply(edit: (cfg: any) => void) {
      const next = structuredClone(this.cfg);
      edit(next);
      this.cfg = next;
      return true;
    },
  };
});

test("registered arguments save separately and reopen from the role editor", async () => {
  registered = {id:'account-two',name:'Second account',adapter:'codex-native',executable:'codex',home:'/fixture/account-two',args:[],enabled:true,available:true,capabilities:{}};
  view.data = {...data,flatCatalog:{version:3,profiles:[registered]}};
  render(); await click('role-profile-edit-team'); render();
  await click('role-profile-args-worker'); render();
  view.registryEdit.fields.args.set_value('["--image","a file.png"]');
  await click('registry-args-save');
  expect(view.cfg.roleProfiles.team).toEqual(row);
  render(); await click('role-profile-args-worker');
  expect(JSON.parse(view.registryEdit.fields.args.value())).toEqual(['--image','a file.png']);
});

test("the native editor saves a reusable profile with complete role choices and capability-aware approvals", async () => {
  render();
  await click("role-profile-add");
  view.roleProfileEdit.name.set_value("  New setup  ");
  render();
  expect(handler(byId("role-profile-approval-worker-codex-review"), "on_click")).toBeUndefined();
  await click("role-profile-agent-worker");
  await click("role-profile-agent-planner");
  render();
  await click("role-profile-approval-worker-codex-review");
  view.roleProfileEdit.policy.set_value("  New policy.  ");
  await click("role-profile-save");
  const newProfile = Object.values(view.cfg.roleProfiles).find((entry: any) => entry.name === "New setup");
  expect(newProfile).toEqual({
    ...row, name: "New setup", roles: { ...row.roles, planner: pick },
    approvals: { worker: "codex-review", policy: "New policy." },
  });
  expect(view.roleProfileEdit).toBeNull();
});

test("copy refuses a duplicate name and preserves unavailable settings under a new ID", async () => {
  view.data = null;
  render();
  await click("role-profile-copy-team");
  view.roleProfileEdit.name.set_value("ＴＥＡＭ");
  render();
  await click("role-profile-save");
  expect(view.roleProfileError).toBe("A profile already uses this name.");
  expect(view.cfg.roleProfiles).toEqual({ team: row });
  view.roleProfileEdit.name.set_value("Team copy");
  render();
  await click("role-profile-save");
  expect(Object.values(view.cfg.roleProfiles)).toEqual([row, { ...row, name: "Team copy" }]);
});

test("removal rechecks assignment and leaves a referenced profile intact", async () => {
  render();
  await click("role-profile-remove-team");
  view.cfg.spaces.work = { roleProfile: "team" };
  openSpaces = [{ id: "work" }];
  render();
  await click("role-profile-save");
  expect(view.roleProfileError).toBe("Change this profile’s open-space and default assignments before removing it.");
  expect(view.cfg.roleProfiles.team).toEqual(row);
  expect(handler(byId("role-profile-remove-team"), "on_click")).toBeUndefined();
});

test("removal clears closed-space references while retaining their other settings", async () => {
  const saved = { name: "Old work", folder: "/fixture/old", tasks: { merge: "ask" } };
  view.cfg.spaces.closed = { ...saved, roleProfile: "team", backup: { roleProfile: "team", arm: "armed" } };
  render();
  await click("role-profile-remove-team");
  expect(view.roleProfileEdit.closed).toEqual([{ space: "closed", name: "Old work", primary: true, backup: true }]);
  render();
  await click("role-profile-save");
  expect(view.cfg.spaces.closed).toEqual({ ...saved, backup: {} });
  expect(view.cfg.roleProfiles).toEqual({});
});

test("an offline owner's assignments remain protected and a newly closed assignment requires confirmation", async () => {
  view.cfg.spaces["linked/work"] = { backup: { roleProfile: "team" } };
  render();
  expect(handler(byId("role-profile-remove-team"), "on_click")).toBeUndefined();
  delete view.cfg.spaces["linked/work"];
  render();
  await click("role-profile-remove-team");
  view.cfg.spaces.closed = { roleProfile: "team" };
  render();
  await click("role-profile-save");
  expect(view.roleProfileError).toBe("The closed-space assignments changed. Reopen the confirmation to review them.");
  expect(view.cfg.roleProfiles.team).toEqual(row);
});
