"""Deliberate same-conversation successor of a verified stopped target.

Launch uses the existing owner-local hc run adapters, never input into an old
shell, a handoff, fresh Feature intent, or auto-resume. The stop journal is
committed before launch; lost receipts are observation-only. The provider
must prove the saved logical session/account before we publish the successor
into the existing task or Feature record. No old terminal is retired here.
"""
import fcntl
import json
import os
import re
from pathlib import Path

from . import admission as A, base, features as F, feature_launch as L, feature_session as S, feature_tasks as FT, launch as W, reboot as B, revive as R, store
from . import reboot_control as C

MARK = 'herdr.reboot.resume'


def feature_claim(row):
    # A published stopped status is expected; all ownership/receipt fields
    # and the logical session must remain the same.
    value = B.feature_claim(row)
    value['launch'].pop('state',None)
    return value


def worker_claim(task, folder, old):
    return dict(folder=folder, task={k:task.get(k) for k in ('id','space','mode','worktree','feature',FT.BINDING,'approval_mode')},
                agent={k:old.get(k) for k in ('address','at','agent','argv','session','log','parent')})


def old_worker(t, task, folder):
    saved = t['proof']['claim']
    agents = task.get('agents') or []
    old = saved['agent']
    found = [a for a in agents if a.get('address') == old['address'] and a.get('at') == old['at']]
    C.require(len(found) == 1 and worker_claim(task,folder,found[0]) == worker_claim(saved['task'],saved['folder'],old)
              and task.get('state') in ('running','ready'), 'The saved Worker/task claim changed. No fresh task or worktree will be started.')
    return found[0]


def matching_feature(root,t):
    info, proof = t['info'], t['proof']
    row = F.lookup(F.rows(root),info['feature'],info['space'])
    C.require(feature_claim(row) == feature_claim(proof['claim']) and row.get('status') in (None,'active'),
              'The exact saved Feature claim changed. No new Feature was created.')
    if row.get('creation'):
        S.validate_receipt(row,row['launch']['request'])
    return row


def assistant_claim(core, root, t, owner):
    info, proof = t['info'], t['proof']
    docs = B.local_spaces(core,root)
    typ, space = B.owned_space(docs[3],info['space'])
    saved = proof['claim']
    C.require(typ == saved['kind'] and space.get('folder') == saved['space'].get('folder'), 'The saved Assistant space changed.')
    labels = {k:v for k,v in proof['labels'].items() if v is not None}
    # An old terminal-only native view without an exact slot has no safe
    # successor binding in the current core contract. Do not invent a view.
    C.require(typ == 'service' or F.bare(labels.get('herdr.chat.slot')), 'This Assistant needs its saved conversation opened manually; no verified successor slot exists.')
    key = dict(address=info['address'],cwd=proof['record']['cwd'],labels=labels)
    B.verify_assistant(key, owner, info['space'], docs, proof['record'])
    claim = B.verify_space_claim(key,info['space'],docs)
    C.require(claim['slots'] == saved['slots'], 'The exact Assistant slot changed.')


def local_population(core, t, *, successor=None):
    """Check all owner-local live terminal foregrounds, not only managed rows.
    A generic tab may already own this logical provider session. Unreadable
    supported foregrounds fail closed. Detached jobs are outside this claim.
    """
    listed,_ = B.local_rows(core)
    status = core.call('server.status')
    C.require(status['live'] == len(listed), 'Cannot verify the owner population for resume.')
    info = t['info']
    for addr in listed:
        k = B.get(core,addr)
        C.require(B.stable(k) == B.stable(listed[addr]), 'Owner population changed before resume.')
        if addr == successor:
            continue
        role, space, exclusion = B.scope(k)
        labels = B.labels(k)
        C.require(not (not exclusion and role == info['role'] and space == info['space'] and
                       (role == 'assistant' or role == 'feature' and labels.get('herdr.feature') == info.get('feature')
                        or role == 'worker' and labels.get('herdr.task') == info.get('task'))),
                  'A live or retained terminal already claims this managed role. Inspect it; do not start another.')
        if (k.get('foreground') or {}).get('name') in ('codex','claude','claude-code'):
            kind = R.foreground_kind(k)
            C.require(kind, 'Another provider foreground is uncertain.')
            if kind == info['kind']:
                sid, log = R.session_for(k,kind)
                C.require(sid and log and sid != info['session'], 'Cannot rule out another copy of the saved session.')
    after,_ = B.local_rows(core)
    C.require({a:B.stable(k) for a,k in after.items()} == {a:B.stable(k) for a,k in listed.items()},
              'Owner population changed before resume.')


