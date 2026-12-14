import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { closeOverlay, exec, machines, openOverlay, props, run, spaces, theme } from "herdr";
import { button, TEXT } from "./ui.js";

export function openRecentSpaces(machine) {
  openOverlay({ mod: "spaces-chat", kind: "dialog", frame: "none", width: 570, height: 440,
    props: { view: "recent-spaces", machine: machine ?? null } });
}

function present(row, machine) {
  return spaces().find(s => (s.machine ?? null) === machine &&
    (s.id === row.space || (s.folder === row.folder && s.name === row.name)));
}

export class RecentSpaces {
  init(cx) {
    const p = props();
    this.machine = p.machine ?? null;
    this.overlay = p.overlay;
    this.rows = null;
    this.find = InputState.new({ placeholder: "Find by name or folder" });
    this.find.on("change", (_e, cx) => cx.notify());
    cx.spawn(async cx => {
      try {
        const r = await exec("herdr-task", ["recent-spaces", ...(this.machine ? ["--machine", this.machine] : [])], { timeout: 8000 });
        if (r.code) throw Error("Recent spaces could not be read.");
        this.rows = JSON.parse(r.stdout).spaces;
      } catch { this.error = "Recent spaces could not be read."; }
      cx.notify();
    });
  }

  reopen(row, cx) {
    if (this.opening) return;
    this.opening = row.space;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (this.machine && !machines().some(m => m.name === this.machine && m.layout === "ready"))
          throw Error(`${this.machine} is unavailable.`);
        const existing = present(row, this.machine);
        if (existing) { run("space.select", { id: existing.id }); closeOverlay(this.overlay); return; }
        const folder = await exec("test", ["-d", row.folder], { on: this.machine });
        if (folder.code !== 0) throw Error("The saved project folder is unavailable.");
        const now = present(row, this.machine);
        if (now) { run("space.select", { id: now.id }); closeOverlay(this.overlay); return; }
        const r = await exec("herdr-app", ["do", "space.new", JSON.stringify({ name: row.name, folder: row.folder,
          ...(this.machine ? { machine: this.machine } : {}) })]);
        if (r.code || !JSON.parse(r.stdout).space) throw Error("Could not confirm that the space reopened.");
        closeOverlay(this.overlay);
      } catch (e) {
        this.error = String(e?.message ?? e); cx.notify();
      } finally { this.opening = null; }
    });
  }

  render() {
    const t = theme(), query = this.find.value().trim().toLowerCase();
    const rows = (this.rows ?? []).filter(row => !present(row, this.machine) &&
      `${row.name} ${row.folder}`.toLowerCase().includes(query));
    return v_flex().id("recent-spaces").size_full().min_h(0).p(14).gap(8).rounded(10).bg(t.popover).border_1().border_color(t.border)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(TEXT.title).font_semibold().child("Recently closed spaces"))
        .child(button("recent-spaces-close", "Close", { disabled: Boolean(this.opening), onClick: () => closeOverlay(this.overlay) })))
      .child(div().text_size(TEXT.label).text_color(t.muted).child("Open a new space in a previously used project folder."))
      .child(Input.new(this.find).w_full())
      .when(Boolean(this.error), el => el.child(div().text_size(TEXT.label).text_color(t.blocked).child(this.error)))
      .child(v_flex().id("recent-spaces-results").flex_1().min_h(0).overflow_y_scrollbar().gap(3)
        .when(!rows.length && !this.error, el => el.child(div().p(8).text_size(TEXT.label).text_color(t.muted)
          .child(!this.rows ? "Loading recent spaces…" : query ? "No matching closed spaces." : "No recent closed spaces.")))
        .children(rows.map(row => h_flex().w_full().gap(8).items_center().px(6).py(5).rounded(5).flex_none()
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().font_medium().child(row.name))
            .child(div().truncate().text_size(TEXT.label).text_color(t.muted).tooltip(row.folder).child(row.folder)))
          .child(button(`recent-space-${row.space}`, this.opening === row.space ? "Opening…" : "Reopen",
            { disabled: Boolean(this.opening), onClick: (_e, cx) => this.reopen(row, cx) })))));
  }
}
