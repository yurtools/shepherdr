"""Flat, owner-local v3 profile projection over the v2 native compatibility store.

A profile is a stable selection ID, not an account or installation separately.
Native launch/recovery keeps its existing exact account+installation binding.
Generic profiles never claim native or ACP capabilities. Legacy terminal
manifests remain untouched; an explicit flat edit/disable/remove overlays them.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import time

from . import agent_registry as R
from . import terminal_agents as T

VERSION = 3
NATIVE = {'codex-native': 'codex', 'claude-native': 'claude'}
ADAPTERS = (*NATIVE, 'acp', 'terminal')
FIELDS = ('id','name','adapter','executable','home','args','enabled','features')


OPTIONAL_FEATURES = ('chat','questions','resume','fork','models')
FEATURES = (*R.CAPABILITIES, *[x for x in OPTIONAL_FEATURES if x not in R.CAPABILITIES])


def feature_flags(value, adapter):
    # Preferences are requests, not protocol evidence. Until consumers
    # implement optional hiding end to end, reject all false overrides.
    if value is None:return None
    if not isinstance(value,dict) or set(value)-set(FEATURES) or any(type(x) is not bool for x in value.values()):
        R.fail('Invalid profile feature preferences.')
    for key,requested in value.items():
        if adapter=='terminal' or not requested or key=='nativeReview' and adapter!='codex-native':
            R.fail('That adapter does not support this feature override.')
    return dict(value)


def advertised_caps(capabilities,adapter):
    out={**R.empty_caps(),**capabilities}
    for key in OPTIONAL_FEATURES:
        if key not in out:out[key]=bool(adapter in NATIVE and out['managed'])
    return out


def literal_executable(value):
    exe = R.text(value, 4096)
    if os.path.isabs(exe):
        return os.path.abspath(exe)
    if not re.fullmatch(r'[A-Za-z0-9_.+-]+', exe) or exe in ('.','..'):
        R.fail('Use an absolute executable or single executable name.')
    return exe


def literal_args(value):
    if not isinstance(value,list) or len(value)>T.MAX_ARGS or any(not isinstance(a,str) or len(a)>4096 or any(ord(c)<32 or ord(c)==127 for c in a) for a in value):
        R.fail('Arguments must be a JSON array of literal strings.')
    if sum(len(a.encode()) for a in value)>16384:
        R.fail('Arguments are too large.')
    return list(value)


def native_args(agent, value):
    """A conservative subset valid for both fresh and resumed CLI launches.

    Positional words, provider configuration and Herdr-managed options are not
    accepted: they could change the account, session or launch policy.
    """
    args = literal_args(value)
    bare = {'codex': {'--no-alt-screen', '--strict-config', '--search'},
            'claude': {'--verbose'}}[agent]
    valued = {'codex': {'--image', '-i'}, 'claude': {'--name'}}[agent]
    conflicts = {'--model', '-m', '--config', '-c', '--profile', '-p', '--sandbox', '-s',
                 '--ask-for-approval', '-a', '--no-daemon', '--full-auto',
                 '--dangerously-bypass-approvals-and-sandbox', '--permission-mode',
                 '--dangerously-skip-permissions', '--settings', '--session-id', '--resume',
                 '--continue', '--fork-session', '--effort', '--cd', '-C', '--add-dir',
                 '--remote', '--remote-auth-token-env', '--cloud', '--env', '--worktree'}
    i = 0
    while i < len(args):
        option = args[i]
        key = option.split('=', 1)[0]
        if key in conflicts:
            R.fail('A profile argument conflicts with a managed launch option: ' + key)
        if option in bare:
            i += 1
            continue
        if option in valued:
            if i + 1 >= len(args) or not args[i+1] or args[i+1].startswith('-'):
                R.fail('A profile argument needs a value: ' + option)
            i += 2
            continue
        R.fail('Unsupported native profile argument at position ' + str(i + 1) + '.')
    return args


def definition(value):
    R.fields(value,FIELDS)
    key = R.ident(value.get('id'))
    adapter = value.get('adapter')
    if adapter not in ADAPTERS:
        R.fail('Choose a supported profile adapter.')
    name = R.text(value.get('name'),80).strip()
    args = literal_args(value.get('args',[]))
    home = value.get('home')
    if adapter in NATIVE:
        exe = R.executable_spec(NATIVE[adapter],value.get('executable'))
        home = R.account_path(home)
        args = native_args(NATIVE[adapter], args)
    else:
        exe = literal_executable(value.get('executable'))
        if adapter=='terminal' and home is not None:
            R.fail('Terminal profiles do not bind an account directory.')
        if adapter=='acp' and home is not None:home=R.account_path(home)
    out={'id':key,'name':name,'adapter':adapter,'executable':exe,'home':home,'args':args,'enabled':R.enabled(value)}
    features=feature_flags(value.get('features'),adapter)
    if features is not None:
        out['features']=features
    return out


def generic_binary(spec):
    invoked=shutil.which(spec,path=R.path_search())
    if not invoked:
        return None
    invoked=os.path.abspath(invoked)
    try:
        canonical=str(Path(invoked).resolve(strict=True))
        source,target=os.lstat(invoked),os.stat(canonical)
        if not stat.S_ISREG(target.st_mode) or not os.access(invoked,os.X_OK):
            return None
        fingerprint=hashlib.sha256(json.dumps([invoked,R.stamp(source),canonical,R.stamp(target)],separators=(',',':')).encode()).hexdigest()
        return {'path':invoked,'resolved':canonical,'fingerprint':fingerprint}
    except (OSError,RuntimeError):
        return None


# Discovery is an explicit registration aid, not a catalog or launch source.
# PATH lookup and file metadata only: never execute a CLI, inspect credentials,
# persist a suggestion, or infer protocol support from a binary name.
DISCOVERABLE = (
    ('codex','Codex','codex-native'), ('claude','Claude Code','claude-native'),
    ('kimi','Kimi','terminal'), ('opencode','OpenCode','terminal'), ('goose','Goose','terminal'),
)


def discover():
    suggestions=[]
    for key,name,adapter in DISCOVERABLE:
        receipt=R.binary(key,key) if adapter in NATIVE else generic_binary(key)
        if receipt is None:continue
        suggestions.append({'key':key,'name':name,'adapter':adapter,'executable':receipt['path'],
                            'home':R.default_home(key) if adapter in NATIVE else None,'args':[]})
    return {'version':1,'suggestions':suggestions}


def read_generic(data):
    rows=data.get('flatProfiles',[])
    if type(data.get('flatVersion',VERSION)) is not int or data.get('flatVersion',VERSION)!=VERSION or not isinstance(rows,list) or len(rows)>R.MAX_ROWS:
        R.fail('Unsupported flat profile registry version.')
    out={}
    for raw in rows:
        if not isinstance(raw,dict):R.fail('Invalid flat profile row.')
        row=definition({k:v for k,v in raw.items() if k in FIELDS})
        if row['adapter'] in NATIVE or row['id'] in out:
            R.fail('Invalid or duplicate flat profile definition.')
        if raw.get('legacyTerminal') is True:
            row['legacyTerminal']=True
        if 'probe' in raw:row['probe']=raw['probe']
        out[row['id']]=row
    return out


def generic_rows(data,root):
    legacy=T.read(R.root_path(root)/'programs.json')
    retired=set(data.get('retiredIds',[]))
    out={}
    for key,v in legacy['programs'].items():
        m=T.row(key,v)
        if m and key not in retired:
            out[key]={**definition({**{k:m[k] for k in ('id','name','adapter','executable','args')},'home':None}), 'legacyTerminal':True}
    for key,row in read_generic(data).items():
        if key in retired or key in out and not row.get('legacyTerminal'):
            R.fail('A flat profile ID conflicts with another recorded launcher.')
        out[key]=row
    return out,legacy


def native_public(data):
    cat=R.catalog_data(data);installs={r['id']:r for r in cat['installations']}
    _,raw=R.normalized_rows(data)
    out={}
    for p in cat['profiles']:
        install=installs.get(p['installation'])
        if not install or install['agent']!=p['agent']:
            # An orphaned legacy row stays visible without guessing a binary.
            exe=''
        else:exe=install['executable']
        name=p['name']
        if p['builtin'] and name=='Default account':name='Codex' if p['agent']=='codex' else 'Claude Code'
        saved=R.saved_row(data,'profiles',p['id'],{})
        row={'id':p['id'],'name':name,'adapter':p['agent']+'-native','executable':exe,'home':p['home'],'args':literal_args(saved.get('flatArgs',[])),
             'enabled':p['enabled'],'builtin':p['builtin'],'available':p['available'],'capabilities':advertised_caps(p['capabilities'],p['agent']+'-native'),
             'agent':p['agent'],'profile':p['id'],'installation':p['installation'],
             'homeAvailable':p['homeAvailable'],'executableAvailable':bool(exe and install['executableAvailable'])}
        if exe:row['installationEnabled']=install['enabled']
        if not exe:row['reason']='The recorded installation is unavailable. Choose its exact executable.'
        if install and 'resolvedExecutable' in install:row['resolvedExecutable']=install['resolvedExecutable']
        if install and 'probe' in install:row['probe']=install['probe']
        features=feature_flags(saved.get('flatFeatures'),row['adapter'])
        if features is not None:
            row['features']=features
        out[p['id']]=row
    return out


ACP_META_CAPS=('loadSession','sessionList','sessionResume','sessionFork','sessionClose','sessionDelete',
               'additionalDirectories','image','audio','embeddedContext','mcpHttp','mcpSse')


def protocol_metadata(value):
    # Only a finite sanitized initialize receipt is persisted/projected.
    # Protocol capability advertisements are not managed runtime proof.
    if not isinstance(value,dict) or set(value)!={'protocolVersion','agentInfo','capabilities','authMethodCount','agentFormVerified'}:
        return None
    info,caps=value['agentInfo'],value['capabilities']
    if (type(value['protocolVersion']) is not int or value['protocolVersion']!=1 or value['agentFormVerified'] is not False or
        type(value['authMethodCount']) is not int or not 0<=value['authMethodCount']<=64 or
        not isinstance(info,dict) or set(info)!={'name','version'} or
        not isinstance(info['name'],str) or not re.fullmatch(r'[\w .+_-]{1,80}',info['name']) or
        info['version'] is not None and (not isinstance(info['version'],str) or not re.fullmatch(r'[\w .+_-]{1,100}',info['version'])) or
        not isinstance(caps,dict) or set(caps)!=set(ACP_META_CAPS) or any(type(v) is not bool for v in caps.values())):
        return None
    return {'protocolVersion':1,'agentInfo':dict(info),'capabilities':dict(caps),'authMethodCount':value['authMethodCount'],'agentFormVerified':False}


def generic_public(row):
    receipt=generic_binary(row['executable'])
    public={k:row[k] for k in FIELDS if k in row}
    public.update(builtin=False,executableAvailable=bool(receipt),available=bool(row['enabled'] and receipt and row['adapter']=='terminal'),capabilities=advertised_caps({},row['adapter']))
    if receipt:public['resolvedExecutable']=receipt['path']
    if row['adapter']=='acp':
        # Initialize-only proof does not establish a managed transport or
        # a runtime model/permission/question capability.
        public['reason']='ACP managed transport is not available; metadata alone is not launch authority.'
    if 'probe' in row:
        p=row['probe'];fresh=bool(receipt and isinstance(p,dict) and p.get('fingerprint')==receipt['fingerprint'] and type(p.get('checkedAt')) is int and 0<p['checkedAt']<10**14)
        public['probe']={'fresh':fresh and row['adapter']=='terminal','fileVerified':fresh}
        if fresh:public['probe']['checkedAt']=p['checkedAt']
        if row['adapter']=='acp':
            metadata=protocol_metadata(p.get('protocol')) if fresh and row['args']==['acp'] and p.get('args')==row['args'] else None
            public['probe']['protocolVerified']=metadata is not None
            if metadata:
                public['probe']['protocol']=metadata
                public['reason']='ACP initialize metadata verified; managed transport is not available.'
            elif fresh and p.get('args')==['acp'] and row['args']==['acp']:
                public['probe']['protocolError']='ACP initialize did not complete in offline isolation.'
    elif row['adapter']=='acp':public['probe']={'fresh':False,'fileVerified':False,'protocolVerified':False}
    return public


def rows(data,root,include_legacy=False):
    native=native_public(data);generic,legacy=generic_rows(data,root)
    installs=set(R.normalized_rows(data)[0])
    if set(generic)&(set(native)|installs):R.fail('Duplicate profile ID in native and terminal catalogs.')
    result={**native,**{k:generic_public(v) for k,v in generic.items()}}
    if include_legacy:return result,[k for k,v in legacy['programs'].items() if isinstance(v,dict) and v.get(T.MARK)!=1]
    return result


def catalog(root=None):
    profiles,legacy=rows(R.read_store(root),root,True)
    return {'version':VERSION,'profiles':list(profiles.values()),'legacyKeys':legacy}


def lookup(data,root,key):
    key=R.ident(key)
    row=rows(data,root).get(key)
    if not row:R.fail('The agent profile is unavailable.')
    return row


def canonical_key(row):
    if not row.get('executable'):return None
    agent=NATIVE.get(row['adapter'])
    receipt=R.binary(agent,row['executable']) if agent else generic_binary(row['executable'])
    exe=receipt['resolved'] if receipt else row['executable']
    return row['adapter'],exe,row['home'],tuple(row['args'])


def check_duplicates(current,proposed,previous):
    before=canonical_key(previous) if previous else None
    key=canonical_key(proposed)
    for other in current.values():
        if other['id']==proposed['id']:continue
        if other['name'].strip().casefold()==proposed['name'].casefold() and (not previous or proposed['name']!=previous['name']):
            R.fail('A profile with that name already exists.')
        if key is not None and key!=before and key==canonical_key(other):
            R.fail('That adapter, executable, home and arguments are already registered.')


def install_for(data,profile,prior=None):
    agent=NATIVE[profile['adapter']];spec=profile['executable'];receipt=R.binary(agent,spec)
    if not receipt:R.fail('The selected executable is unavailable or not executable.')
    installs,accounts=R.normalized_rows(data)
    # Preserve the existing binding for an unchanged executable. Otherwise
    # use the exact same invoked path and provider, never a same-name alias.
    old=installs.get(prior and prior.get('installation'))
    if old and old['agent']==agent and old['executable']==spec:return old['id']
    matches=[]
    for row in installs.values():
        if row['agent']!=agent:continue
        other=R.binary(agent,row['executable'])
        if other and other['fingerprint']==receipt['fingerprint']:
            matches.append(row)
    # A stock command is a distinct persisted specification: do not turn an
    # explicitly chosen absolute path into future PATH-based resolution.
    exact=[r for r in matches if r['executable']==spec]
    if exact:
        if len(exact)!=1:R.fail('The executable matches more than one installation; resolve the legacy catalog conflict.')
        return exact[0]['id']
    reserved=set(installs)|set(accounts)|set(data.get('retiredIds',[]))|set(read_generic(data))
    for attempt in range(R.MAX_ROWS):
        # An old hidden installation ID may have been retired by a v2
        # manager. Never reuse it; a new explicit profile can get a new ID.
        identity=[agent,spec] if attempt==0 else [agent,spec,profile['id'],attempt]
        encoded=json.dumps(identity,separators=(',',':')).encode()
        key='flat-install-'+hashlib.sha256(encoded).hexdigest()[:24]
        if key not in reserved:break
    else:R.fail('A generated installation identity is unavailable.')
    raw={'id':key,'name':profile['name']+' installation','agent':agent,'executable':spec,'enabled':True}
    # Reuse only a positive observation of this *exact* executable fingerprint.
    for match in matches:
        if R.valid_probe(match.get('probe'),receipt,agent):
            raw['probe']=match['probe'];break
    R.upsert(data,'installations',raw)
    return key


def save_native(data,profile,previous):
    agent=NATIVE[profile['adapter']]
    if not (os.path.isdir(profile['home']) and os.access(profile['home'],os.R_OK|os.X_OK)):
        R.fail('Choose an existing account directory. The registry does not create auth homes.')
    if previous and previous['builtin']:
        if profile['executable']!=previous['executable'] or profile['home']!=previous['home']:
            R.fail('Built-in profiles keep their executable and account home.')
        install=previous['installation']
    else:install=install_for(data,profile,previous)
    raw={**R.saved_row(data,'profiles',profile['id'],{}),'flatArgs':profile['args']}
    row=R.check_profile({**raw,'id':profile['id'],'name':profile['name'],'agent':agent,'home':profile['home'],'installation':install,'enabled':profile['enabled']})
    if 'features' in profile:raw={**raw,'flatFeatures':profile['features']}
    elif 'flatFeatures' in raw:raw={k:v for k,v in raw.items() if k!='flatFeatures'}
    R.upsert(data,'profiles',{**raw,**row})


def save_generic(data,root,profile,previous):
    if profile['adapter']=='acp' and profile['home'] is not None and not os.path.isdir(profile['home']):R.fail('Choose an existing declared home directory.')
    if not generic_binary(profile['executable']):
        R.fail('The selected executable is unavailable or not executable.')
    existing,_=generic_rows(data,root)
    old=existing.get(profile['id'],{})
    raw={**profile}
    if old.get('legacyTerminal'):raw['legacyTerminal']=True
    if old.get('executable')==profile['executable'] and 'probe' in old and (profile['adapter']=='terminal' or all(old.get(k)==profile[k] for k in ('args','home'))):raw['probe']=old['probe']
    R.upsert(data,'flatProfiles',raw)


def save(data,root,payload,adding):
    R.fields(payload,FIELDS)
    key=R.ident(payload.get('id'));current=rows(data,root);previous=current.get(key)
    if adding and previous:R.fail('That profile ID already exists. Edit it explicitly.')
    if not adding and previous is None:R.fail('The agent profile is unavailable.')
    if key in data.get('retiredIds',[]):R.fail('This ID was removed; choose a new ID.')
    installs,_=R.normalized_rows(data)
    generic,legacy=generic_rows(data,root)
    if adding and (key in installs or key in legacy['programs']):R.fail('That ID is already reserved.')
    profile=definition({**({k:previous[k] for k in FIELDS if k in previous} if previous else {}),**payload})
    if previous and previous['adapter']!=profile['adapter']:
        R.fail('A profile cannot change adapters. Add a new profile instead.')
    check_duplicates(current,profile,previous)
    if profile['adapter'] in NATIVE:save_native(data,profile,previous)
    else:save_generic(data,root,profile,previous)


def change_enabled(data,root,key):
    row=lookup(data,root,key)
    if row['adapter'] in NATIVE:R.disable(data,'profiles',{'id':key})
    else:
        generic,_=generic_rows(data,root)
        R.upsert(data,'flatProfiles',{**generic[key],'enabled':False})


def remove(data,root,key):
    row=lookup(data,root,key)
    if row['builtin']:R.fail('Built-in profiles can be disabled, not removed.')
    if row['adapter'] in NATIVE:R.remove(data,'profiles',{'id':key})
    else:
        retired=data.setdefault('retiredIds',[])
        if len(retired)>=4096:R.fail('The retired registry ID limit has been reached.')
        retired.append(key)
        data['flatProfiles']=[r for r in data['flatProfiles'] if r['id']!=key]


def verify(root,key):
    data=R.read_store(root);row=lookup(data,root,key)
    if not row['enabled']:R.fail('Choose an enabled profile to verify.')
    if row['adapter'] in NATIVE:
        R.probe({'id':row['installation']},root)
        fresh=lookup(R.read_store(root),root,key)
        if any(fresh.get(k)!=row.get(k) for k in (*FIELDS,'installation','resolvedExecutable')):R.fail('The profile changed during verification.')
        return catalog(root)
    receipt=generic_binary(row['executable'])
    if not receipt:R.fail('The selected executable is unavailable or not executable.')
    observed={'fingerprint':receipt['fingerprint'],'checkedAt':int(time.time()*1000)}
    if row['adapter']=='acp' and row['args']==['acp']:
        # Exact known ACP invocation only. Helper itself enforces offline
        # isolation, initializes once, never opens/authenticates a session.
        try:
            from . import acp_metadata
            metadata=protocol_metadata(acp_metadata.probe(receipt['path'],row['args']))
        except (ImportError,ValueError,OSError):
            metadata=None
        observed.update(args=row['args'],protocol=metadata)
    with R.locked(root):
        data=R.read_store(root);data.setdefault('flatProfiles',[])
        fresh=lookup(data,root,key)
        if fresh!=row or generic_binary(row['executable'])!=receipt:R.fail('The profile changed during verification.')
        generic,_=generic_rows(data,root)
        R.upsert(data,'flatProfiles',{**generic[key],'probe':observed})
        data['flatVersion']=VERSION;R.write_store(data,root)
    return catalog(root)


def resolve(root,key):
    data=R.read_store(root);row=lookup(data,root,key)
    if row['adapter']=='acp':return row  # explicit unavailable receipt, no argv
    if not row['enabled'] or not row['available']:R.fail('The selected profile is unavailable.')
    if row['adapter'] in NATIVE:
        result=R.resolve({k:row[k] for k in ('agent','profile','installation')},root)
        if result['home']!=row['home'] or result['executable']!=row.get('resolvedExecutable') or result['args']!=row['args'] or any(result['capabilities'][k]!=row['capabilities'][k] for k in R.CAPABILITIES):
            R.fail('The selected profile changed during resolution.')
        return {**row,'prefix':result['prefix']}
    receipt=generic_binary(row['executable'])
    if not receipt or receipt['path']!=row.get('resolvedExecutable'):R.fail('The selected executable changed during resolution.')
    return {**row,'prefix':[receipt['path'],*row['args']]}


def dispatch(command,payload,root=None):
    if command=='profile-list':R.fields(payload,());return catalog(root)
    if command=='profile-discover':R.fields(payload,());return discover()
    if command in ('profile-verify','profile-resolve','profile-disable','profile-remove'):
        R.fields(payload,('id',));key=R.ident(payload.get('id'))
        if command=='profile-verify':return verify(root,key)
        if command=='profile-resolve':return resolve(root,key)
    elif command == 'profile-args':
        R.fields(payload,('id','expected','args'))
        key=R.ident(payload.get('id'))
    elif command not in ('profile-add','profile-edit'):R.fail('Unknown profile registry operation.')
    with R.locked(root):
        data=R.read_store(root);data.setdefault('flatProfiles',[]);data['flatVersion']=VERSION
        if command=='profile-args':
            current=lookup(data,root,key)
            manifest={k:current[k] for k in FIELDS if k in current}
            if payload.get('expected') != manifest:
                R.fail('This registered profile changed. Close and reopen the argument editor.')
            save(data,root,{'id':key,'args':payload.get('args')},False)
        elif command in ('profile-add','profile-edit'):save(data,root,payload,command=='profile-add')
        elif command=='profile-disable':change_enabled(data,root,key)
        else:remove(data,root,key)
        R.write_store(data,root)
    return catalog(root)


def legacy_terminal_list(root):
    data=R.read_store(root);generic,legacy=generic_rows(data,root)
    return {'version':1,'agents':[generic_public(r) for r in generic.values() if r['adapter']=='terminal'],
            'legacyKeys':[k for k,v in legacy['programs'].items() if isinstance(v,dict) and v.get(T.MARK)!=1]}