def resume_args(core, owner, root, t):
    info, proof = t['info'], t['proof']
    rec = proof['record']
    argv = R.saved_account(rec)
    C.require(os.path.isdir(rec['cwd']), 'The exact saved work folder is missing.')
    if rec['kind'] == 'claude' and not R.registry_marked(argv):
        argv = ['env','CLAUDE_CONFIG_DIR='+L.default_account('claude',argv),*argv]
    cmd = R.resume_argv(rec['kind'],argv,rec['session'])
    hello = core.call('hello',{'generation':B.GENERATION,'framed':False})
    schema = core.call('rpc.discover')
    C.require(B.capability(hello,schema)['code']!='core-schema-unverified' and
              {'terminal.run','terminal.label'} <= set(hello['methods']) & {m['name'] for m in schema['methods']},
              'The owner has no compatible run/session capture contract.')
    report, _, candidates = C.observe(core,owner,root)
    C.require(report['owner'] and report['complete'], 'Cannot verify the current owner and managed roles for resume.')
    local_population(core,t)
    # Stable role/slot/Feature/task binding only. Never copy an old view ID,
    # a saved process record, or a label supplied in the controller request.
    labels = {key: proof['labels'][key] for key in (*R.OWNER,R.REMOTE,L.START,FT.LABEL,'herdr.approval.mode') if proof['labels'].get(key)}
    labels['herdr.role'] = {'assistant':'coordinator','feature':'feature','worker':'worker'}[info['role']]
    labels.update({'herdr.agent':rec['kind'], MARK:t['identity']})
    parent = parent_proof = None
    if info['role'] == 'assistant':
        assistant_claim(core,root,t,owner)
    elif info['role'] == 'feature':
        matching_feature(root,t)
    else:
        task,folder = B.task_record(info['task'])
        old = old_worker(t,task,folder)
        C.require(task['agents'][-1] == old, 'Another Worker was already recorded for this task.')
        expected = task.get('worktree') if task.get('mode') == 'worktree' else folder
        C.require(expected == rec['cwd'], 'The exact saved Worker folder changed.')
        if task.get('mode') == 'worktree':
            C.require(W.registered_worktree(folder,expected), 'The recorded worktree no longer belongs to its repository.')
        matches = [r for r in report['rows'] if r['state'] == 'managed' and r['space'] == info['space'] and
                   (r['role'] == 'feature' and r.get('feature') == info.get('feature') if info.get('feature') else r['role'] == 'assistant')]
        C.require(len(matches) == 1, 'Resume the exact owning Assistant before its Worker.')
        parent = matches[0]['address']
        parent_proof = next(i for i,v in candidates.items() if v['info']['address']==parent)
        if task.get('feature'):
            row = F.lookup(F.rows(root),task['feature'],info['space'])
            C.require((FT.binding(row,owner) if row.get('creation') else None) == task.get(FT.BINDING), 'The Worker Feature binding changed.')
        labels['herdr.owner'] = parent
    label_args = [a for key,value in sorted(labels.items()) for a in ('--label',key+'='+value)]
    name = proof['name'] or 'managed-agent'
    name = re.sub(r'[^a-z0-9-]','-',name.lower())[:19].strip('-') or 'managed-agent'
    name = base.terminal_name(name + '-r-' + t['identity'][:8])
    if info['role'] == 'worker':
        # Same worker launch wrapper, original options and exact session. No
        # new task, worktree, prompt, changed policy or approval setting.
        args = W.agent_process_command(cmd, rec['cwd'], name, label_args, ['--parent',parent,'--outlive-parent'],
                                       info['task'], scratch=W.task_scratch.existing(task))
    else:
        args = ['hc','run','--bg','--json','--keep','--no-parent','--cwd',rec['cwd'],'--name',name,*label_args,'--',*W.clean_env(cmd)]
    C.require(C.check_owner(core,report['owner']), 'The owner core changed before resume.')
    return args, labels, report['owner'], parent, parent_proof


