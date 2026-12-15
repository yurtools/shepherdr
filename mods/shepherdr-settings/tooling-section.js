import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { home, openOverlay } from "herdr";
import { ROLES, TOOLING, toolingEntry, toolingRows } from "./core/settings.js";
import { button, RADIUS, TEXT } from "./ui.js";

const roleLabel = ({ id, title }) => id === "worker" ? "Worker" : title;
const roleSummary = (roles) => roles ? ROLES.filter(({ id }) => roles.includes(id)).map(roleLabel).join(", ") : "All roles";
const hint = (t, text) => div().text_size(TEXT.label).text_color(t.dim).child(text);

function change(view, state, scope, entry, operation, cx, previous = entry) {
  if (view.scope !== scope || state.busy) return;
  state.busy = true;
  state.error = "";
  cx.spawn(async (cx) => {
    try {
      const ok = await view.apply((next) => {
        const own = view.target(next, scope);
        const entries = own.tooling ?? [];
        if (!Array.isArray(entries)) throw Error("The saved skill list is invalid.");
        const index = operation === "add" ? -1 : entries.findIndex((saved) => JSON.stringify(toolingEntry(saved)) === JSON.stringify(previous));
        if (operation !== "add" && index < 0) throw Error("This skill changed. Open its current settings and try again.");
        if (operation === "remove") {
          const remaining = entries.filter((_, i) => i !== index);
          if (remaining.length) own.tooling = remaining;
          else delete own.tooling;
        } else {
          if (entries.some((saved, i) => i !== index && toolingEntry(saved)?.path === entry.path)) throw Error("This skill is already listed at this level.");
          own.tooling = index === -1 ? [...entries, entry] : entries.map((saved, i) => i === index ? entry : saved);
        }
      });
      if (!ok) throw Error("Tooling settings could not be saved. Try again.");
      state.edit = null;
    } catch (error) {
      state.error = error.message;
    } finally {
      state.busy = false;
      cx.notify();
    }
  });
}

function saveEntry(view, state, edit, cx) {
  if (view.tooling !== state || state.edit !== edit || state.busy) return;
  const description = edit.description.value().trim();
  if (description.length > TOOLING.descriptionLimit) {
    state.error = `Use up to ${TOOLING.descriptionLimit} characters for the description.`;
    return cx.notify();
  }
  const entry = toolingEntry({ name: edit.name.value(), path: edit.path.value(), description, roles: [...edit.roles] });
  if (!entry || !edit.roles.size) {
    state.error = !edit.roles.size ? "Select at least one role." : "Enter a name of up to 80 characters and an absolute or ~/ path to a Markdown file.";
    return cx.notify();
  }
  if (entry.path === TOOLING.path) {
    state.error = "The built-in Shepherdr skill is already available.";
    return cx.notify();
  }
  change(view, state, edit.scope, entry, edit.previous ? "edit" : "add", cx, edit.previous ?? entry);
}

function begin(view, state, cx, entry = null) {
  const edit = {
    scope: view.scope,
    name: InputState.new({ placeholder: "Skill name" }),
    path: InputState.new({ placeholder: "~/skills/example/SKILL.md" }),
    description: InputState.new({ placeholder: TOOLING.descriptionPlaceholder }),
    roles: new Set(entry?.roles ?? ROLES.map(({ id }) => id)),
    previous: entry,
  };
  edit.name.set_value(entry?.name ?? "");
  edit.path.set_value(entry?.path ?? "");
  edit.description.set_value(entry?.description ?? "");
  for (const input of [edit.name, edit.path, edit.description]) {
    input.on("change", (_e, cx) => { state.error = ""; cx.notify(); });
    input.on("submit", (_e, cx) => saveEntry(view, state, edit, cx));
  }
  state.edit = edit;
  state.error = "";
  cx.notify();
}

