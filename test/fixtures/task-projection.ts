// Inert transport wire for native layout/refresh tests. The real owner-side
// parser and byte budgets are exercised in native/task-open-limit.test.ts.

export function taskProjection(lists: any[], mode: string, arg: string, query: any) {
  const picked = lists.filter(l => l && (mode === "task-folder" ? l.folder === arg : l.slug === arg));
  const files = picked.map(l => [l.slug + ".json", { ...l, tasks:
    mode === "task-prefix" ? [] : l.tasks.filter((t: any) => t.id === (mode === "task-folder" ? query : query.id)) }]);
  const error = mode !== "task-folder" && query.folder && picked.some(l => l.folder !== query.folder)
    ? "The task list no longer matches the requested folder." : null;
  return { version: 1, store: ["/fixture/tasks", "1", "2"], folder: null, complete: !error, files: error ? null : files, error };
}