def before_resume(core,owner,root,t):
    intent,info = t['resume'],t['info']
    R.saved_account(t['proof']['record'])
    C.require(os.path.isdir(t['proof']['record']['cwd']), 'The saved work folder changed.')
    if info['role']=='assistant':
        assistant_claim(core,root,t,owner)
    elif info['role']=='feature':
        matching_feature(root,t)
    else:
        task,folder = B.task_record(info['task'])
        C.require(task['agents'][-1] == old_worker(t,task,folder),'The exact Worker claim changed.')
        if task.get('mode')=='worktree':
            C.require(W.registered_worktree(folder,task['worktree']), 'The saved worktree is no longer registered.')
    report,_,targets = C.observe(core,owner,root)
    C.require(report['complete'] and report['owner']==intent['owner'] and
              (not intent['parent'] or intent['parentProof'] in targets), 'Owner or Worker parent changed before resume.')
    local_population(core,t)
    C.require(C.check_owner(core,intent['owner']), 'The owner changed before resume dispatch.')


def successor(core,owner,root,t):
    """Read-only proof of the exact one-shot launch intent. No lookup by name,
    no adoption of an unrelated history record and no replay on a lost reply.
    """
    intent = t['resume']
    C.require(C.check_owner(core,intent['owner']), 'The resume core generation changed.')
    listed,_ = B.local_rows(core,all=True,filters={MARK:t['identity']})
    C.require(len(listed) == 1, 'The exact resume launch is missing or ambiguous.')
    addr = next(iter(listed))
    C.require(intent.get('address') in (None,addr), 'The launch receipt identifies another terminal.')
    k = B.get(core,addr)
    C.require(k['state'] == 'live' and B.stable(k) == B.stable(listed[addr]) and
              all(B.labels(k).get(key) == value for key,value in intent['labels'].items()) and
              (k.get('parent') or None) == intent['parent'] and (not intent['parent'] or k.get('die_with_parent') is False),
              'The resume terminal does not match the durable owner claim.')
    inst = B.instance(k)
    rec = B.capture(k,owner)
    saved = t['proof']['record']
    C.require(rec['session'] == saved['session'] and rec['kind'] == saved['kind'] and rec['cwd'] == saved['cwd'] and
              (R.account_identity(rec['argv'],rec.get('log'))==R.account_identity(saved['argv'],saved.get('log'))
               if R.registry_marked(rec['argv']) or R.registry_marked(saved['argv'])
               else os.path.realpath(B.account(rec)) == os.path.realpath(B.account(saved))), 'The resumed provider session/account did not match.')
    local_population(core,t,successor=addr)
    if intent['parent']:
        report,_,targets = C.observe(core,owner,root)
        C.require(report['owner']==intent['owner'] and intent['parentProof'] in targets, 'The owning Assistant changed during Worker resume.')
    C.require(B.detail_stamp(B.get(core,addr)) == B.detail_stamp(k) and B.instance(k) == inst and
              R.session_for(k,rec['kind']) == (rec['session'],rec['log']) and
              C.check_owner(core,intent['owner']), 'The resumed provider changed during verification.')
    return k,rec,inst


