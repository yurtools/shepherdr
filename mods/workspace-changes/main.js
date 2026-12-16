// Multi-repository workspace panel. Diff rendering derived from Herdr Changes (Apache-2.0; LICENSE-herdr).
import { View, div } from 'gpui-kit';
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from 'gpui-base';
import { spaces, shared, exec, readTextFile, appHome, theme, settings, hc } from 'herdr';
import { projectFolder } from './project-folder.js';
import { RefreshLane } from './core/pane-refresh.js';
import { DiffPreparation, EMPTY_DIFF } from './core/changes-diff.js';
import { remoteConnection } from './core/remote-session.js';
import { refreshButton, refreshDetail } from './pane-refresh-view.js';
import { FeatureChanges } from './feature-panel.js';

const current = () => {
  const space = spaces().find(s => s.active);
  return { space, key: JSON.stringify([space?.id, space?.machine, shared('workspace.roots')?.[space?.id] || space?.folder]) };
};
const fileKey = (root, path) => JSON.stringify([root, path]);
// Keep preparation inside the read transaction: the lane publishes neither
// rows nor the new receipt until all slices have finished. An overlapping
// request supersedes this attempt, using RefreshLane's one trailing read.
class DiffLane extends RefreshLane {
  current(ticket) {
    return super.current(ticket) && !this.dirty && (!ticket.matches || ticket.matches());
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const failure = error => ({ ok: false, error });
const verified = (data, contentKey = JSON.stringify(data), authorityKey = contentKey) => ({ ok: true, data, contentKey, authorityKey });
const absolute = path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0');
const relative = path => typeof path === 'string' && !!path && path.split('/').every(p => p && p !== '.' && p !== '..' && !p.includes('\0'));
const stamp = value => Array.isArray(value) && value.length === 3 && absolute(value[0]) &&
  value.slice(1).every(v => typeof v === 'string' && /^\d+$/.test(v));
const repoStamp = (value, root) => Array.isArray(value) && value.length === 2 && stamp(value[0]) && value[0][0] === root && stamp(value[1]);
const strings = value => Array.isArray(value) && value.every(v => typeof v === 'string');
const count = n => Number.isSafeInteger(n) && n >= 0;
const head = v => v === null || typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
const receipt = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const presentation = ({ identity, head, hasHead, receipt, ...repo }) => repo;

// The Python collector explicitly distinguishes complete and bounded/failed
// output. Validate the whole inventory before equality or selection pruning.
function snapshotData(data) {
  if (!data || !stamp(data.folderIdentity) || !strings(data.roots) || !data.roots.every(absolute) ||
      !strings(data.warnings) || !strings(data.discoveryWarnings) || !Array.isArray(data.repos) ||
      typeof data.partial !== 'boolean') throw Error('Malformed repository snapshot');
  const roots = new Set(data.roots);
  if (roots.size !== data.roots.length || data.repos.length > roots.size || roots.size > 50) throw Error('Malformed repository inventory');
  let total = 0;
  const discovery = new Set(data.discoveryWarnings);
  const errors = data.warnings.filter(warning => !discovery.has(warning));
  if ([...discovery].some(warning => !data.warnings.includes(warning))) throw Error('Malformed repository discovery warnings');
  const repos = data.repos.map(r => {
    if (!r || !roots.delete(r.root)) throw Error('Malformed repository inventory');
    if (r.error !== undefined) {
      if (!data.partial || typeof r.error !== 'string' || !r.error || r.count !== 0 ||
          !Array.isArray(r.files) || r.files.length) throw Error('Malformed repository status error');
      errors.push(r.error);
      return { root: r.root, error: r.error };
    }
    if (!repoStamp(r.identity, r.root) || typeof r.name !== 'string' ||
        typeof r.branch !== 'string' || !receipt(r.receipt) || !head(r.head) || r.hasHead !== (r.head !== null) ||
        !count(r.count) || !Array.isArray(r.files) || r.files.length > r.count)
      throw Error('Malformed repository status');
    if (r.files.length !== r.count) errors.push('Incomplete repository file inventory');
    const paths = new Set();
    const files = r.files.map(f => {
      if (!f || !relative(f.path) || paths.has(f.path) || !['A', 'D', 'M', 'U'].includes(f.status) ||
          !count(f.add) || !count(f.del) || typeof f.fresh !== 'boolean' ||
          (f.binary !== undefined && typeof f.binary !== 'boolean')) throw Error('Malformed changed file');
      paths.add(f.path);
      return { path: f.path, status: f.status, fresh: f.fresh, add: f.add, del: f.del, ...(f.binary === undefined ? {} : { binary: f.binary }) };
    });
    total += files.length;
    return { root: r.root, identity: r.identity, name: r.name, branch: r.branch, head: r.head, hasHead: r.hasHead, receipt: r.receipt, count: r.count, files };
  });
  if (total > 1000) throw Error('Malformed repository file inventory');
  if (roots.size) errors.push('Incomplete repository inventory');
  // A complete envelope must not contradict itself. A valid partial
  // envelope can establish source identity but cannot establish freshness.
  if (!data.partial && (errors.length || discovery.size)) throw Error([...errors, ...discovery].join(' · '));
  repos.sort((a, b) => Number(Boolean(b.count)) - Number(Boolean(a.count)) || (a.name ?? '').localeCompare(b.name ?? '') || a.root.localeCompare(b.root));
  return { data: { repos, roots: [...data.roots].sort(), folderIdentity: data.folderIdentity, discoveryWarnings: [...discovery] },
    error: data.partial && (errors.length || !discovery.size) ? [...new Set(errors)].join(' · ') || 'Incomplete repository snapshot' : null };
}

export default class WorkspaceChanges extends View {
  init(props, cx) {
    this.repos = []; this.roots = [];
    this.drafts = {}; this.filter = ''; this.collapsed = new Set();
    this.handle = cx.focus_handle();
    this.checkout = props?.checkout === true;
    if (!this.checkout) this.featurePanel = new FeatureChanges(current);
    this.refreshVisible(cx, true);
    cx.timer.every(10000, cx => this.refreshVisible(cx));
  }
  showingFeatures() {
    return this.featurePanel && !this.checkout && !current().space?.machine;
  }
  refreshVisible(cx, manual = false) {
    if (this.closed) return;
    if (this.showingFeatures()) this.featurePanel.refresh(cx, manual);
    else this.refresh(cx, manual);
  }
  openCheckout(cx) {
    this.featurePanel?.reset();
    this.checkout = true;
    this.refresh(cx, true);
    cx.notify();
  }
  openFeatures(cx) {
    if (this.busy) return;
    this.save();
    this.retire(this.context);
    this.context = null;
    this.checkout = false;
    this.featurePanel.refresh(cx, true);
    cx.notify();
  }
  save() {
    if (!this.stateKey) return;
    localStorage.setItem(this.stateKey, JSON.stringify({ filter: this.filter, collapsed: [...this.collapsed], drafts: this.drafts }));
  }
  restore(key, drawing = false) {
    this.stateKey = `repositories:${key}`;
    let saved; try { saved = JSON.parse(localStorage.getItem(this.stateKey) || '{}'); } catch { saved = {}; }
    this.filter = typeof saved?.filter === 'string' ? saved.filter : '';
    this.collapsed = new Set(Array.isArray(saved?.collapsed) ? saved.collapsed : []);
    this.drafts = saved?.drafts && typeof saved.drafts === 'object' && !Array.isArray(saved.drafts) ? saved.drafts : {};
    if (drawing) { this.retiredInput ??= this.input; this.input = null; }
    else this.restoreInput();
  }
  // A retained input/submit handler belongs to one repository selection.
  // Keep the same native input on polls; only replace it on scope/filter change.
  restoreInput() {
    const context = this.context, root = this.filter;
    const oldInput = this.input ?? this.retiredInput;
    this.retiredInput = null;
    const input = this.input = InputState.new({ placeholder: 'Commit message' });
    input.set_value(this.drafts[root] || '');
    const selected = () => this.valid(context) && this.input === input && this.filter === root;
    input.on('change', (_e, cx) => {
      if (!selected()) return;
      if (root) { this.drafts[root] = input.value(); this.save(); }
      cx.notify();
    });
    oldInput?.release();
    // Enter is bound to the same rendered guard as the Commit button, not
    // a retained InputState submit callback which could acquire new authority.
  }
  async backend(context, command, payload = {}) {
    this.source ??= await readTextFile(`${appHome()}/mods/workspace-changes/repositories.py`);
    if (!this.source) throw new Error('Changes helper is missing; reinstall Yurherdr');
    const r = await exec('python3', ['-c', this.source, JSON.stringify({ command, folder: context.folder, ...payload })],
      { on: context.on, timeout: command === 'commit' ? 120000 : 45000 });
    let result; try { result = JSON.parse(r.stdout); } catch { throw new Error(r.stderr || 'Changes requires Python 3 and Git on the space machine'); }
    if (r.code !== 0 || !result || typeof result !== 'object' || result.error) throw new Error(result?.error || r.stderr || 'Changes operation failed');
    return result;
  }
  valid(context) { return !!context && !this.closed && this.context === context && current().key === context.key; }
  async readLink(context) {
    if (!context.on) return null;
    try { return await remoteConnection(hc, context.on + '/changes'); }
    catch { throw Error('Machine connection could not be verified'); }
  }
  retire(context) {
    if (!context) return;
    context.cycle.dispose(); context.snapshot.dispose(); context.diff?.dispose();
  }
  clearDiff() {
    this.context.diff?.dispose(); this.context.diff = null; this.open = null;
  }
  startContext(space, key, drawing = false) {
    this.save(); this.retire(this.context);
    const context = this.context = { key, space, on: space?.machine ?? null, cycle: new RefreshLane(key),
      snapshot: new RefreshLane(key), diff: null, force: true, scanned: 0 };
    this.repos = []; this.roots = []; this.open = null;
    this.note = null; this.picker = false; this.manualShown = false;
    this.restore(key, drawing); this.prepareList();
    context.refreshClick = (_e, cx) => { cx.stop_propagation(); if (this.valid(context)) this.refresh(cx, true); };
    context.refreshKey = (e, cx) => { if (['enter', 'space', ' '].includes(e.key)) context.refreshClick(e, cx); };
    return context;
  }
  refresh(cx, force = false, drawing = false) {
    if (this.closed) return;
    const { space, key } = current(), changed = this.context?.key !== key, old = this.context;
    const context = changed ? this.startContext(space, key, drawing) : old;
    if (changed && old && !drawing) cx.notify();
    context.force ||= force;
    // No read may race an already dispatched commit in the same pane. The
    // commit completion always forces discovery and satisfies queued intent.
    if (this.busy) return;
    cx.spawn(async cx => {
      if (!this.valid(context)) return;
      if (!this.input) this.restoreInput();
      return context.cycle.request(() => this.scan(context, cx), () => {
        if (this.valid(context) && this.manualShown !== context.cycle.manual) {
          this.manualShown = context.cycle.manual; cx.notify();
        }
      }, { manual: force });
    });
  }
  bindSource(context, ticket, link, folderIdentity, cx) {
    const lane = context.snapshot;
    const replaced = (context.link !== undefined && !same(link, context.link)) ||
      (context.folderIdentity && folderIdentity && !same(folderIdentity, context.folderIdentity));
    context.link = link;
    if (folderIdentity) context.folderIdentity = folderIdentity;
    else if (replaced) context.folderIdentity = null;
    if (replaced) {
      this.clearDiff(); this.filter = ''; this.restoreInput(); this.save();
      context.scanned = 0; context.force = true;
      this.note = null; this.picker = false;
    }
    lane.rebase(ticket, JSON.stringify([context.key, context.link, context.folderIdentity ?? null]), delta => this.snapshotChanged(context, delta, cx));
  }
  snapshotChanged(context, delta, cx) {
    if (!this.valid(context)) return;
    const lane = context.snapshot, data = lane.good?.data;
    if (delta.content || delta.authority) {
      const previousRepo = this.open && this.repos.find(r => r.root === this.open.root);
      const previous = previousRepo?.files.find(f => f.path === this.open.path);
      this.repos = data?.repos ?? []; this.roots = data?.roots ?? [];
      if (data) {
        if (this.filter && !this.repos.some(r => r.root === this.filter)) { this.filter = ''; this.restoreInput(); this.save(); }
        if (this.open) {
          const repo = this.repos.find(r => r.root === this.open.root);
          if (!repo?.files.some(f => f.path === this.open.path)) this.clearDiff();
          else if (this.context.diff.scope !== this.diffScope(context, repo, this.open.path)) {
            // Same path in a replaced repository/baseline is not the old diff.
            this.resetDiff(context, repo, this.open.path);
          } else if (!same(previous, repo.files.find(f => f.path === this.open.path))) {
            context.diff.unavailable('Selected file status changed; checking diff', () => {});
          } else if (context.diff.flight && previousRepo?.receipt !== repo.receipt) {
            context.diff.unavailable('Repository status changed; checking diff', () => {});
          }
        }
      }
      if (delta.content) this.prepareList();
    }
    if (lane.error && context.diff) context.diff.unavailable('Repository status could not be verified', () => {});
    if (delta.content || delta.status || (delta.authority && data)) cx.notify();
  }
  async scan(context, cx) {
    const lane = context.snapshot, forced = context.force;
    context.force = false;
    await lane.request(async ticket => {
      const active = () => this.valid(context) && lane.current(ticket);
      if (!context.space) return failure('No space folder');
      const folder = await projectFolder(context.space);
      if (!active()) {
        // The persisted root may have been published by projectFolder.
        if (this.context === context && !this.closed) this.refresh(cx, true);
        return failure('Space folder changed');
      }
      if (!folder) return failure('No space folder');
      if (context.folder && context.folder !== folder) return failure('Space folder changed');
      context.folder = folder;
      const link = await this.readLink(context);
      if (!active()) return failure('Space changed');
      this.bindSource(context, ticket, link, null, cx);
      const scan = forced || !context.scanned || Date.now() - context.scanned > 60000;
      let raw;
      try { raw = await this.backend(context, 'snapshot', scan ? {} : { known: this.roots }); }
      catch (e) { context.force ||= scan; throw e; }
      if (!active()) return failure('Space changed');
      const after = await this.readLink(context);
      if (!active()) return failure('Space changed');
      if (!same(link, after)) {
        this.bindSource(context, ticket, after, null, cx);
        return failure('Machine connection changed during refresh');
      }
      const { data, error } = snapshotData(raw);
      this.bindSource(context, ticket, link, data.folderIdentity, cx);
      if (error) {
        // A *validated* partial envelope can reveal a replaced repo, but it
        // cannot certify any rows. Retire a different identity's diff.
        if (this.open) {
          const repo = data.repos.find(r => r.root === this.open.root);
          if (repo?.identity && this.context.diff.scope !== this.diffScope(context, repo, this.open.path)) {
            this.clearDiff(); cx.notify();
          }
        }
        return failure(error);
      }
      if (scan) context.scanned = Date.now();
      else data.discoveryWarnings = lane.good?.data.discoveryWarnings ?? [];
      const contentKey = JSON.stringify(data.repos.map(presentation));
      return verified(data, contentKey, JSON.stringify(data));
    }, delta => this.snapshotChanged(context, delta, cx));
    if (!this.valid(context)) return failure('Space changed');
    if (lane.error) { context.force = true; return failure(lane.error); }
    if (this.open) await this.load(context, cx);
    return verified(null);
  }
  select(root, cx) {
    if (this.busy || !this.valid(this.context) || (root && !this.repos.some(r => r.root === root))) return;
    if (this.filter !== root) { this.filter = root; this.restoreInput(); this.prepareList(); }
    this.picker = false; this.note = null;
    if (this.open && root && this.open.root !== root) this.clearDiff();
    this.save(); cx.notify();
  }
  // The lane's single immutable good value owns both rows and width, so
  // a render or retained handler can never observe half a prepared diff.
  get diffPresentation() { return this.context?.diff?.good?.data.prepared ?? EMPTY_DIFF; }
  get rows() { return this.diffPresentation.rows; }
  get diffWidth() { return this.diffPresentation.width; }
  diffScope(context, repo, path) {
    return JSON.stringify([context.key, context.link, context.folderIdentity, repo.identity, repo.head, path]);
  }
  resetDiff(context, repo, path) {
    this.clearDiff();
    this.open = { root: repo.root, path };
    context.diff = new DiffLane(this.diffScope(context, repo, path));
  }
  async load(context, cx) {
    const lane = context.diff;
    if (!lane || !this.valid(context) || context.snapshot.error) return;
    const changed = delta => {
      if (!this.valid(context) || context.diff !== lane) return;
      if (delta.content || delta.status || delta.authority) cx.notify();
    };
    await lane.request(async ticket => {
      // Capture at each attempt, including the one trailing read. The ticket
      // predicate also runs synchronously inside RefreshLane's publication,
      // after the last await and before it installs good data/authority.
      const file = this.open, repo = this.repos.find(r => r.root === file?.root);
      if (!repo || !file) return failure('Selection changed');
      const scope = lane.scope, epoch = lane.epoch, revision = lane.contentRevision, authority = lane.authorityRevision;
      ticket.matches = () => {
        if (!this.valid(context) || context.diff !== lane || this.open !== file || context.snapshot.error ||
            lane.epoch !== epoch || lane.contentRevision !== revision || lane.authorityRevision !== authority) return false;
        const selected = this.repos.find(r => r.root === file.root);
        return !!selected && selected.receipt === repo.receipt && lane.scope === scope &&
          this.diffScope(context, selected, file.path) === scope;
      };
      const active = () => lane.current(ticket);
      const link = await this.readLink(context);
      if (!active()) return failure('Selection changed');
      if (!same(link, context.link)) { this.sourceChanged(context, cx); return failure('Machine connection changed'); }
      const data = await this.backend(context, 'diff', file);
      if (!active()) return failure('Selection changed');
      const after = await this.readLink(context);
      if (!active()) return failure('Selection changed');
      if (!same(link, after)) { this.sourceChanged(context, cx); return failure('Machine connection changed'); }
      if (data?.root !== file.root || data?.path !== file.path || !stamp(data.folderIdentity) || !repoStamp(data.identity, file.root) || !head(data.head) ||
          typeof data.partial !== 'boolean' || !receipt(data.receipt) || !Array.isArray(data.lines)) return failure('Malformed diff');
      // Reject malformed envelopes before trusting their claimed identity.
      const previous = lane.good, preparation = new DiffPreparation(data.lines, previous?.data.prepared);
      if (!strings(data.lines)) return failure('Malformed diff');
      if (!same(data.folderIdentity, context.folderIdentity)) {
        this.sourceChanged(context, cx); return failure('Diff source changed');
      }
      if (lane.scope !== this.diffScope(context, data, file.path)) {
        // A different worktree/HEAD has been observed. Keep the old list
        // explicitly stale, but never show the other source's diff.
        this.resetDiff(context, repo, file.path);
        context.snapshot.unavailable('Repository changed; refresh before viewing changes', delta => this.snapshotChanged(context, delta, cx));
        return failure('Repository changed');
      }
      if (data.partial) return failure('Incomplete diff · preview limit reached');
      let yielded = false;
      while (!preparation.step()) {
        // For actual changed content keep old rows visible with quiet progress.
        // Equal automatic reads remain quiet and never rebuild their rows.
        if (preparation.changed && previous && !lane.manual) lane.change(changed, () => { lane.manual = true; });
        yielded = true;
        await cx.sleep(0);
        if (!active()) return failure('Selection changed');
      }
      // A linked connection may have changed during cooperative preparation.
      if (yielded && context.on) {
        const latest = await this.readLink(context);
        if (!active()) return failure('Selection changed');
        if (!same(link, latest)) { this.sourceChanged(context, cx); return failure('Machine connection changed'); }
      }
      if (!active()) return failure('Selection changed');
      const prepared = preparation.result;
      // Exact full line equality was checked in bounded steps, not inferred
      // from a digest. The presentation reference is its lane-local key;
      // receipt equality remains independent of presentation equality.
      const authorityKey = previous?.contentKey === prepared && previous.data.receipt === data.receipt
        ? previous.authorityKey : Object.freeze({ prepared, receipt: data.receipt });
      return verified(Object.freeze({ prepared, receipt: data.receipt }), prepared, authorityKey);
    }, changed);
  }
  sourceChanged(context, cx) {
    if (!this.valid(context)) return;
    const { space, key } = current();
    const next = this.startContext(space, key);
    next.snapshot.unavailable('Changes source changed; refresh to verify it', () => cx.notify());
  }
  pick(root, path, cx) {
    const context = this.context, repo = this.repos.find(r => r.root === root && r.files.some(f => f.path === path));
    if (!this.valid(context) || !repo) return;
    if (context.diff?.scope !== this.diffScope(context, repo, path)) {
      this.resetDiff(context, repo, path);
      if (context.snapshot.error) context.diff.unavailable('Repository status could not be verified', () => {});
      cx.notify();
    }
    const lane = context.diff;
    cx.spawn(cx => { if (context.diff === lane) return this.load(context, cx); });
  }
  commitGuard() {
    const context = this.context, root = this.filter, message = this.input?.value().trim();
    const repo = this.repos.find(r => r.root === root);
    const token = context?.snapshot.authority();
    const diff = this.open?.root === root ? context?.diff : null;
    return { context, root, repo, message, token, input: this.input, diff, diffToken: diff?.authority(), file: this.open };
  }
  permitsCommit(guard) {
    const { context, root, repo, message, token, input, diff, diffToken, file } = guard;
    const selectedDiff = this.open?.root === root ? context?.diff : null;
    return this.valid(context) && context.snapshot.permits(token) && !context.cycle.flight && !context.snapshot.good?.data.discoveryWarnings.length &&
      !!root && !!message && !!repo?.count && this.filter === root && this.input === input &&
      selectedDiff === diff && (!diff || (diff.permits(diffToken) && same(file, this.open))) &&
      this.input.value().trim() === message && same(repo, this.repos.find(r => r.root === root));
  }
  commit(cx, guard = this.commitGuard()) {
    if (this.busy) return;
    if (!this.permitsCommit(guard)) {
      if (this.valid(guard.context) && guard.context.snapshot.permits(guard.token) &&
          guard.context.cycle.flight && guard.input === this.input && guard.message === this.input.value().trim()) {
        this.note = 'Repository refresh in progress; try Commit again after it finishes'; cx.notify();
      }
      return;
    }
    const { context, root, repo, message } = guard;
    this.busy = true; this.note = null;
    cx.spawn(async cx => {
      try {
        const folder = await projectFolder(context.space);
        if (folder !== context.folder || !this.permitsCommit(guard)) throw Error('Space or repository changed; refresh before committing');
        const link = await this.readLink(context);
        if (!same(link, context.link) || !this.permitsCommit(guard)) throw Error('Machine or repository changed; refresh before committing');
        const receipt = await this.backend(context, 'commit', { root, message, known: this.roots,
          expected: { folderIdentity: context.folderIdentity, repoReceipt: repo.receipt,
            ...(guard.diff ? { diff: { path: guard.file.path, receipt: guard.diff.good.data.receipt } } : {}) } });
        if (receipt.committed !== root) throw Error('Commit result could not be verified; draft retained');
        if (this.valid(context)) {
          // A newer draft typed while a commit runs must survive completion.
          if ((this.drafts[root] || '').trim() === message) { delete this.drafts[root]; if (this.filter === root) this.input.set_value(''); }
          this.note = 'Committed ' + root; this.save();
        }
      } catch (e) { if (this.valid(context)) this.note = 'Commit failed: ' + e; }
      finally { this.busy = false; if (!this.closed) { this.refresh(cx, true); cx.notify(); } }
    });
    cx.notify();
  }
  close() {
    this.save(); this.closed = true; this.retire(this.context);
    this.featurePanel?.reset();
    this.input?.release(); this.retiredInput?.release();
  }
  button(id, text, click, t, enabled = true) {
    return div().id(id).px(8).py(5).rounded(6).flex_none().bg(t.raised).text_color(enabled ? t.foreground : t.dim)
      .when(enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click(click)).child(text);
  }
  prepareList() {
    const rows = [], visible = this.repos.filter(r => !this.filter || r.root === this.filter);
    let add = 0, del = 0, files = 0;
    for (const repo of visible) {
      const added = repo.files.reduce((n, f) => n + f.add, 0), deleted = repo.files.reduce((n, f) => n + f.del, 0);
      add += added; del += deleted; files += repo.count;
      rows.push({ repo, added, deleted });
      if (!this.collapsed.has(repo.root)) {
        if (!repo.count) rows.push({ repo, note: 'No uncommitted changes' });
        for (const file of repo.files) rows.push({ repo, file });
      }
    }
    this.list = rows; this.listIndex = new Map(rows.map(row => [this.rowKey(row), row]));
    this.summary = { add, del, files };
  }
  listRows() { return this.list; }
  rowKey(row) { return JSON.stringify([row.repo.root, row.file ? 'file' : row.note ? 'note' : 'repo', row.file?.path || '']); }
  activate(key, cx, context = this.context, rows = this.list) {
    if (!this.valid(context) || rows !== this.list) return;
    const row = this.listIndex.get(key);
    if (!row || row.note) return;
    if (row.file) { this.pick(row.repo.root, row.file.path, cx); return; }
    if (this.collapsed.has(row.repo.root)) this.collapsed.delete(row.repo.root); else this.collapsed.add(row.repo.root);
    this.prepareList(); this.save(); cx.notify();
  }
  listRow(row, t, cx) {
    const { repo, file, note, added = 0, deleted = 0 } = row;
    if (note) return div().h(28).px(14).text_size(11).text_color(t.dim).truncate().child(note);
    if (!file) return h_flex().h(28).gap(6).items_center().px(8).bg(t.raised)
      .child(div().flex_1().min_w(0).truncate().cursor_pointer()
        .child(`${this.collapsed.has(repo.root) ? '▸' : '▾'} ${repo.name === '.' ? repo.root.split(/[\\/]/).pop() : repo.name} · ${repo.branch} · ${repo.count} files`))
      .child(div().text_size(11).text_color(t.ansi2).child(`+${added}`))
      .child(div().text_size(11).text_color(t.ansi1).child(`−${deleted}`));
    return h_flex().id(fileKey(repo.root, file.path)).h(28).px(12).gap(8).items_center().cursor_pointer()
      .when(this.open?.root === repo.root && this.open?.path === file.path, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
      .child(div().w(14).flex_none().text_color(file.status === 'A' ? t.ansi2 : file.status === 'D' || file.status === 'U' ? t.ansi1 : t.blocked).child(file.status))
      .child(div().flex_1().min_w(0).truncate().child(file.path))
      .when(file.add > 0, e => e.child(div().text_size(11).text_color(t.ansi2).child(`+${file.add}`)))
      .when(file.del > 0, e => e.child(div().text_size(11).text_color(t.ansi1).child(`−${file.del}`)));
  }
  diffRow({ kind, number, text }, t) {
    if (kind === '@') return div().w_full().h(20).px(12).truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(20).gap(10).when(kind === '+', e => e.bg(t.ansi2 + '18')).when(kind === '-', e => e.bg(t.ansi1 + '18'))
      .child(div().w(30).flex_none().text_right().text_color(t.dim).child(number === undefined ? '' : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }
  render(cx) {
    if (this.showingFeatures()) return this.featurePanel.render(cx, cx => this.openCheckout(cx), row => this.diffRow(row, theme()));
    if (current().key !== this.context?.key) this.refresh(cx, false, true);
    return this.view(cx);
  }
  view(cx) {
    const context = this.context, t = theme(), rows = this.listRows(), repo = this.repos.find(r => r.root === this.filter);
    const guard = this.commitGuard(), discoveryWarnings = context.snapshot.good?.data.discoveryWarnings ?? [];
    const enabled = !this.busy && !this.manualShown && !discoveryWarnings.length && context.snapshot.permits(guard.token) && (!guard.diff || guard.diff.permits(guard.diffToken)) && !!repo?.count && !!guard.message;
    const { add, del, files } = this.summary;
    const statuses = [{ key: 'repositories', label: 'Repositories', ...context.snapshot.status, manual: this.manualShown }];
    if (context.diff) statuses.push({ key: 'diff', label: 'Diff', ...context.diff.status, manual: this.manualShown || context.diff.manual });
    const detail = refreshDetail('changes-refresh-status', statuses, t);
    const revision = context.snapshot.authorityRevision;
    const scoped = fn => (_e, cx) => { if (this.valid(context) && rows === this.list && revision === context.snapshot.authorityRevision) fn(cx); };
    const diffRows = this.rows;
    return v_flex().id('workspace-changes').size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(12).track_focus(this.handle)
      .child(h_flex().h(40).px(10).gap(8).items_center().flex_none()
        .child(div().font_semibold().child('Changes')).child(div().text_color(t.dim).child(context.snapshot.good ? `${files} files` : 'Files not read'))
        .when(Boolean(this.featurePanel && !context.on), e => e.child(this.button('changes-open-features', 'Features', (_e, cx) => this.openFeatures(cx), t, !this.busy)))
        .child(div().flex_1()).child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))
        .child(refreshButton('changes-refresh', 'Refresh changes', t, context.refreshClick, context.refreshKey)))
      .child(h_flex().px(10).pb(6).gap(6).items_center().flex_none()
        .child(div().flex_1().min_w(0).truncate().cursor_pointer().on_click(scoped(cx => { this.picker = !this.picker; cx.notify(); }))
          .child(`${repo?.name || 'All repositories'} ▾`)).child(div().text_color(t.dim).child(context.snapshot.good ? `${this.repos.length} repositories` : 'Repositories not read')))
      .when(this.picker, e => e.child(v_flex().id('changes-repositories').max_h(160).overflow_y_scroll().px(10).pb(6)
        .child(this.button('changes-all', 'All repositories', scoped(cx => this.select('', cx)), t, !this.busy))
        .children(this.repos.map(r => this.button(`repository-${r.root}`, `${r.name} · ${r.branch}`, scoped(cx => this.select(r.root, cx)), t, !this.busy)))))
      .when(!!detail, e => e.child(detail))
      .when(Boolean(discoveryWarnings.length), e => e.child(div().id('changes-discovery-note').px(10).pb(6)
        .text_size(11).text_color(t.muted).child(discoveryWarnings.join(' · '))))
      .child(div().flex_1().min_h(54).max_h(Math.max(54, Math.min(300, rows.length * 28))).relative().border_b(1).border_color(t.border)
        .child(div().absolute().inset_0().child(v_virtual_list('changes-repo-files', rows.length, 28, i => this.rowKey(rows[i]),
          range => rows.slice(range.start, range.end).map(r => this.listRow(r, t, cx)))
          .on_item_click((key, cx) => revision === context.snapshot.authorityRevision && this.activate(key, cx, context, rows)).size_full()))
        .child(Scrollbar.vertical('changes-repo-files').viewport_from_layout().absolute().inset_0())
        .when(!rows.length, e => e.child(div().p(10).text_color(t.dim).child(!context.snapshot.good ? (context.snapshot.error ? 'Unable to load repositories' : 'Discovering repositories…') : 'No repositories found in the space folder'))))
      .when(Boolean(this.open), e => e.child(div().px(10).py(4).text_size(11).text_color(t.dim).truncate().child(`${this.open.root} / ${this.open.path}`)))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? 'JetBrains Mono').text_size(11)
        .child(div().id('changes-repo-diff-x').size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(this.diffWidth).h_full().child(v_virtual_list('changes-repo-diff', diffRows.length, 20, i => String(i),
            range => diffRows.slice(range.start, range.end).map(r => this.diffRow(r, t))).size_full())))
        .child(Scrollbar.vertical('changes-repo-diff').viewport_from_layout().absolute().inset_0())
        .when(!this.open, e => e.child(div().absolute().top(6).left(0).px(12).py(8).text_color(t.dim).child('Select a file to view its changes'))))
      .when(Boolean(this.note), e => e.child(div().px(10).py(4).text_size(11).child(this.note)))
      .when(Boolean(repo), e => e.child(div().px(10).py(4).text_size(11).text_color(t.dim).truncate().child('Commit all changes in: ' + repo.root)))
      .child(h_flex().p(10).gap(8).flex_none().border_t(1).border_color(t.border)
        .when(Boolean(repo && this.input), e => e.child(div().id('changes-commit-input').flex_1().min_w(0).h(32).px(8).flex().items_center().border_1().border_color(t.border).rounded(6)
          .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => { if (e.key === 'enter') { cx.stop_propagation(); this.commit(cx, guard); } })
          .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
          .child(this.button('changes-commit', this.busy ? 'Committing…' : 'Commit', (_e, cx) => this.commit(cx, guard), t, enabled)))
        .when(!repo, e => e.child(div().text_color(t.dim).child('Select a repository to commit'))));
  }
}
