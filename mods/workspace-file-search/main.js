import { View, div } from 'gpui-kit';
import { v_flex, Input, InputState } from 'gpui-base';
import { props, exec, hc, shared, appHome, theme, closeOverlay } from 'herdr';
import * as fs from 'fs/promises';
import { queueReference, referenceTargets } from './file-reference.js';
import { fileTab, openWorkspaceFile } from './workspace-file-open.js';
import { fileLocation } from './core/documents.js';
import { remoteConnection } from './core/remote-session.js';
import { spaces } from './live.js';
import { keepKeys, dropKeys } from './keyholder.js';
import { menuRow, plainError } from './ui.js';

const CHECK_FILE = 'import os,sys\nroot=os.path.realpath(sys.argv[1]); path=os.path.realpath(os.path.join(root,sys.argv[2]))\nraise SystemExit(0 if os.path.commonpath([root,path])==root and os.path.isfile(path) else 1)';

export default class FileSearch extends View {
  init(_props, cx) {
    this.target = props() ?? {};
    const p = this.target;
    this.forOpen = p.intent === 'open';
    this.rows = []; this.selected = 0; this.loading = true;
    this.holder = `dialog:project-files:${p.overlay ?? 'picker'}`;
    this.handle = cx.focus_handle(); this.handle.focus();
    keepKeys(this.holder); cx.timer.every(1500, () => keepKeys(this.holder));
    this.search = InputState.new({ placeholder: 'Search project files…' });
    this.search.on('change', (_e, cx) => { this.selected = 0; cx.notify(); });
    this.search.focus();
    cx.timer.after(150, () => this.search.focus());
    cx.spawn(async cx => {
      try {
        const code = await fs.readFile(`${appHome()}/mods/workspace-file-search/bin/herdr-project-files`, 'utf8');
        if (this.forOpen) {
          if (!this.sameScope()) throw Error('The selected project changed.');
          this.owner = await this.connection();
        }
        const mode = this.forOpen ? ['filesystem'] : [];
        const result = await exec('python3', ['-c', code, p.root ?? '', ...mode], { on: p.on ?? null, timeout: 10000 });
        const out = JSON.parse(result.stdout);
        if (result.code !== 0 || out.error) throw Error(out.error || result.stderr);
        if (this.forOpen && (!this.sameScope() || await this.connection() !== this.owner || !this.sameScope()))
          throw Error('The selected project changed.');
        if (!Array.isArray(out.files)) throw Error('Project files could not be read.');
        this.rows = out.files; this.root = out.root; this.limited = out.limited;
      } catch (e) { this.error = plainError(e); }
      this.loading = false; cx.notify();
    });
  }

  sameScope() {
    const p = this.target, info = fileLocation(spaces().find(s => s.active), shared('workspace.roots') ?? {});
    return !this.closed && info.space === p.space && info.cwd === p.root && info.on === (p.on ?? null) && fileTab(info) === p.tab;
  }

  async connection() {
    return this.target.on ? JSON.stringify(await remoteConnection(hc, this.target.on + '/files')) : null;
  }

  matches() {
    const q = (this.search.value() ?? '').trim().toLowerCase();
    return this.rows.filter(p => !q || p.toLowerCase().includes(q))
      .sort((a, b) => Number(b.split('/').pop().toLowerCase().startsWith(q)) - Number(a.split('/').pop().toLowerCase().startsWith(q)))
      .slice(0, 80);
  }

  choose(file, cx) {
    if (!file || this.busy) return;
    const p = this.target;
    if (!this.forOpen) {
      const space = spaces().find(s => s.id === p.space), target = referenceTargets(space).find(x => x.pane === p.pane);
      if (!target) { this.error = 'That chat closed. Open the file picker from another chat.'; cx.notify(); return; }
      queueReference(target, { file: `${this.root}/${file}`, root: this.root, on: p.on ?? null, token: p.token });
      closeOverlay(p.overlay); return;
    }
    if (!this.rows.includes(file) || file.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\0'))) return;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        if (!this.sameScope() || await this.connection() !== this.owner || !this.sameScope()) throw Error('The selected project changed.');
        const result = await exec('python3', ['-c', CHECK_FILE, p.root, file], { on: p.on ?? null, timeout: 10000 });
        if (result.code !== 0) throw Error('That file is unavailable. Reopen Find file to refresh the results.');
        if (!this.sameScope() || await this.connection() !== this.owner || !this.sameScope()) throw Error('The selected project changed.');
        await openWorkspaceFile({ cwd: p.root, on: p.on ?? null, space: p.space }, p.tab, file);
        if (!this.closed) closeOverlay(p.overlay);
      } catch (e) { if (!this.closed) { this.error = plainError(e); cx.notify(); } }
      finally { this.busy = false; }
    });
  }

  render(cx) {
    const t = theme(), rows = this.matches();
    return v_flex().id('project-file-picker').track_focus(this.handle).size_full().p(12).gap(8).bg(t.popover)
      .on_key_down((e, cx) => {
        if (e.key === 'escape') closeOverlay(this.target.overlay);
        else if (e.key === 'down') this.selected = Math.max(0, Math.min(rows.length - 1, this.selected + 1));
        else if (e.key === 'up') this.selected = Math.max(0, this.selected - 1);
        else if (e.key === 'enter') this.choose(rows[this.selected], cx);
        cx.notify();
      })
      .child(div().font_semibold().child(this.forOpen ? 'Find file' : 'Reference a project file'))
      .child(Input.new(this.search).w_full())
      .when(!this.forOpen, el => el.child(div().text_size(11).text_color(t.dim).child('Adds a file to this draft.')))
      .child(v_flex().id('project-file-results').flex_1().min_h(0).overflow_y_scroll()
        .when(this.loading, el => el.child(div().p(8).child('Loading project files…')))
        .when(!!this.error, el => el.child(div().p(8).text_color(t.blocked).child(this.error)))
        .children(rows.map((file, i) => menuRow(`project-file-${i}`, file, {
          onClick: (_e, cx) => this.choose(file, cx),
        }).when(i === this.selected, el => el.bg(t.selected))))
        .when(!this.loading && !this.error && !rows.length, el => el.child(div().p(8).text_color(t.dim).child('No matching files.'))))
      .when(this.limited, el => el.child(div().text_size(11).text_color(t.dim).child('Listing limited to 5,000 files.')));
  }

  close() { this.closed = true; this.search?.release(); dropKeys(this.holder); }
}