def update_feature(root,owner,p,t,k,rec):
    info = t['info']
    with F.writer(root,owner) as records:
        row = F.lookup(records,info['feature'],info['space'])
        identity = L.process_identity(k)
        if row.get('terminal') == k['address'] and row.get('session') == rec['session'] and row.get('log') == rec['log']:
            # A prior process might have saved the exact successor before
            # losing the journal receipt. Never append it twice.
            if row.get('creation'):
                C.require(row.get('sessionOwner') == identity and row.get('rebootSuccessors',[])[-1]['target'] == t['identity'], 'Feature successor claim changed.')
            else:
                C.require(row.get('rebootResume') == t['identity'], 'Feature successor claim changed.')
            return
        C.require(feature_claim(row) == feature_claim(t['proof']['claim']), 'The Feature changed before recording its successor.')
        prior = row.get('sessionOwner')
        if row.get('creation'):
            S.validate_receipt(row,row['launch']['request'])
            C.require(prior and S.same_provider(row,rec,owner,k), 'Cannot verify the original Feature provider.')
            row.setdefault('rebootSuccessors',[]).append(dict(**{'from':prior}, receipt=identity, session=rec['session'],
                                                             plan=p['plan'], target=t['identity'], stopped=t['stopped']))
            row.update(sessionOwner=identity)
            row['launch']['state'] = 'running'
        else:
            row['rebootResume'] = t['identity']
        row.update(terminal=k['address'], session=rec['session'], log=rec['log'], argv=rec['argv'])
        # No new Feature, launch receipt, view mutation, close or initial send.
        F.atomic(root/'data/workspace-features.json',records,durable=True)


def update_worker(owner,root,t,k,rec):
    info = t['info']
    slug,n = info['task'].rsplit('#',1)
    path = Path(store.STORE)/(slug+'.json')
    lock,writable = store.open_lock(str(path.parent/('.'+path.name+'.lock')))
    C.require(lock and writable, 'The canonical task list cannot be locked.')
    with lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        d = json.loads(path.read_text())
        tasks = [task for task in d['tasks'] if str(task.get('id')) == n]
        C.require(store.is_task_list(d) and d.get('slug',slug) == slug and len(tasks) == 1, 'The canonical task list changed.')
        task = tasks[0]
        old = old_worker(t,task,d['folder'])
        found = [a for a in task['agents'] if a.get('address') == k['address'] and a.get('rebootResume') == t['identity']]
        if found:
            C.require(len(found)==1,'More than one saved successor exists.')
            B.verify_worker(k,owner,info['space'],F.rows(root),rec,task,d['folder'])
            return
        C.require(task['agents'][-1] == old and not any(a.get('address') == k['address'] for a in task['agents']), 'Another Worker was recorded. Do not replace its claim.')
        task['agents'].append(dict(address=k['address'],at=base.now(),agent=rec['kind'],argv=rec['argv'],
                                   session=rec['session'],log=rec['log'],parent=k.get('parent'),rebootResume=t['identity']))
        B.verify_worker(k,owner,info['space'],F.rows(root),rec,task,d['folder'])
        F.atomic(path,d,durable=True)


def publish(core,owner,root,p,t):
    k,rec,inst = successor(core,owner,root,t)
    info = t['info']
    if info['role'] == 'assistant':
        assistant_claim(core,root,t,owner)
        B.verify_assistant(k,owner,info['space'],B.local_spaces(core,root),rec)
    C.require(B.detail_stamp(B.get(core,k['address'])) == B.detail_stamp(k), 'The successor changed before recording its session.')
    # Accepted owner-local session capture; do not overwrite a changed
    # provider. The old terminal and its record are never modified.
    C.require(R.write_record(k,rec),'Could not save the exact successor session.')
    current = B.get(core,k['address'])
    C.require(B.instance(current) == inst and R.read_record(current) == rec and C.proof_value({'record':B.capture(current,owner)}) == C.proof_value({'record':rec}),
              'The successor changed before recording its role.')
    if info['role'] == 'feature':
        update_feature(root,owner,p,t,current,rec)
    elif info['role'] == 'worker':
        update_worker(owner,root,t,current,rec)
    report,_,new = C.observe(core,owner,root)
    exact = [v for v in new.values() if v['info']['address'] == k['address'] and v['info']['session'] == info['session'] and v['info']['account'] == info['account']]
    C.require(report['owner'] == t['resume']['owner'] and len(exact) == 1 and exact[0]['info']['observation'] == inst,
              'The successor role was not verified after recording it.')
    return dict(address=k['address'], observation=inst, identity=exact[0]['identity'], at=base.now())


