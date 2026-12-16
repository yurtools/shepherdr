import { div } from 'gpui-kit';
import { h_flex, v_flex, v_virtual_list } from 'gpui-base';
import { appHome, exec, readTextFile, shared, theme } from 'herdr';
import { SH } from './core/paths.js';
import { RefreshLane } from './core/pane-refresh.js';
import { DiffPreparation } from './core/changes-diff.js';
import { refreshButton, refreshDetail } from './pane-refresh-view.js';

const keyOf = value => JSON.stringify(value);
const taskKey = task => keyOf(task.task);
const changes = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const repoName = root => root.split('/').pop();
const incomplete = task => Boolean(task.error || task.incomplete);
const bindingsOf = features => Object.fromEntries(features.filter(f => f.creation).map(f => [
  f.id, { creation: f.creation, request: f.launch?.request ?? null, session: f.session ?? null },
]));
const countLabel = (paths, roots, partial) => {
  if (partial && !paths) return 'Changes not verified';
  const prefix = partial ? '≥' : '';
  return `${prefix}${changes(paths, 'changed file')} · ${prefix}${changes(roots, 'repo')}`;
};

export function groupChanges(tasks) {
  const features = new Map();
  for (const task of tasks) {
    if (!features.has(task.feature)) features.set(task.feature, { tasks: [], repos: new Map(), paths: new Set(), roots: new Set() });
    const feature = features.get(task.feature);
    feature.tasks.push(task);
    if (!task.files.length && !task.error) continue;
    const key = keyOf([task.root, task.base]);
    if (!feature.repos.has(key)) feature.repos.set(key, { key, root: task.root, base: task.base, files: new Map(), tasks: [] });
    const repo = feature.repos.get(key);
    repo.tasks.push(task);
    if (task.files.length) feature.roots.add(task.root);
    for (const file of task.files) {
      feature.paths.add(keyOf([task.root, file.path]));
      if (!repo.files.has(file.path)) repo.files.set(file.path, []);
      repo.files.get(file.path).push(task);
    }
  }
  return features;
}

function verifiedSnapshot(result, features) {
  if (!Array.isArray(result.tasks) || typeof result.partial !== 'boolean' || result.tasks.length > 120)
    throw Error('Invalid Feature changes snapshot');
  const keys = new Set();
  for (const task of result.tasks) {
    if (!Array.isArray(task?.task) || task.task.length !== 2 || typeof task.task[0] !== 'string' ||
        !Number.isSafeInteger(task.task[1]) || keys.has(taskKey(task)) || !features.includes(task.feature) ||
        !task.root?.startsWith('/') || typeof task.branch !== 'string' || typeof task.base !== 'string' ||
        !Array.isArray(task.files) || task.files.length > 1000 ||
        task.files.some(f => typeof f?.path !== 'string' || typeof f.working !== 'boolean' || typeof f.committed !== 'boolean'))
      throw Error('Invalid task contribution');
    keys.add(taskKey(task));
  }
  return { ...result, queried: features, grouped: groupChanges(result.tasks) };
}

const loaded = data => ({ ok: true, data, contentKey: keyOf(data.raw ?? data) });
const failed = error => ({ ok: false, error: String(error?.message ?? error) });

export class FeatureChanges {
  constructor(current) {
    this.current = current;
    this.reset();
  }

  reset() {
    this.lane?.dispose();
    this.lane = null;
    this.checkedAt = 0;
    this.spaceKey = null;
    this.feature = undefined;
    this.taskFilter = null;
    this.picker = false;
    this.clearFile();
  }

  clearFile() {
    this.fileLane?.dispose();
    this.fileLane = null;
    this.open = null;
    this.history = false;
    this.layer = null;
  }

  catalog(space) {
    const all = (shared('workspace.features') ?? []).filter(f => f.space === space.id && typeof f.id === 'string' && !f.misplaced);
    return [...new Map(all.map(f => [f.id, f])).values(), { id: null, name: 'Space tasks' }];
  }

  async read(command, scope) {
    if (!this.source) {
      const root = `${appHome()}/mods/workspace-changes`;
      const [feature, repositories] = await Promise.all([readTextFile(root + '/feature-changes.py'), readTextFile(root + '/repositories.py')]);
      if (!feature || !repositories) throw Error('Feature changes helper is unavailable');
      this.source = feature + '\n' + repositories;
    }
    const result = await exec('sh', ['-c', SH + 'exec python3 -c "$1" "$2" "$SHEP_TASKS"', 'feature-changes', this.source, keyOf({ command, ...scope })],
      { timeout: 18000 });
    let data;
    try { data = JSON.parse(result.stdout); } catch { throw Error('Could not read Feature changes'); }
    if (result.code !== 0 || data?.error) throw Error(data?.error || 'Could not read Feature changes');
    return data;
  }

