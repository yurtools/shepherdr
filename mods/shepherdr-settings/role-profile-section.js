import { randomUUID } from "crypto";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { machines } from "herdr";
import { APPROVAL_MODES } from "./approval.js";
import { catalogCapabilities } from "./core/agent-catalog.js";
import { ROLES } from "./core/settings.js";
import { profileNameKey, PROFILE_APPROVALS } from "./core/role-profiles.js";
import { choiceIssue, modelButton, settingsLabel } from "./settings.js";
import { spaces } from "./live.js";
import { button, segmented } from "./ui.js";
import { beginProfileArgs } from "./agent-registry-section.js";

const title = label => div().text_size(14).font_semibold().child(label);
const hint = (t, label) => div().text_size(12).text_color(t.dim).child(label);
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const profiles = cfg => isRecord(cfg.roleProfiles) ? cfg.roleProfiles : {};
const nameOf = row => typeof row?.name === "string" ? row.name : "";

function assignmentLayout() {
  return {
    openSpaces: new Set(spaces().map(space => space.id)),
    ready: new Set(machines().filter(machine => machine.layout === "ready").map(machine => machine.name ?? null)),
  };
}

function assignments(cfg, id, { openSpaces, ready } = assignmentLayout()) {
  const active = [], closed = [], unavailable = [];
  for (const [space, scope] of Object.entries(cfg.spaces ?? {})) {
    const primary = scope?.roleProfile === id, backup = scope?.backup?.roleProfile === id;
    if (!primary && !backup) continue;
    const machine = space.includes("/") ? space.split("/")[0] : null;
    const rows = openSpaces.has(space) ? active : ready.has(machine) ? closed : unavailable;
    rows.push({ space, name: scope.name || scope.folder || space, primary, backup });
  }
  const defaultProfile = cfg.everywhere?.roleProfile === id;
  const defaultBackup = [cfg.everywhere, ...Object.values(cfg.machines ?? {})]
    .some(scope => scope?.backup?.roleProfile === id);
  return { active, closed, unavailable, defaultProfile, defaultBackup,
    blocked: defaultProfile || defaultBackup || active.length > 0 || unavailable.length > 0 };
}

function usedBy({ defaultProfile, defaultBackup, active, closed, unavailable }) {
  const label = (rows, status) => rows.length > 0 && `${rows.length} ${status} space${rows.length === 1 ? "" : "s"}`;
  return [defaultProfile && "Shepherdr default", defaultBackup && "Default backup", label(active, "open"), label(closed, "closed"), label(unavailable, "unavailable")]
    .filter(Boolean).join(" · ");
}

function begin(view, mode, id, cx) {
  if (view.roleProfileBusy || view.roleProfileEdit) return;
  const original = id ? profiles(view.cfg)[id] : null;
  if (id && !original) return;
  const usage = mode === "remove" ? assignments(view.cfg, id) : null;
  if (usage?.blocked) return;
  view.roleProfileError = null;
  const edit = { mode, id: mode === "edit" || mode === "remove" ? id : `role-${randomUUID()}`, original, closed: usage?.closed };
  if (mode !== "remove") {
    edit.name = InputState.new({ placeholder: "Profile name" });
    const name = nameOf(original);
    edit.name.set_value(mode === "copy" ? `${name.slice(0, 75)} copy` : name);
    edit.roles = Object.fromEntries(ROLES.map(({ id: role }) => {
      const saved = original?.roles?.[role];
      const inherited = role === "planner" && original && saved === undefined;
      const sel = inherited ? undefined : saved ? { ...saved } : null;
      return [role, { sel }];
    }));
    edit.approvals = { ...original?.approvals };
    edit.policy = TextareaState.new({ placeholder: "Describe what a reviewer may approve" });
    edit.policy.set_value(typeof edit.approvals.policy === "string" ? edit.approvals.policy : "");
    edit.policy.set_auto_grow(3, 6);
  }
  view.roleProfileEdit = edit;
  cx.notify();
}

function cancel(view, cx) {
  if (view.roleProfileBusy) return;
  view.roleProfileEdit = null;
  view.roleProfileError = null;
  cx.notify();
}