def call(core,owner,root,payload):
    action = payload['op']
    with A.executing():
        with A.transaction(owner) as (directory,d):
            p = C.operation(d,payload)
            t = C.target(p,payload)
            C.require(t['state'] == 'verified-stopped', 'Only a verified stopped agent has an exact resumable observation.')
            if action == 'resume':
                if isinstance(t['resume'],dict):
                    return C.response(p,d)  # observe existing attempt; never replay
                C.require(not d['hold'] and not d['claim'] and d['last'] and d['last']['operation'] == p['operation'],
                          'Release the exact preparation hold and settle its claims before resuming.')
                revision = d['revision']
            else:
                c = d['claim']
                if action == 'resume-reconcile' and isinstance(t['resume'],dict) and t['resume']['state'] == 'verified':
                    return C.response(p,d)
                C.require(isinstance(t['resume'],dict) and c and c['kind']=='reboot-resume' and c['plan']==p['plan'] and c['token']==t['identity'], 'No unresolved exact resume claim.')
                if action == 'resume-abandon':
                    C.require(payload.get('inspected') is True and c['phase']=='uncertain', 'Inspect the exact unresolved resume before releasing its claim.')
                    t['resume']['state'] = 'unknown'
                    A.settle(d,'inspected-unknown')
                    A.write(directory,d)
                    return C.response(p,d)
        if action == 'resume':
            args,labels,core_owner,parent,parent_proof = resume_args(core,owner,root,t)
            with A.transaction(owner) as (directory,d):
                C.require(d['revision']==revision and not d['hold'] and not d['claim'], 'Admission changed before resume. Refresh.')
                p = C.operation(d,payload);t = C.target(p,payload)
                # Dispatch claim and exact successor labels are persisted
                # together before hc run. No prompt, retry or fallback.
                t['resume'] = dict(state='dispatching', owner=core_owner, labels=labels, parent=parent, parentProof=parent_proof, address=None, at=base.now())
                d['claim'] = dict(token=t['identity'],kind='reboot-resume',lane=None,at=base.now(),epoch=d['epoch'],phase='dispatching',plan=p['plan'])
                A.write(directory,d)
            try:
                # Recheck after journal fsync. A known pre-call refusal may
                # be retried; once invoked, only observation is allowed.
                before_resume(core,owner,root,t)
            except C.FAIL:
                with A.transaction(owner) as (directory,d):
                    p = C.operation(d,payload);t = C.target(p,payload)
                    t['resume'] = 'pending'
                    A.settle(d,'not-dispatched');A.write(directory,d)
                raise
            try:
                receipt = core.launch(args)
                address = receipt.get('address')
                C.require(isinstance(address,str) and re.fullmatch(r't[0-9a-z]+',address),'No exact resume receipt.')
                with A.transaction(owner) as (directory,d):
                    p = C.operation(d,payload);t = C.target(p,payload)
                    t['resume']['address'] = address
                    d['claim']['phase'] = 'receipted'
                    A.write(directory,d)
            except C.FAIL:
                # Lost or failed launch response: observe the same intent,
                # not another launch. The controller may reconcile later.
                pass
        try:
            evidence = publish(core,owner,root,p,t)
        except C.FAIL:
            evidence = None
        with A.transaction(owner) as (directory,d):
            p = C.operation(d,payload);t = C.target(p,payload)
            if evidence:
                t['resume'].update(state='verified',receipt=evidence)
                A.settle(d,'verified-resume')
            else:
                t['resume']['state'] = 'unknown'
                d['claim']['phase'] = 'uncertain'
            A.write(directory,d)
            return C.response(p,d)