  refresh(cx, manual = false) {
    const { space, key } = this.current();
    if (!space || space.machine) return;
    if (key !== this.spaceKey) {
      this.reset();
      this.spaceKey = key;
    }
    const catalog = this.catalog(space);
    const overview = this.feature === undefined;
    const records = overview ? catalog.slice(0, 127) : catalog.filter(f => f.id === this.feature);
    const features = overview ? [null, ...records.filter(f => f.id !== null).map(f => f.id)] : records.map(f => f.id);
    const bindings = bindingsOf(records);
    const readKey = keyOf([key, overview, features, bindings]);
    if (this.lane?.scope !== readKey) {
      this.lane?.dispose();
      this.lane = new RefreshLane(readKey);
      this.checkedAt = 0;
      this.clearFile();
    }
    const now = Date.now();
    if (!manual && now - this.checkedAt < (overview ? 30000 : 10000)) return;
    this.checkedAt = now;
    const lane = this.lane;
    const open = this.open;
    const valid = () => this.lane === lane && this.current().key === key;
    cx.spawn(async cx => {
      if (!valid()) return;
      await lane.request(async () => {
        try {
          const raw = await this.read('feature-summary', { space: space.id, features, bindings });
          return valid() ? loaded({ ...verifiedSnapshot(raw, features), raw }) : failed('Feature scope changed');
        } catch (error) { return failed(error); }
      }, ({ content, status }) => {
        if (!valid()) return;
        if (content) this.updateSelection(cx);
        if (content || status) cx.notify();
      }, { manual });
      if (valid() && open && this.open === open && open.file.working) this.readFile(cx, open);
    });
  }

  selectFeature(id, cx) {
    this.feature = id;
    this.taskFilter = null;
    this.picker = false;
    this.clearFile();
    this.refresh(cx, true);
    cx.notify();
  }

  featureData() { return this.lane?.good?.data.grouped.get(this.feature); }

  updateSelection(cx) {
    if (!this.open) return;
    const { repo, path, task } = this.open;
    const next = this.featureData()?.repos.get(repo)?.files.get(path)?.find(t => taskKey(t) === taskKey(task));
    if (!next) { this.clearFile(); return; }
    if (next.head !== task.head || next.start !== task.start || next.status !== task.status ||
        keyOf(next.files.find(f => f.path === path)) !== keyOf(this.open.file)) this.selectFile(repo, path, next, cx);
  }

  selectFile(repo, path, task, cx) {
    this.clearFile();
    const file = task.files.find(f => f.path === path);
    if (!file) return;
    const open = this.open = { repo, path, task, file };
    this.layer = file.committed ? 'committed' : 'working';
    this.fileLane = new RefreshLane(keyOf([this.spaceKey, this.feature, task.task, task.start, task.head, path]));
    this.readFile(cx, open);
    cx.notify();
  }

  readFile(cx, open) {
    const { space, key } = this.current(), lane = this.fileLane;
    const valid = () => this.open === open && lane === this.fileLane && this.current().key === key;
    const { task, path } = open;
    const bindings = bindingsOf(this.catalog(space).filter(f => f.id === task.feature));
    cx.spawn(async cx => {
      if (!valid()) return;
      await lane.request(async ticket => {
        try {
          const raw = await this.read('feature-file', { space: space.id, features: [task.feature], bindings, task: task.task,
            created: task.created, start: task.start, head: task.head, path });
          if (keyOf(raw.task) !== taskKey(task) || raw.path !== path || !Array.isArray(raw.commits) ||
              raw.commits.length > 40 || raw.commits.some(row => !Array.isArray(row) || row.length !== 2 ||
                typeof row[0] !== 'string' || typeof row[1] !== 'string')) throw Error('Invalid file history');
          const views = {};
          for (const layer of ['committed', 'working']) {
            const work = new DiffPreparation(raw[layer], lane.good?.data[layer]);
            while (!work.step()) {
              await cx.sleep(0);
              if (!valid() || !lane.current(ticket)) return failed('File selection changed');
            }
            views[layer] = work.result;
          }
          return valid() ? loaded({ raw, ...views }) : failed('File selection changed');
        } catch (error) { return failed(error); }
      }, () => { if (valid()) cx.notify(); });
    });
  }

  button(id, label, fn, t) {
    return div().id(id).px(8).py(5).rounded(6).bg(t.raised).text_color(t.foreground)
      .cursor_pointer().tab_stop(true).accessibility_label(label).on_click((_e, cx) => fn(cx))
      .on_key_down((event, cx) => { if (['enter', 'space', ' '].includes(event.key)) { cx.stop_propagation(); fn(cx); } })
      .child(label);
  }

