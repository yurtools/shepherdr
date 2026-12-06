import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { props, theme, closeOverlay, exec } from 'herdr';
import { button, TEXT, red, plainError } from './ui.js';
import { roleRestartCall } from './core/role-restart.js';

export default class Restarts extends View {
  init(_props, cx) {
    this.rows = []; this.detail = null; this.busy = false; this.error = ''; this.closed = false;
    this.go({ op: 'list' }, cx);
  }
  close() { this.closed = true; }
  go(request, cx) {
    if (this.busy || this.closed) return;
    this.busy = true; this.error = ''; cx.notify();
    cx.spawn(async cx => {
      try {
        const out = await roleRestartCall(argv => exec(argv[0], argv.slice(1)), request, this.owner);
        if (this.closed) return;
        this.owner = out.owner;
        if (request.op === 'list') { this.rows = out.restarts ?? []; this.detail = null; }
        else {
          this.detail = out;
          this.rows = this.rows.map(row => row.operation === out.operation ? out : row);
        }
      } catch (e) { if (!this.closed) this.error = plainError(e); }
      finally { this.busy = false; if (!this.closed) cx.notify(); }
    });
  }
  render() {
    const t = theme(), p = props() ?? {};
    const para = (text, color = t.muted) => div().text_size(TEXT.body).text_color(color).child(text);
    const action = (id, text, request, disabled = false) => {
      const enabled = !this.busy && !disabled;
      return button(id, text, {
        disabled: !enabled, onClick: (_e, cx) => this.go(request, cx),
      }).accessibility_label(text).when(enabled, el => el.tab_index(0).on_key_down((e, cx) => {
        if (['enter', 'space', ' '].includes(e.key)) { cx.stop_propagation(); this.go(request, cx); }
      }));
    };
    const row = r => v_flex().id(`restart-${r.operation}`).gap(5).p(10).border_1().border_color(t.border).rounded(6)
      .child(para(r.title || 'Agent restart', t.foreground))
      .child(para(r.message || r.phase || 'Outcome not yet verified'))
      .child(para(`Attempt ${r.operation} · ${r.phase}`, t.dim))
      .child(h_flex().gap(6)
        .child(action(`restart-inspect-${r.operation}`, 'Inspect', { op: 'status', operation: r.operation }))
        .child(action(`restart-recover-${r.operation}`, 'Recover', { op: 'recover', operation: r.operation }, !r.canRecover)));
    return v_flex().id('restart-recovery').size_full().min_h(0).p(16).gap(10).bg(t.popover)
      .on_key_down(e => { if (e.key === 'escape' && !this.busy) closeOverlay(p.overlay); })
      .child(para('Restart recovery', t.foreground).font_semibold())
      .child(para('Inspect the recorded attempt before recovering it. Recovery uses its saved conversation and settings.'))
      .when(!!this.error, el => el.child(para(this.error, red())))
      .child(v_flex().flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .when(this.busy, el => el.child(para('Checking restart receipts…')))
        .when(!!this.detail, el => el.child(row(this.detail)))
        .when(!this.detail, el => el.children(this.rows.map(row)))
        .when(!this.rows.length && !this.busy && !this.error, el => el.child(para('No recorded role restarts on this computer.'))))
      .child(h_flex().gap(6).justify_between()
        .child(action('restart-refresh', 'Refresh', { op: 'list' }))
        .child(button('restart-close', 'Close', { disabled: this.busy, onClick: () => closeOverlay(p.overlay) })));
  }
}