function form(view, state, edit, t) {
  const field = (id, label, input) => v_flex().gap(5)
    .child(hint(t, label))
    .child(div().id(id).h(32).px(9).flex().items_center().rounded(RADIUS.control).border_1().border_color(t.input)
      .child(Input.new(input).w_full().accessibility_label(label).text_size(TEXT.body).text_color(t.foreground)));
  return v_flex().gap(10).pt(12)
    .child(field("tooling-name", "Name", edit.name))
    .child(field("tooling-path", "Markdown file", edit.path))
    .child(field("tooling-description", `${TOOLING.descriptionLabel} (optional)`, edit.description))
    .child(hint(t, "Available to"))
    .child(h_flex().gap(6).flex_wrap().children(ROLES.map((role) => {
      const selected = edit.roles.has(role.id);
      return button(`tooling-role-${role.id}`, selected ? `✓ ${roleLabel(role)}` : roleLabel(role), {
        kind: selected ? "secondary" : "plain", disabled: state.busy,
        onClick: (_e, cx) => {
          if (selected) edit.roles.delete(role.id);
          else edit.roles.add(role.id);
          state.error = "";
          cx.notify();
        },
      });
    })))
    .child(h_flex().gap(8)
      .child(button("tooling-save", state.busy ? "Saving…" : edit.previous ? "Save changes" : "Add skill", {
        kind: "primary", disabled: state.busy, onClick: (_e, cx) => saveEntry(view, state, edit, cx),
      }))
      .child(button("tooling-cancel", "Cancel", {
        kind: "plain", disabled: state.busy, onClick: () => { state.edit = null; state.error = ""; },
      })));
}

function guideLinks(t) {
  const folder = TOOLING.path.slice(1, TOOLING.path.lastIndexOf("/"));
  const links = h_flex().gap(4).flex_wrap().children(TOOLING.pages.map(({ file, title }) =>
    button(`tooling-guide-${file}`, title, { kind: "plain", onClick: () => openOverlay({
      mod: "coordinator", kind: "dialog", width: 760, height: 0.8,
      props: { view: "instructions", toolingPage: file, file: home() + folder + "/" + file, title: `Shepherdr guide · ${title}` },
    }) }).accessibility_label(`View or edit Shepherdr guide · ${title}`)));
  return v_flex().gap(2).child(hint(t, "View or edit guide")).child(links);
}

export function toolingSection(view, t) {
  const state = view.tooling;
  const scope = view.scope;
  return v_flex()
    .child(view.title(t, "Tooling"))
    .child(hint(t, TOOLING.description))
    .children(toolingRows(view.cfg, scope).map(({ source, ...entry }, index) => {
      const own = source === (scope ? "space" : "everywhere");
      const origin = source === "built-in" ? "Built in" : own ? (scope ? "This space" : "Everywhere") : "Inherited from Everywhere";
      const description = v_flex().min_w(0).gap(3)
        .child(hint(t, `${origin} · ${roleSummary(entry.roles)}`))
        .child(hint(t, entry.path).truncate().tooltip(entry.path))
        .when(Boolean(entry.description), (el) => el.child(hint(t, entry.description)))
        .when(source === "built-in", (el) => el.child(guideLinks(t)));
      return view.row(t, entry.name, description, own ? h_flex().gap(4)
        .child(button(`tooling-edit-${index}`, "Edit", {
          kind: "plain", disabled: state.busy, onClick: (_e, cx) => begin(view, state, cx, entry),
        }).accessibility_label(`Edit ${entry.name}`))
        .child(button(`tooling-remove-${index}`, "Remove", {
          kind: "plain", disabled: state.busy, onClick: (_e, cx) => change(view, state, scope, entry, "remove", cx),
        }).accessibility_label(`Remove ${entry.name}`)) : null);
    }))
    .when(Boolean(state.error), (el) => el.child(div().pt(8).text_size(TEXT.label).text_color(t.blocked).child(state.error)))
    .child(state.edit ? form(view, state, state.edit, t)
      : h_flex().pt(12).child(button("tooling-add", "Add skill", { kind: "primary", disabled: state.busy, onClick: (_e, cx) => begin(view, state, cx) })));
}