  list(id, rows, render, select) {
    const byKey = new Map(rows.map(row => [row.key, row]));
    return v_virtual_list(id, rows.length, 34, i => rows[i].key,
      range => rows.slice(range.start, range.end).map(render))
      .on_item_click((key, cx) => { if (byKey.has(key)) select(byKey.get(key), cx); }).size_full();
  }

  row(label, detail, t, color = t.dim) {
    return h_flex().h(34).gap(8).px(10).items_center()
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(detail), e => e.child(div().text_size(11).text_color(color).truncate().child(detail)));
  }

  stateColor(state, t) {
    return state === 'Merged' ? t.ansi2 : state === 'Ready' || state === 'Merge pending' ? t.blocked : t.dim;
  }

  overview(catalog, t) {
    const lane = this.lane, data = lane?.good?.data;
    const rows = catalog.filter(f => f.id !== null || data?.grouped.has(null)).map(f => ({ ...f, key: keyOf([f.id]) }));
    return this.list('feature-changes-features', rows, feature => {
      const item = data?.grouped.get(feature.id);
      const partial = !data?.queried.includes(feature.id) || data.partial || item?.tasks.some(incomplete);
      return this.row(feature.name || feature.id, countLabel(item?.paths.size ?? 0, item?.roots.size ?? 0, partial), t);
    }, (f, cx) => { if (this.lane === lane) this.selectFeature(f.id, cx); });
  }

  files(data, t) {
    const lane = this.lane, selected = this.taskFilter;
    const rows = [];
    for (const repo of data?.repos.values() ?? []) {
      const paths = [];
      for (const [path, tasks] of repo.files) {
        const contributions = selected ? tasks.filter(task => taskKey(task) === selected) : tasks;
        if (contributions.length) paths.push({ key: keyOf([repo.key, path]), path, contributions, repo });
      }
      const tasks = selected ? repo.tasks.filter(task => taskKey(task) === selected) : repo.tasks;
      const branches = [...new Set(tasks.map(task => task.branch))];
      if (branches.length) {
        const partial = this.lane?.good?.data.partial || tasks.some(incomplete);
        rows.push({ key: repo.key, repo, count: paths.length, branches, partial }, ...paths);
      }
    }
    if (!rows.length) return div().px(10).py(8).text_color(t.dim).child(lane?.good ? 'No verified task files' : 'Reading task changes…');
    return this.list('feature-changes-files', rows, row => {
      if (!row.path) {
        const count = row.partial && !row.count ? 'Changes not verified' : `${row.partial ? '≥' : ''}${changes(row.count, 'changed file')}`;
        return this.row(`${repoName(row.repo.root)} · ${count}`, `${row.branches.join(', ')} → ${row.repo.base}`, t).bg(t.raised);
      }
      const labels = [...new Set(row.contributions.map(task => task.status))];
      const slash = row.path.lastIndexOf('/');
      const label = v_flex().w_full().min_w(0)
        .child(div().truncate().child(row.path.slice(slash + 1)))
        .when(slash >= 0, e => e.child(div().truncate().text_size(10).text_color(t.dim).child(row.path.slice(0, slash))));
      return this.row(label, labels.join(' · '), t, this.stateColor(labels[0], t)).tooltip(row.path)
        .accessibility_label(`${row.path} · ${labels.join(', ')}`)
        .when(this.open?.repo === row.repo.key && this.open.path === row.path, e => e.bg(t.selected));
    }, (row, cx) => {
      if (this.lane === lane && this.taskFilter === selected && row.path) this.selectFile(row.repo.key, row.path, row.contributions[0], cx);
    });
  }

  detail(data, t, renderDiffRow) {
    const open = this.open, lane = this.fileLane, value = lane?.good?.data;
    const tasks = data?.repos.get(open.repo)?.files.get(open.path) ?? [];
    const diff = value?.[this.layer];
    const status = lane ? refreshDetail('feature-change-file-status', [{ key: 'file', label: 'File', ...lane.status }], t) : null;
    const current = fn => cx => { if (this.open === open) fn(cx); };
    return v_flex().flex_1().min_h(0).border_t(1).border_color(t.border)
      .child(div().px(10).py(5).truncate().tooltip(open.path).child(open.path))
      .child(v_flex().max_h(116).overflow_y_scroll().px(6).gap(2)
        .children(tasks.filter(task => !this.taskFilter || taskKey(task) === this.taskFilter).map(task =>
          this.button(`feature-file-task-${taskKey(task)}`, `${task.ref} · ${task.branch} · ${task.status}`,
            current(cx => this.selectFile(open.repo, open.path, task, cx)), t))))
      .child(h_flex().gap(4).px(6).py(4)
        .when(open.file.committed, e => e.child(this.button('feature-file-committed', value?.raw.basis || 'Committed', current(cx => { this.layer = 'committed'; cx.notify(); }), t)))
        .when(open.file.working, e => e.child(this.button('feature-file-working', 'Worktree edits', current(cx => { this.layer = 'working'; cx.notify(); }), t)))
        .child(this.button('feature-file-history', this.history ? 'History ▾' : 'History ▸', current(cx => { this.history = !this.history; cx.notify(); }), t)))
      .when(Boolean(status), e => e.child(status))
      .when(Boolean(value?.raw.partial), e => e.child(div().px(10).text_color(t.dim).child('Diff preview is truncated')))
      .when(this.history, e => e.child(v_flex().max_h(128).overflow_y_scroll().px(10).pb(4)
        .children((value?.raw.commits ?? []).map(([sha, subject]) => div().truncate().text_color(t.muted).child(`${sha.slice(0, 8)}  ${subject}`)))
        .when(Boolean(value && !value.raw.commits.length), e => e.child(div().text_color(t.dim).child('No commits for this task and file')))
        .when(Boolean(value?.raw.older), e => e.child(div().text_color(t.dim).child('Showing the newest 40 commits')))))
      .child(div().flex_1().min_h(0).overflow_x_scrollbar()
        .when(Boolean(diff?.rows.length), e => e.child(div().min_w(diff?.width ?? 300).size_full()
          .child(v_virtual_list('feature-changes-patch', diff?.rows.length ?? 0, 20, i => String(i),
            range => diff?.rows.slice(range.start, range.end).map(renderDiffRow) ?? []).size_full()))));
  }

  render(cx, openCheckout, renderDiffRow) {
    const { space, key } = this.current(), t = theme();
    if (space && (key !== this.spaceKey || !this.lane)) this.refresh(cx);
    const lane = this.lane, data = this.featureData(), catalog = space ? this.catalog(space) : [];
    const feature = catalog.find(f => f.id === this.feature);
    const statuses = lane ? [{ key: 'features', label: 'Feature changes', ...lane.status }] : [];
    const detail = refreshDetail('feature-changes-status', statuses, t);
    const unavailable = data?.tasks.filter(task => task.error || task.notice) ?? [];
    return v_flex().id('workspace-feature-changes').size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(12)
      .child(h_flex().h(42).px(8).gap(6).items_center().flex_none()
        .when(this.feature !== undefined, e => e.child(this.button('feature-changes-back', 'Features', cx => this.selectFeature(undefined, cx), t)))
        .child(div().flex_1().truncate().font_semibold().child(feature?.name ?? 'Changes'))
        .child(this.button('changes-open-checkout', 'Space checkout', openCheckout, t))
        .child(refreshButton('feature-changes-refresh', 'Refresh Feature changes', t, (_e, cx) => this.refresh(cx, true),
          (event, cx) => { if (['enter', 'space', ' '].includes(event.key)) this.refresh(cx, true); })))
      .when(Boolean(detail), e => e.child(detail))
      .when(Boolean(lane?.good?.data.partial), e => e.child(div().px(10).text_color(t.dim).child(feature ? 'Only part of this Feature’s task changes could be scanned.' : 'Some task changes are outside this scan. Open a Feature to inspect it directly.')))
      .when(Boolean(feature), e => e.child(h_flex().gap(6).px(8).pb(4).items_center()
        .child(this.button('feature-changes-task-picker', data?.tasks.find(t => taskKey(t) === this.taskFilter)?.ref ?? 'All tasks', cx => { this.picker = !this.picker; cx.notify(); }, t))
        .child(div().text_color(t.dim).child(data ? countLabel(data.paths.size, data.roots.size, lane.good.data.partial || data.tasks.some(incomplete)) : ''))))
      .when(Boolean(feature && this.picker), e => e.child(v_flex().max_h(140).overflow_y_scroll().px(8).gap(2)
        .children([null, ...(data?.tasks ?? [])].map(task => this.button(`feature-task-filter-${task ? taskKey(task) : 'all'}`, task ? `${task.ref} · ${task.title}` : 'All tasks',
          cx => { if (lane !== this.lane) return; this.taskFilter = task ? taskKey(task) : null; this.picker = false; this.clearFile(); cx.notify(); }, t)))))
      .when(Boolean(unavailable.length), e => e.child(div().px(10).py(4).truncate().text_color(t.dim)
        .child(unavailable.map(task => `${task.ref} · ${task.error || task.notice}`).slice(0, 3).join(' · '))))
      .child(div().flex_1().min_h(48).when(Boolean(this.open), e => e.max_h(260))
        .child(feature ? this.files(data, t) : this.overview(catalog, t)))
      .when(Boolean(this.open && feature), e => e.child(this.detail(data, t, renderDiffRow)));
  }
}
