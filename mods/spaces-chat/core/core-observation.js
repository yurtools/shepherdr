// One bounded retry for an explicitly unavailable core metadata observation.
// Callers still validate the returned record and guard publication/actions. No
// mutation, not-found result, malformed response or lost command receipt retries.
export async function observeCore(hc, args, current) {
  const query=[...args];
  const get=query.length===3&&query[0]==='get'&&typeof query[1]==='string'&&query[1]&&!query[1].startsWith('-')&&query[2]==='--json';
  const machines=query.length===3&&query[0]==='machine'&&query[1]==='ls'&&query[2]==='--json';
  const terminals=query.length===4&&query[0]==='ls'&&query[1]==='--label'&&typeof query[2]==='string'&&query[3]==='--json';
  if(!(get||machines||terminals)||typeof current!=='function')throw Error('Core observation requires a guarded metadata query.');
  const result=await hc(query);
  if(result?.code!==5)return result;
  let kind;
  try{kind=JSON.parse(result.stderr)?.error?.kind;}catch{}
  if(kind!=='unavailable'||!current())return result;
  return hc(query);
}
