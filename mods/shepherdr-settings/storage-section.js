import { div } from "gpui-kit";
import { v_flex, InputState, Input } from "gpui-base";
import { TEMP_FOLDER, tempFolderPath } from "./core/settings.js";

const section = "storage", field = "temp_folder";
const current = (view) => String(view.chain(section, field).find((item) => item.value !== undefined)?.value ?? "");

export function storageInit(view) {
  const state = { input: InputState.new({ placeholder: TEMP_FOLDER.system }), shown: null, scope: undefined, error: "", focus: false };
  const save = (_event, cx) => {
    if (state.scope !== view.scope) return;
    const path = tempFolderPath(state.input.value());
    state.error = path === null ? TEMP_FOLDER.invalid : "";
    if (path !== null && path !== current(view)) {
      if (path) view.set(section, field, path, cx);
      else {
        state.input.set_value(String(view.inherited(section, field)?.value ?? ""));
        view.reset(section, field, cx);
      }
    }
    cx.notify();
  };
  state.input.on("focus", (_event, cx) => { state.focus = true; cx.notify(); });
  state.input.on("blur", (event, cx) => { state.focus = false; save(event, cx); });
  state.input.on("submit", save);
  return state;
}

export function storageSection(view, t, title) {
  const state = view.storage, value = current(view);
  if (state.scope !== view.scope || (!state.focus && value !== state.shown)) {
    state.scope = view.scope;
    state.shown = value;
    state.error = "";
    state.input.set_value(value);
  }
  const reset = (cx) => {
    state.error = "";
    state.input.set_value(String(view.inherited(section, field)?.value ?? ""));
    view.reset(section, field, cx);
  };
  const control = v_flex().w(224).gap(5)
    .child(Input.new(state.input).w_full().h(30).px(10).rounded(7).border_1()
      .border_color(state.error ? t.blocked : state.focus ? t.accent : t.input)
      .bg(t.background).text_size(13).text_color(t.foreground).accessibility_label(TEMP_FOLDER.title))
    .when(Boolean(state.error), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.blocked).child(state.error)));
  return v_flex().child(view.title(t, title))
    .child(view.row(t, TEMP_FOLDER.title, TEMP_FOLDER.about, control, view.scoped(section, field, reset)));
}
