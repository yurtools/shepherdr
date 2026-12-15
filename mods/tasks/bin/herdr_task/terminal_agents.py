"""Declarative terminal-only launchers. Use the existing programs.json catalog.
Manifest import does not run the executable, inspect authentication or claim a
managed provider protocol. The workspace-state lock serializes program writes.
"""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import time
from .agent_registry import RegistryError, fail, fields, ident, text, loads, path_search, MAX_BYTES

MARK = 'shepherdrAgentManifest'
MAX_ARGS = 64

def manifest(value):
    fields(value, ('id','name','adapter','executable','args'))
    key=ident(value.get('id'))
    if not re.fullmatch(r'custom-[A-Za-z0-9_-]{1,73}',key):
        fail('Custom agent IDs must start with custom-.')
    if value.get('adapter')!='terminal':
        fail('Unknown adapter. Custom manifests support terminal only until a managed protocol is implemented.')
    name=text(value.get('name'),80).strip()
    exe=text(value.get('executable'),4096)
    if not os.path.isabs(exe) and not re.fullmatch(r'[A-Za-z0-9_.+-]+',exe):
        fail('Use an absolute executable path or a single executable name.')
    args=value.get('args',[])
    if not isinstance(args,list) or len(args)>MAX_ARGS or any(not isinstance(a,str) or len(a)>4096 or any(ord(c)<32 or ord(c)==127 for c in a) for a in args):
        fail('Arguments must be a JSON array of literal strings.')
    if sum(len(a.encode()) for a in args)>16384:fail('Arguments are too large.')
    return {'id':key,'name':name,'adapter':'terminal','executable':exe,'args':args}

def read(path):
    try:
        fd=os.open(path,os.O_RDONLY|getattr(os,'O_NOFOLLOW',0)|getattr(os,'O_NONBLOCK',0))
    except FileNotFoundError:return {'programs':{}}
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_size>MAX_BYTES:fail('Invalid terminal launcher catalog.')
        value=loads(f.read(MAX_BYTES+1))
    if not isinstance(value,dict) or not isinstance(value.get('programs',{}),dict):fail('Invalid terminal launcher catalog.')
    value.setdefault('programs',{})
    return value

def atomic(path,value):
    data=(json.dumps(value,ensure_ascii=False,allow_nan=False)+'\n').encode()
    if len(data)>MAX_BYTES:fail('Terminal launcher catalog is too large.')
    fd,tmp=tempfile.mkstemp(prefix='.programs-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:
        with contextlib.suppress(FileNotFoundError):os.unlink(tmp)

def row(key,value):
    if not isinstance(value,dict) or value.get(MARK)!=1:return None
    argv=value.get('run')
    if not isinstance(argv,list) or not argv:fail('A custom agent manifest is invalid.')
    m=manifest({'id':key,'name':value.get('name'),'adapter':'terminal','executable':argv[0],'args':argv[1:]})
    return {**m,'available':bool(shutil.which(m['executable'],path=path_search()))}

def canonical(argv):
    if not isinstance(argv,list) or not argv or not all(isinstance(a,str) for a in argv):return None
    exe=shutil.which(argv[0],path=path_search())
    return (os.path.realpath(exe) if exe else argv[0],*argv[1:])

def list_rows(data):
    return {'version':1,'agents':[r for k,v in data['programs'].items() if (r:=row(k,v)) is not None],
            'legacyKeys':[k for k,v in data['programs'].items() if isinstance(v,dict) and v.get(MARK)!=1]}

def dispatch(command,payload,root):
    path=root/'programs.json'
    if command=='terminal-list':
        fields(payload,())
        from . import agent_profiles
        return agent_profiles.legacy_terminal_list(root)
    if command not in ('terminal-add','terminal-edit','terminal-remove'):fail('Unknown terminal agent operation.')
    data_dir=root/'data';data_dir.mkdir(parents=True,exist_ok=True)
    with (data_dir/'workspace-state.lock').open('a') as lock:
        deadline=time.monotonic()+2
        while True:
            try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);break
            except BlockingIOError:
                if time.monotonic()>=deadline:fail('The terminal agent catalog is busy. Try again.')
                time.sleep(.025)
        data=read(path);programs=data['programs']
        if command=='terminal-remove':
            fields(payload,('id',));key=ident(payload.get('id'))
            if not row(key,programs.get(key)):fail('Custom agent not found.')
            del programs[key]
        else:
            m=manifest(payload);key=m['id'];existing=programs.get(key)
            if command=='terminal-add' and key in programs:fail('That launcher ID already exists.')
            if command=='terminal-edit' and not row(key,existing):fail('Custom agent not found.')
            argv=[m['executable'],*m['args']]
            for k,v in programs.items():
                if k==key or not isinstance(v,dict):continue
                if str(v.get('name','')).strip().casefold()==m['name'].casefold():fail('A launcher with that name already exists.')
                if canonical(v.get('run'))==canonical(argv):fail('That executable and argument list is already registered.')
            programs[key]={**(existing or {}),'name':m['name'],'run':argv,'icon':'icons/shell.svg',MARK:1}
        atomic(path,data)
        from . import agent_profiles
        return agent_profiles.legacy_terminal_list(root)
