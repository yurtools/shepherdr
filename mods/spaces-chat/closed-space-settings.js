import { randomUUID } from 'crypto';
import { readTextFile, setShared, writeTextFile } from 'herdr';
import { dirsReady } from './dirs.js';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function settings(raw) {
  const cfg = JSON.parse(raw ?? '{}');
  if (!record(cfg) || [cfg.spaces, cfg.hiddenClosedSpaces].some(value => value != null && !record(value)))
    throw Error('Shepherdr settings could not be read.');
  return cfg;
}

export async function checkClosedSpaceSettings(id) {
  const { settings: path } = await dirsReady();
  if (Object.hasOwn(settings(await readTextFile(path)).hiddenClosedSpaces ?? {}, id))
    throw Error('This closed space was already removed or reopened.');
}

export function changeClosedSpace(cfg, id, opened = null, usedBackup = null) {
  const rows = cfg.spaces ?? {};
  const source = Object.hasOwn(rows, id) ? rows[id] : null;
  const hidden = cfg.hiddenClosedSpaces ?? {};
  if (Object.hasOwn(hidden, id)) throw Error('This closed space was already removed or reopened.');
  if (opened && (opened.id === id || Object.hasOwn(rows, opened.id)))
    throw Error('The reopened space already has settings. Its previous settings are still saved.');
  const spaces = { ...rows };
  delete spaces[id];
  if (opened) {
    const saved = { ...source, name: opened.name, folder: opened.folder };
    if (opened.machine) saved.machine = opened.machine;
    else delete saved.machine;
    const backup = saved.backup ?? cfg.machines?.[opened.machine ?? 'local']?.backup ?? cfg.everywhere?.backup;
    if (usedBackup && backup?.arm === usedBackup) saved.backup = {};
    return { ...cfg, version: cfg.version ?? 1, spaces: { ...spaces, [opened.id]: saved },
      hiddenClosedSpaces: { ...hidden, [id]: true } };
  }
  return { ...cfg, version: cfg.version ?? 1, spaces, hiddenClosedSpaces: { ...hidden, [id]: true } };
}

export async function saveClosedSpace(id, opened, check, usedBackup = null) {
  const { settings: path } = await dirsReady();
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await readTextFile(path);
    const cfg = settings(raw);
    check();
    const next = changeClosedSpace(cfg, id, opened, usedBackup);
    try {
      await writeTextFile(path, JSON.stringify(next, null, 2) + '\n', raw);
    } catch {
      continue;
    }
    setShared('settings.role-profiles.changed', randomUUID());
    return next;
  }
  throw Error('Shepherdr settings could not be saved. Try again.');
}