function save(view, edit, cx) {
  if (view.roleProfileBusy || view.roleProfileEdit !== edit) return;
  const remove = edit.mode === "remove";
  const name = remove ? "" : edit.name.value().trim();
  let draft = null;
  if (!remove) {
    const enteredPolicy = edit.policy.value();
    const policy = enteredPolicy.trim();
    if (!name || name.length > 80 || policy.length > 8000) {
      view.roleProfileError = !name || name.length > 80 ? "Enter a profile name of 1 to 80 characters."
        : "Keep the review policy within 8,000 characters.";
      cx.notify();
      return;
    }
    const approvals = { ...edit.approvals };
    if (enteredPolicy !== (approvals.policy ?? "")) {
      if (policy) approvals.policy = policy;
      else delete approvals.policy;
    }
    const roles = Object.fromEntries(Object.entries(edit.roles)
      .filter(([, role]) => role.sel !== undefined)
      .map(([id, role]) => [id, role.sel]));
    draft = { name, roles, approvals };
  }
  view.roleProfileBusy = true;
  view.roleProfileError = null;
  cx.notify();
  cx.spawn(async cx => {
    try {
      const saved = await view.apply(cfg => {
        if (cfg.roleProfiles != null && !isRecord(cfg.roleProfiles)) throw Error("The saved profile list is invalid.");
        const rows = cfg.roleProfiles ??= {};
        if (edit.mode === "edit" || remove) {
          if (JSON.stringify(rows[edit.id]) !== JSON.stringify(edit.original)) {
            throw Error("This profile changed since you opened it. Close and reopen it.");
          }
        } else if (Object.hasOwn(rows, edit.id)) {
          throw Error("This profile ID is already in use. Open a new profile.");
        }
        if (remove) {
          const current = assignments(cfg, edit.id);
          if (current.unavailable.length) throw Error("Reconnect the profile’s unavailable machines to check their spaces.");
          if (current.blocked) throw Error("Change this profile’s open-space and default assignments before removing it.");
          if (JSON.stringify(current.closed) !== JSON.stringify(edit.closed))
            throw Error("The closed-space assignments changed. Reopen the confirmation to review them.");
          for (const { space, primary, backup } of current.closed) {
            const scope = cfg.spaces[space];
            if (primary) delete scope.roleProfile;
            if (backup) scope.backup = {};
          }
          delete rows[edit.id];
          return;
        }
        const nameKey = profileNameKey(name);
        if (Object.entries(rows).some(([id, row]) => id !== edit.id && profileNameKey(nameOf(row)) === nameKey)) {
          throw Error("A profile already uses this name.");
        }
        rows[edit.id] = draft;
      });
      if (!saved) throw Error("Could not save the profile. Try again.");
      if (view.roleProfileEdit === edit) view.roleProfileEdit = null;
    } catch (error) {
      if (view.roleProfileEdit === edit) view.roleProfileError = error instanceof Error ? error.message : String(error);
    } finally {
      view.roleProfileBusy = false;
      cx.notify();
    }
  });
}

function formatRole(data, pick) {
  if (!pick) return "Role default";
  const account = data?.profiles?.find(row => row.id === pick.profile);
  return [account?.name ?? pick.profile ?? pick.agent, settingsLabel({ data, sel: pick })].filter(Boolean).join(" · ");
}

export function roleProfileSection(view, t, cx) {
  const rows = Object.entries(profiles(view.cfg)).filter(([, row]) => isRecord(row))
    .sort(([, a], [, b]) => nameOf(a).localeCompare(nameOf(b)));
  const busy = Boolean(view.roleProfileBusy);
  const layout = assignmentLayout();
  return v_flex().gap(10).py(8)
    .child(h_flex().items_center().gap(8)
      .child(button("role-profile-add", "Add profile…", { kind: "primary", disabled: busy, onClick: (_e, cx) => begin(view, "add", null, cx) })))
    .when(rows.length === 0, el => el.child(hint(t, "Create a profile to share role settings across spaces.")))
    .children(rows.map(([id, row]) => {
      const assigned = assignments(view.cfg, id, layout), usage = usedBy(assigned);
      return v_flex().gap(6).py(10).border_b_1().border_color(t.input)
        .child(h_flex().gap(8).items_center().justify_between().child(title(nameOf(row) || "Unnamed profile"))
          .when(Boolean(usage), el => el.child(hint(t, usage))))
        .children(ROLES.map(role => {
          const pick = row.roles?.[role.id];
          const settings = role.id === "planner" && pick === undefined ? "Inherits Planner settings" : formatRole(view.data, pick);
          return h_flex().gap(8).items_center()
            .child(div().w(120).flex_none().text_size(12).child(role.title))
            .child(hint(t, [settings, pick && choiceIssue(view.data, pick)].filter(Boolean).join(" · ")));
        }))
        .child(h_flex().gap(6).flex_wrap()
          .child(button(`role-profile-edit-${id}`, "Edit…", { disabled: busy, onClick: (_e, cx) => begin(view, "edit", id, cx) }))
          .child(button(`role-profile-copy-${id}`, "Copy…", { disabled: busy, onClick: (_e, cx) => begin(view, "copy", id, cx) }))
          .child(button(`role-profile-remove-${id}`, "Remove…", { disabled: busy || assigned.blocked, onClick: (_e, cx) => begin(view, "remove", id, cx) })));
    }));
}

