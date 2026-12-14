import { div, svg } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { exec, machines, run, setShared, shared } from 'herdr';
import { spaces } from './live.js';
import { checkClosedSpaceSettings, saveClosedSpace } from './closed-space-settings.js';
import { PUSH, pushBody } from './core/settings-mirror.js';
import { button, RADIUS, TEXT, toast } from './ui.js';

const ROW_LIMIT = 40;
const REOPENED = 'spaces.closed.reopen-receipts';
const ready = machine => machines().some(m => (m.name ?? null) === machine && m.layout === 'ready');
const activate = (e, cx, handler) => {
  if (e.key !== 'enter' && e.key !== 'space' && e.key !== ' ') return;
  cx.stop_propagation();
  handler(e, cx);
};

function action(id, label, disabled, onClick, kind = 'secondary') {
  return button(id, label, { size: 'xs', disabled, onClick, kind })
    .when(!disabled, el => el.tab_stop(true).accessibility_label(label).on_key_down((e, cx) => activate(e, cx, onClick)));
}

export class RecentSpaces {
  constructor(cx) {
    this.expanded = localStorage.getItem('spaces.closed.expanded') === 'yes';
    this.find = InputState.new({ placeholder: 'Find closed spaces' });
    this.find.on('change', (_e, cx) => { this.limit = ROW_LIMIT; cx.notify(); });
    this.limit = ROW_LIMIT;
    if (this.expanded) this.refresh(cx);
    cx.timer.every(2500, cx => {
      if (!this.expanded || this.busy) return;
      const key = JSON.stringify(spaces().map(space => space.id).sort());
      if (key !== this.layout || Date.now() - (this.lastRead ?? 0) >= 60000) {
        this.layout = key;
        this.refresh(cx);
      }
    });
  }

  toggle(cx) {
    this.expanded = !this.expanded;
    localStorage.setItem('spaces.closed.expanded', this.expanded ? 'yes' : 'no');
    if (this.expanded) this.refresh(cx);
    else this.confirm = null;
    cx.notify();
  }

  refresh(cx) {
    if (this.reading || this.busy) return;
    this.reading = true;
    this.lastRead = Date.now();
    const generation = this.generation;
    cx.spawn(async cx => {
      try {
        const result = await exec('herdr-task', ['recent-spaces', '--all-machines'], { timeout: 8000 });
        const rows = !result.code && JSON.parse(result.stdout).spaces;
        if (!Array.isArray(rows)) throw Error('The saved spaces could not be read.');
        if (generation === this.generation) this.rows = rows;
        this.readError = null;
      } catch {
        this.readError = 'The saved spaces could not be read.';
      } finally {
        this.reading = false;
        cx.notify();
      }
    });
  }

