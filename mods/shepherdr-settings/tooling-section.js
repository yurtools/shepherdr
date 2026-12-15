import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { ROLES, TOOLING, toolingEntry, toolingRows } from "./core/settings.js";
import { button, RADIUS, TEXT } from "./ui.js";

const roleLabel = ({ id, title }) => id === "worker" ? "Worker" : title;
const roleSummary = (roles) => roles ? ROLES.filter(({ id }) => roles.includes(id)).map(roleLabel).join(", ") : "All roles";
const hint = (t, text) => div().text_size(TEXT.label).text_color(t.dim).child(text);

function change(view, state, scope, entry, removing, cx) {
  if (view.scope !== scope || state.busy) return;
  state.busy = true;
  state.error = "";
  cx.spawn(async (cx) => {
    try {
      const ok = await view.apply((next) => {
        const own = view.target(next, scope);
        const entries = own.tooling ?? [];
        if (!Array.isArray(entries)) throw Error("The saved skill list is invalid.");
        if (removing) {
          const index = entries.findIndex((saved) => JSON.stringify(toolingEntry(saved)) === JSON.stringify(entry));
          if (index < 0) throw Error("This skill changed. Select it again to remove it.");
          const remaining = entries.filter((_, i) => i !== index);
          if (remaining.length) own.tooling = remaining;
          else delete own.tooling;
        } else {
          if (entries.some((saved) => toolingEntry(saved)?.path === entry.path)) throw Error("This skill is already listed at this level.");
          own.tooling = [...entries, entry];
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

function add(view, state, edit, cx) {
  if (view.tooling !== state || state.edit !== edit || state.busy) return;
  const entry = toolingEntry({ name: edit.name.value(), path: edit.path.value(), roles: [...edit.roles] });
  if (!entry || !edit.roles.size) {
    state.error = !edit.roles.size ? "Select at least one role." : "Enter a name of up to 80 characters and an absolute or ~/ path to a Markdown file.";
    return cx.notify();
  }
  if (entry.path === TOOLING.path) {
    state.error = "The built-in Shepherdr skill is already available.";
    return cx.notify();
  }
  change(view, state, edit.scope, entry, false, cx);
}

function begin(view, state, cx) {
  const edit = {
    scope: view.scope,
    name: InputState.new({ placeholder: "Skill name" }),
    path: InputState.new({ placeholder: "~/skills/example/SKILL.md" }),
    roles: new Set(ROLES.map(({ id }) => id)),
  };
  for (const input of [edit.name, edit.path]) {
    input.on("change", (_e, cx) => { state.error = ""; cx.notify(); });
    input.on("submit", (_e, cx) => add(view, state, edit, cx));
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
      .child(button("tooling-save", state.busy ? "Saving…" : "Add skill", {
        kind: "primary", disabled: state.busy, onClick: (_e, cx) => add(view, state, edit, cx),
      }))
      .child(button("tooling-cancel", "Cancel", {
        kind: "plain", disabled: state.busy, onClick: () => { state.edit = null; state.error = ""; },
      })));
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
        .child(hint(t, entry.path).truncate().tooltip(entry.path));
      return view.row(t, entry.name, description, own ? button(`tooling-remove-${index}`, "Remove", {
        kind: "plain", disabled: state.busy, onClick: (_e, cx) => change(view, state, scope, entry, true, cx),
      }).accessibility_label(`Remove ${entry.name}`) : null);
    }))
    .when(Boolean(state.error), (el) => el.child(div().pt(8).text_size(TEXT.label).text_color(t.blocked).child(state.error)))
    .child(state.edit ? form(view, state, state.edit, t)
      : h_flex().pt(12).child(button("tooling-add", "Add skill", { kind: "primary", disabled: state.busy, onClick: (_e, cx) => begin(view, state, cx) })));
}