function profileForm(view, t, cx, edit, busy) {
  const data = view.data;
  const capable = role => catalogCapabilities(data?.catalog, edit.roles[role]?.sel ??
    (role === 'feature' ? edit.roles.coordinator.sel : null)).nativeReview === true;
  const approvals = (key, allowDefault = false) => segmented(`role-profile-approval-${key}`, [
    ...(allowDefault ? [["inherit", "Default"]] : []),
    ...APPROVAL_MODES.map(([mode, label]) => [mode, label, {
      disabled: mode === "codex-review" && !(allowDefault ? capable(key) : ROLES.some(role => PROFILE_APPROVALS.includes(role.id) && capable(role.id))),
    }]),
  ], edit.approvals[key] ?? (allowDefault ? "inherit" : "manual"), mode => { edit.approvals[key] = mode; }, { disabled: busy });
  const unsupported = ROLES.filter(({ id }) => {
    if (!PROFILE_APPROVALS.includes(id)) return false;
    const mode = edit.approvals[id];
    return ((mode && mode !== "inherit") ? mode : edit.approvals.mode) === "codex-review" && !capable(id);
  });
  return v_flex().gap(10)
    .child(title(edit.mode === "add" ? "Add Agent Profile" : edit.mode === "copy" ? "Copy Agent Profile" : "Edit Agent Profile"))
    .child(Input.new(edit.name).w_full())
    .child(hint(t, "Default approval mode"))
    .child(approvals("mode"))
    .children(ROLES.map(({ id, title: label }) => {
      const role = edit.roles[id];
      role.data = data;
      const unavailable = role.sel && choiceIssue(data, role.sel);
      const registered = data?.flatCatalog?.profiles?.find(row => row.id === role.sel?.profile);
      const selectModel = role.sel ? modelButton(t, role, { disabled: busy }, cx)
        : button(`role-profile-agent-${id}`, "Set account and model", {
          disabled: busy || !data?.defaults, onClick: () => { role.sel = { ...data.defaults }; },
        });
      return v_flex().gap(6).py(8).border_t_1().border_color(t.input)
        .child(title(label))
        .child(h_flex().gap(6).flex_wrap().items_center().child(selectModel)
          .when(Boolean(role.sel), el => el.child(button(`role-profile-reset-${id}`, "Use role default", {
            kind: "plain", disabled: busy,
            onClick: () => { edit.roles[id] = { sel: null }; },
          })))
          .when(!role.sel, el => el.child(hint(t, role.sel === undefined ? "Inherits Planner settings" : "Role default"))))
        .when(Boolean(unavailable), el => el.child(hint(t, formatRole(data, role.sel))))
        .when(Boolean(role.sel?.profile), el => el.child(registered
          ? button(`role-profile-args-${id}`, "Edit registered profile arguments…", { disabled: busy || !registered.available, onClick: (_e, cx) => beginProfileArgs(view, registered, cx) })
          : hint(t, "Registered profile unavailable on this machine.")))
        .when(PROFILE_APPROVALS.includes(id), el => el.child(approvals(id, true)));
    }))
    .when(unsupported.length > 0, el => el.child(hint(t, `Native Auto-review is unavailable on this machine for ${unsupported.map(role => role.title).join(", ")}.`)))
    .child(title("Review policy"))
    .child(Textarea.new(edit.policy).w_full());
}

export function roleProfileDialog(view, t, cx) {
  const edit = view.roleProfileEdit;
  if (!edit) return div();
  const busy = Boolean(view.roleProfileBusy);
  const remove = edit.mode === "remove";
  return div().id("role-profile-modal").absolute().inset_0().bg("#00000080").flex().items_center().justify_center()
    .on_click((_e, cx) => cx.stop_propagation())
    .child(v_flex().id("role-profile-popup").w(580).max_w(650).max_h(730).p(18).gap(10)
      .when(!remove, el => el.h_full())
      .bg(t.popover).border_1().border_color(t.border).rounded(12).shadow_lg()
      .on_click((_e, cx) => cx.stop_propagation())
      .child(div().id("role-profile-form-scroll").min_h(0).overflow_y_scrollbar()
        .when(!remove, el => el.flex_1())
        .child(remove ? v_flex().gap(8).child(title(`Remove ${nameOf(edit.original) || "this profile"}?`))
          .when(edit.closed.length > 0, el => el
            .child(hint(t, "This clears the profile from these closed spaces and turns off their backups that use it."))
            .child(v_flex().id("role-profile-closed-assignments").max_h(200).overflow_y_scrollbar()
              .children(edit.closed.map(row => hint(t, `${row.name}${row.backup && !row.primary ? " · Backup" : ""}`)))))
          : profileForm(view, t, cx, edit, busy)))
      .when(Boolean(view.roleProfileError), el => el.child(hint(t, view.roleProfileError)))
      .child(h_flex().gap(8)
        .child(button("role-profile-save", remove ? "Remove" : "Save", { kind: "primary", disabled: busy, onClick: (_e, cx) => save(view, edit, cx) }))
        .child(button("role-profile-cancel", "Cancel", { disabled: busy, onClick: (_e, cx) => cancel(view, cx) }))));
}
