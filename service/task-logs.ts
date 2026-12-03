// The artifact ids a task's chat logs say were published (SHEP-60): fallback
// for older artifacts that name no task. Keep the existing model-driven
// reads; a failed/partial read does not replace the verified ids.
import { open, stat } from "node:fs/promises";
import { publishedIds } from "../core/task-artifacts.js";
import { RefreshLane } from "../core/pane-refresh.js";

const CHUNK = 1 << 20;
const OVERLAP = 200;
type Good = { size:number; modified:number; ids:string[] };

export class TaskLogs {
  private lanes = new Map<string, any>();
  onChange: (() => void) | null = null;

  ids(path: string | null | undefined): string[] {
    if (!path) return [];
    let lane = this.lanes.get(path);
    if (!lane) { lane = new RefreshLane(path); this.lanes.set(path,lane); }
    // Model builds are the existing read trigger. Concurrent builds latch
    // one trailing observation, not another open/read.
    const changed = (delta: {content:boolean;status:boolean}) => { if (delta.content || delta.status) this.onChange?.(); };
    void lane.request(async (ticket:any) => {
      const before = await stat(path);
      if (!before.isFile()) return {ok:false,error:"Artifact log is unavailable."};
      const identity = JSON.stringify([path,before.dev,before.ino]);
      lane.rebase(ticket,identity,changed);
      const was = lane.good?.data as Good | undefined;
      if (was && was.size===before.size && was.modified===before.mtimeMs) return {ok:true,data:was,contentKey:JSON.stringify(was.ids),authorityKey:JSON.stringify([was.size,was.modified])};
      const append = was && before.size > was.size;
      const from = append ? Math.max(0,was.size-OVERLAP) : 0;
      const ids = new Set(append ? was.ids : []);
      const f = await open(path,"r");
      try {
        const start = await f.stat();
        if (start.dev!==before.dev || start.ino!==before.ino || start.size!==before.size || start.mtimeMs!==before.mtimeMs) return {ok:false,error:"Artifact log changed during the read."};
        const buf = Buffer.alloc(CHUNK+OVERLAP);
        for (let at=from; at<before.size; at+=CHUNK) {
          const expected = Math.min(buf.length,before.size-at);
          const {bytesRead} = await f.read(buf,0,expected,at);
          if (bytesRead!==expected) return {ok:false,error:"Artifact log read is incomplete."};
          for (const id of publishedIds(buf.toString("utf8",0,bytesRead))) ids.add(id);
        }
        const after = await stat(path);
        if (after.dev!==before.dev || after.ino!==before.ino || after.size!==before.size || after.mtimeMs!==before.mtimeMs) return {ok:false,error:"Artifact log changed during the read."};
      } finally { await f.close(); }
      const data:Good={size:before.size,modified:before.mtimeMs,ids:[...ids]};
      return {ok:true,data,contentKey:JSON.stringify(data.ids),authorityKey:JSON.stringify([data.size,data.modified])};
    },changed).catch(()=>{});
    return lane.good?.data.ids ?? [];
  }

  error(path:string) {
    const lane = this.lanes.get(path);
    return lane?.error ? "An artifact log could not be verified." : !lane?.good ? "Reading artifact logs…" : undefined;
  }
}