  act(row, reopen, cx) {
    if (this.busy) return;
    this.generation = (this.generation ?? 0) + 1;
    this.busy = row.space;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const check = () => {
          if (reopen && !ready(row.machine)) throw Error('Wait for the machine’s space list to reconnect.');
          if (spaces().some(space => space.id === row.space)) throw Error('This space is already open.');
        };
        check();
        await checkClosedSpaceSettings(row.space);
        let opened = shared(REOPENED)?.[row.space] ?? null;
        let usedBackup = null;
        if (reopen) {
          if (!opened) {
            const folder = await exec('test', ['-d', row.folder], { on: row.machine });
            if (folder.code !== 0) throw Error('The saved project folder is unavailable.');
            check();
            // Wait to start any Assistant until this space's settings are available.
            setShared('spaces.closed.opening', { machine: row.machine, folder: row.folder, name: row.name, at: Date.now() });
            const result = await exec('herdr-app', ['do', 'space.new', JSON.stringify({
              name: row.name, folder: row.folder, machine: row.machine ?? '', focus: false,
            })]);
            const id = !result.code && JSON.parse(result.stdout).space;
            if (typeof id !== 'string' || !id) throw Error('Herdr could not confirm the space reopened.');
            opened = { id: row.machine && !id.includes('/') ? `${row.machine}/${id}` : id,
              name: row.name, folder: row.folder, machine: row.machine };
            setShared(REOPENED, { ...(shared(REOPENED) ?? {}), [row.space]: opened });
          }
          const status = await exec('herdr-task', ['backup-status', '--space', row.space.split('/').pop()],
            { on: row.machine, timeout: 3000 }).catch(() => null);
          try { if (status?.code === 0) usedBackup = JSON.parse(status.stdout).used; } catch {}
        } else if (opened) {
          throw Error('Finish saving this reopened space before removing its saved entry.');
        }
        const saved = await saveClosedSpace(row.space, opened, check, usedBackup);
        if (opened) {
          const receipts = { ...(shared(REOPENED) ?? {}) };
          delete receipts[row.space];
          setShared(REOPENED, receipts);
        }
        this.rows = this.rows?.filter(item => item.space !== row.space);
        this.confirm = null;
        if (row.machine && ready(row.machine)) {
          const pushed = await exec('sh', ['-c', PUSH, 'sh', pushBody(saved, row.machine)], { on: row.machine }).catch(() => null);
          if (pushed?.code !== 0) toast({ title: 'Saved on this computer', body: 'The linked machine’s settings could not be refreshed.', level: 'info' });
        }
        if (opened) run('space.select', { id: opened.id });
      } catch (e) {
        this.error = { space: row.space, message: String(e?.message ?? e) };
      } finally {
        this.busy = null;
        cx.notify();
      }
    });
  }

  render(t) {
    const expanded = this.expanded;
    const header = h_flex().id('closed-spaces-toggle').h(28).gap(7).px(8).items_center().flex_none().rounded(RADIUS.card)
      .cursor_pointer().tab_stop(true).accessibility_label(expanded ? 'Collapse closed spaces' : 'Expand closed spaces')
      .hover(style => style.bg(t.hover)).on_click((_e, cx) => this.toggle(cx))
      .on_key_down((e, cx) => activate(e, cx, (_e, cx) => this.toggle(cx)))
      .child(div().flex_1().min_w(0).text_size(TEXT.label).font_medium().text_color(t.muted).child('Closed spaces'))
      .child(svg(`mods/workspace-chrome/chevron-${expanded ? 'down' : 'right'}.svg`).size(12).text_color(t.muted));
    const section = v_flex().id('closed-spaces').flex_none().pt(4).child(header);
    if (!expanded) return section;
    const open = new Set(spaces().map(s => s.id));
    const available = new Set(machines().filter(m => m.layout === 'ready').map(m => m.name ?? null));
    const query = this.find.value().trim().toLowerCase();
    const rows = (this.rows ?? []).filter(row => !open.has(row.space) &&
      [row.name, row.folder, row.machine].some(text => text?.toLowerCase().includes(query)));
    const hint = (message, color = t.muted) => div().px(8).py(3).text_size(TEXT.label).text_color(color).child(message);
    return section.child(div().px(6).py(3).child(Input.new(this.find).w_full()))
      .when(Boolean(this.readError), el => el.child(hint(this.readError, t.blocked)))
      .when(!rows.length && !this.readError, el => el.child(hint(
        !this.rows ? 'Loading closed spaces…' : query ? 'No matching closed spaces.' : 'No closed spaces.')))
      .children(rows.slice(0, this.limit).map(row => {
        const confirm = this.confirm === row.space;
        const receipt = shared(REOPENED)?.[row.space];
        const busy = Boolean(this.busy);
        const canReopen = available.has(row.machine) && Boolean(row.folder);
        const detail = [row.machine, row.folder ?? 'Folder unavailable', !available.has(row.machine) && 'Machine unavailable']
          .filter(Boolean).join(' · ');
        return v_flex().id(`closed-space-${row.space}`).rounded(RADIUS.card).px(8).py(5).gap(3).flex_none()
          .child(h_flex().items_center().gap(4)
            .child(div().flex_1().min_w(0).truncate().accessibility_label(row.name).child(row.name))
            .when(!confirm, el => el
              .child(action(`closed-reopen-${row.space}`, receipt ? 'Save settings' : 'Reopen', busy || !canReopen,
                (_e, cx) => this.act(row, true, cx)))
              .child(action(`closed-remove-${row.space}`, 'Remove', busy || Boolean(receipt), (_e, cx) => {
                this.confirm = row.space;
                this.error = null;
                cx.notify();
              }, 'plain'))))
          .child(div().truncate().accessibility_label(detail).text_size(TEXT.label).text_color(t.muted).child(detail))
          .when(confirm, el => el
            .child(div().text_size(TEXT.label).text_color(t.muted).child('Remove this space’s saved Shepherdr settings? Its folder, files and history stay on disk.'))
            .child(h_flex().gap(6)
              .child(action(`closed-confirm-${row.space}`, 'Remove settings', busy, (_e, cx) => this.act(row, false, cx), 'primary'))
              .child(action(`closed-cancel-${row.space}`, 'Cancel', Boolean(this.busy), (_e, cx) => { this.confirm = null; cx.notify(); }))))
          .when(this.error?.space === row.space, el => el.child(hint(this.error.message, t.blocked)));
      }))
      .when(rows.length > this.limit, el => el.child(h_flex().px(8).py(3)
        .child(action('closed-spaces-more', 'Show more', false, (_e, cx) => { this.limit += ROW_LIMIT; cx.notify(); }))));
  }
}
