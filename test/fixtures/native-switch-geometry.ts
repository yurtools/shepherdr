// Inert host geometry model from the documented 0.1.20 split/remove rules.
// It has no host calls and is shared by the P0 and candidate controller replay.
export type Node = { id: string, type: string, size?: { weight?: number, px?: number } | null, children?: Node[] };
const copy = <T>(x:T):T => structuredClone(x);
export const leaf = (id:string, size:Node['size']=null):Node => ({id,type:'block',size});
export const branch = (id:string,type:string,children:Node[],size:Node['size']=null):Node => ({id,type,size,children});
export const leaves = (n:Node):string[] => n.children ? n.children.flatMap(leaves) : [n.id];
export const parent = (n:Node,id:string):Node|undefined => n.children?.some(c=>c.id===id) ? n : n.children?.map(c=>parent(c,id)).find(Boolean);
const weight = (n:Node) => n.size?.weight ?? 1;
export function split(root:Node, target:string, made:string, direction:string):boolean {
  const p=parent(root,target), at=p?.children?.findIndex(n=>n.id===target)??-1;
  if(!p||!p.children||at<0)return false;
  const old=p.children[at], axis=direction==='down'?'column':'row', next=leaf(made);
  if(p.type===axis){
    const half=weight(old)/2;
    if(old.size?.px==null)old.size={weight:half};
    next.size={weight:half};p.children.splice(at+1,0,next);
  }else{
    const size=old.size;old.size=null;p.children[at]=branch(`wrap-${made}`,axis,[old,next],size);
  }
  return true;
}
export function remove(root:Node,id:string) {
  const p=parent(root,id);if(!p?.children)return;
  const at=p.children.findIndex(n=>n.id===id),[gone]=p.children.splice(at,1),other=p.children[Math.max(0,at-1)];
  if(other&&other.size?.px==null&&gone.size?.px==null)other.size={weight:weight(other)+weight(gone)};
  const collapse=(n:Node)=>{if(n.children){n.children.forEach(collapse);n.children=n.children.map(c=>c.children?.length===1?{...c.children[0],size:c.size}:c);}};
  collapse(root);
}
export function geometry(root:Node, zoomed:string|null=null) {return {root:copy(root),leaves:leaves(root),zoomed};}
// Two tiny legacy fixture controllers only simulate a sole pane plus its
// replacement. Reflect the host's equal half weights in their snapshots.
export function soleGeometry(ids:string[]) {
  return geometry(branch('tab-root','row',ids.map(id=>leaf(id,{weight:1/ids.length}))));
}
