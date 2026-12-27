"""Owner-local installation and account catalog, independent of agent launch.

The registry stores metadata only. Listing/resolution does not probe a CLI, read
credentials, create auth homes, modify provider settings or contact a core.
An explicit probe runs known local metadata commands in a private home.
"""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import resource
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

VERSION = 2
PROBE_VERSION = 1
PROVIDERS = ('codex', 'claude')
CAPABILITIES = ('managed', 'chat', 'permissionHooks', 'independentReviewer', 'nativeReview')
MAX_BYTES = 1024 * 1024
MAX_ROWS = 128
MAX_REQUEST = 32 * 1024
PROBE_TIMEOUT = 12
SCHEMA_BYTES = 8 * 1024 * 1024
ID = re.compile(r'[\w-]{1,128}')


class RegistryError(ValueError):
    pass


def builtin(agent):
    return 'builtin-' + agent


def default_profile(agent):
    return builtin(agent) + '-default'


def default_home(agent):
    # An implicit default is the person's machine-local default, not a
    # CODEX_HOME/CLAUDE_CONFIG_DIR inherited from a parent agent.
    return str((Path.home() / ('.codex' if agent == 'codex' else '.claude')).resolve())


def root_path(root=None):
    return Path(root) if root is not None else Path(os.environ.get('HERDR_APP_HOME') or Path.home() / '.config/herdr-app')


def registry_path(root=None):
    return root_path(root) / 'data/agent-profiles.json'


def fail(message):
    raise RegistryError(message)


def ident(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        fail('Invalid registry ID.')
    return value


def provider(value):
    if value not in PROVIDERS:
        fail('Unsupported agent provider.')
    return value


def text(value, maxlen=256):
    if not isinstance(value, str) or not value.strip() or len(value) > maxlen or any(ord(c) < 32 or ord(c) == 127 for c in value):
        fail('Invalid registry text.')
    return value


def absolute(value):
    value = text(value, 4096)
    if not os.path.isabs(value):
        fail('Use an absolute path.')
    return os.path.abspath(value)


def enabled(row):
    value = row.get('enabled', True)
    if type(value) is not bool:
        fail('Invalid enabled setting.')
    return value


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            fail('Duplicate registry field.')
        result[key] = value
    return result


def loads(raw):
    try:
        return json.loads(raw, object_pairs_hook=unique_object,
                          parse_constant=lambda _: fail('Invalid registry number.'))
    except (ValueError, UnicodeDecodeError, RecursionError) as error:
        raise RegistryError('The agent registry is malformed.') from error


def empty_caps():
    return dict.fromkeys(CAPABILITIES, False)


def static_caps(native=False):
    return {**dict.fromkeys(CAPABILITIES, True), 'nativeReview': native}


def installation_defaults(agent):
    return {'id': builtin(agent), 'name': 'Codex' if agent == 'codex' else 'Claude Code',
            'agent': agent, 'executable': agent, 'enabled': True}


def profile_defaults(agent):
    return {'id': default_profile(agent), 'name': 'Default account', 'agent': agent,
            'home': default_home(agent), 'installation': builtin(agent), 'enabled': True}


def executable_spec(agent, value):
    if value == agent:
        return value
    value = absolute(value)
    if os.path.basename(value) != agent:
        fail('Managed installations must invoke the supported provider executable name.')
    return value


def check_installation(row):
    if not isinstance(row, dict):
        fail('Invalid installation row.')
    key, agent = ident(row.get('id')), provider(row.get('agent'))
    spec = executable_spec(agent, row.get('executable'))
    if key in {builtin(p) for p in PROVIDERS} and (key != builtin(agent) or spec != agent):
        fail('A built-in installation keeps its stock provider command.')
    if key in {default_profile(p) for p in PROVIDERS}:
        fail('That registry ID is reserved for a default account.')
    return {'id': key, 'name': text(row.get('name')), 'agent': agent,
            'executable': spec, 'enabled': enabled(row)}


def account_path(value):
    path = absolute(value)
    try:
        return str(Path(path).resolve())
    except (OSError, RuntimeError):
        fail('The account directory path cannot be verified.')


def check_profile(row):
    if not isinstance(row, dict):
        fail('Invalid account row.')
    key, agent = ident(row.get('id')), provider(row.get('agent'))
    install = ident(row.get('installation', builtin(agent)))
    home = account_path(row.get('home'))
    if key in {default_profile(p) for p in PROVIDERS} and (key != default_profile(agent) or install != builtin(agent) or home != default_home(agent)):
        fail('A built-in default account keeps its provider, installation and home.')
    if key in {builtin(p) for p in PROVIDERS}:
        fail('That registry ID is reserved for an installation.')
    return {'id': key, 'name': text(row.get('name', key)), 'agent': agent,
            'home': home, 'installation': install, 'enabled': enabled(row)}


def read_store(root=None):
    path = registry_path(root)
    try:
        # Do not read arbitrary symlink targets as the machine registry.
        fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
    except FileNotFoundError:
        return {'version': VERSION, 'installations': [], 'profiles': []}
    except OSError as error:
        raise RegistryError('The agent registry could not be read.') from error
    try:
        with os.fdopen(fd, 'rb') as stream:
            stamp = os.fstat(stream.fileno())
            if not stat.S_ISREG(stamp.st_mode) or stamp.st_size > MAX_BYTES:
                fail('The agent registry has an invalid size or type.')
            raw = stream.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            fail('The agent registry is too large.')
    except OSError as error:
        raise RegistryError('The agent registry could not be read.') from error
    data = loads(raw)
    if not isinstance(data, dict) or type(data.get('version', 1)) is not int or data.get('version', 1) not in (1, VERSION):
        fail('Unsupported agent registry version.')
    all_keys = set()
    for name, validator in (('installations', check_installation), ('profiles', check_profile)):
        rows = data.get(name, [])
        if not isinstance(rows, list) or len(rows) > MAX_ROWS:
            fail('Invalid agent registry rows.')
        keys = [validator(row)['id'] for row in rows]
        if len(keys) != len(set(keys)) or all_keys.intersection(keys):
            fail('Duplicate agent registry ID.')
        all_keys.update(keys)
    data.setdefault('installations', [])
    data.setdefault('profiles', [])
    retired=data.get('retiredIds', [])
    if not isinstance(retired,list) or len(retired)>4096 or len(set(ident(x) for x in retired))!=len(retired) or all_keys.intersection(retired):
        fail('Invalid retired registry IDs.')
    validate_flat_store(data)
    return data


def validate_flat_store(data):
    if 'flatVersion' not in data and 'flatProfiles' not in data:return
    from . import agent_profiles
    generic=set(agent_profiles.read_generic(data))
    installs,profiles=normalized_rows(data)
    if generic.intersection(set(installs)|set(profiles)|set(data.get('retiredIds',[]))):
        fail('A flat profile ID conflicts with the native catalog.')


def stamp(st):
    return [str(st.st_dev), str(st.st_ino), str(st.st_size), str(st.st_mtime_ns), str(st.st_ctime_ns), str(st.st_mode)]


def path_search():
    # hc's holder can start with a short PATH. Keep its order, then add the
    # same standard locations the launch adapter already supports.
    return os.pathsep.join([p for p in (os.environ.get('PATH') or os.defpath).split(os.pathsep) if os.path.isabs(p)] +
                           [str(Path.home() / '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'])


def binary(agent, spec):
    spec = executable_spec(agent, spec)
    invoked = shutil.which(spec, path=path_search()) if spec == agent else spec
    if not invoked:
        return None
    invoked = os.path.abspath(invoked)
    if os.path.basename(invoked) != agent:
        return None
    try:
        canonical = str(Path(invoked).resolve(strict=True))
        source, target = os.lstat(invoked), os.stat(canonical)
        if not stat.S_ISREG(target.st_mode) or not os.access(invoked, os.X_OK):
            return None
        # Preserve the invoked basename for the existing provider adapter.
        # A stock executable can be a symlink to a versioned JS launcher.
        fingerprint = hashlib.sha256(json.dumps([invoked, stamp(source), canonical, stamp(target)], separators=(',', ':')).encode()).hexdigest()
        return {'path': invoked, 'resolved': canonical, 'fingerprint': fingerprint}
    except (OSError, RuntimeError):
        return None


def _package_manifest(path):
    # Only read bounded, regular package manifests in the selected npm tree.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            fail('Invalid npm package manifest.')
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        fail('Invalid npm package manifest.')
    data = loads(raw)
    if not isinstance(data, dict):
        fail('Invalid npm package manifest.')
    return data


def codex_npm_runtime(executable):
    """Identify the exact Linux binary bundled with a selected npm launcher.

    Newer launchers exec this binary in place rather than spawning a child.
    A basename, arbitrary wrapper, or unrelated installation is not proof.
    """
    if sys.platform != 'linux':
        return None
    arch = {'x86_64': ('x64', 'x86_64'), 'aarch64': ('arm64', 'aarch64')}.get(platform.machine())
    if arch is None:
        return None
    cpu, triple = arch
    try:
        launcher = Path(executable).resolve(strict=True)
        if launcher.parts[-4:] != ('@openai', 'codex', 'bin', 'codex.js'):
            return None
        package = launcher.parent.parent
        if package.parent.parent.name != 'node_modules':
            return None
        manifest = _package_manifest(package / 'package.json')
        version = manifest.get('version')
        if (manifest.get('name') != '@openai/codex' or manifest.get('bin') != {'codex': 'bin/codex.js'}
                or not isinstance(version, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:[-+][\w.-]+)?', version)):
            return None
        alias = 'codex-linux-' + cpu
        native_version = version + '-linux-' + cpu
        if manifest.get('optionalDependencies', {}).get('@openai/' + alias) != 'npm:@openai/codex@' + native_version:
            return None
        companion = package / 'node_modules' / '@openai' / alias
        if companion.resolve(strict=True) != companion:
            return None
        native = _package_manifest(companion / 'package.json')
        if (native.get('name') != '@openai/codex' or native.get('version') != native_version
                or native.get('os') != ['linux'] or native.get('cpu') != [cpu]):
            return None
        runtime = companion / 'vendor' / (triple + '-unknown-linux-musl') / 'bin' / 'codex'
        if (runtime.resolve(strict=True) == runtime and stat.S_ISREG(runtime.stat().st_mode)
                and os.access(runtime, os.X_OK)):
            return str(runtime)
    except (OSError, ValueError, AttributeError, TypeError, RuntimeError):
        pass
    return None


def valid_probe_shape(probe, agent):
    """Recognize a previous genuine metadata receipt even after an update.

    Its shape is not current capability proof: only a matching fingerprint
    can authorize optional native review (or a custom managed installation).
    """
    return (isinstance(probe, dict) and type(probe.get('schema')) is int and probe['schema'] == PROBE_VERSION and probe.get('agent') == agent and
            isinstance(probe.get('version'), str) and len(probe['version']) <= 100 and
            version_banner(agent, probe['version']) is not None and
            isinstance(probe.get('fingerprint'), str) and re.fullmatch(r'[0-9a-f]{64}', probe['fingerprint']) is not None and
            type(probe.get('checkedAt')) is int and 0 < probe['checkedAt'] < 10**14 and
            type(probe.get('nativeReview')) is bool and 'evidence' in probe and
            probe['evidence'] == ('codex-thread-start-schema:auto_review' if probe['nativeReview'] else None) and
            (agent == 'codex' or not probe.get('nativeReview')))


def valid_probe(probe, receipt, agent):
    return valid_probe_shape(probe, agent) and probe['fingerprint'] == receipt['fingerprint']


def normalized_rows(data):
    installs = {builtin(p): installation_defaults(p) for p in PROVIDERS}
    for raw in data['installations']:
        row = check_installation(raw)
        if 'probe' in raw:
            row['probe'] = raw['probe']
        installs[row['id']] = row
    profiles = {default_profile(p): profile_defaults(p) for p in PROVIDERS}
    for raw in data['profiles']:
        row = check_profile(raw)
        profiles[row['id']] = row
    return installs, profiles


def catalog_data(data):
    installs, accounts = normalized_rows(data)
    out, profiles = {}, []
    for key, row in installs.items():
        receipt = binary(row['agent'], row['executable'])
        fresh = receipt is not None and valid_probe(row.get('probe'), receipt, row['agent'])
        # Verifying optional metadata must not turn an established stock
        # adapter into a custom installation that fails on every CLI update.
        # A well-formed stale stock receipt keeps only the baseline adapter
        # capabilities; nativeReview still requires a fresh exact receipt.
        # Malformed receipts and stale custom binaries remain fail-closed.
        stock = (key == builtin(row['agent']) and row['executable'] == row['agent'] and
                 ('probe' not in row or valid_probe_shape(row['probe'], row['agent'])))
        available = bool(row['enabled'] and receipt and (stock or fresh))
        public = {k: row[k] for k in ('id', 'name', 'agent', 'executable', 'enabled')}
        public.update(builtin=key == builtin(row['agent']), executableAvailable=bool(receipt), available=available,
                      capabilities=static_caps(fresh and row['probe']['nativeReview']) if available else empty_caps())
        if receipt:
            public['resolvedExecutable'] = receipt['path']
        if 'probe' in row:
            public['probe'] = {'fresh': bool(fresh)}
            if fresh:
                public['probe'].update(version=row['probe']['version'], checkedAt=row['probe'].get('checkedAt'), nativeReview=row['probe']['nativeReview'])
        out[key] = public
    for key, row in accounts.items():
        install = out.get(row['installation'])
        home_available = os.path.isdir(row['home']) and os.access(row['home'], os.R_OK | os.X_OK)
        available = bool(row['enabled'] and home_available and install and install['agent'] == row['agent'] and install['available'])
        profiles.append({**row, 'builtin': key == default_profile(row['agent']), 'homeAvailable': home_available,
                         'available': available, 'capabilities': dict(install['capabilities']) if available else empty_caps()})
    return {'version': VERSION, 'installations': list(out.values()), 'profiles': profiles}


def catalog(root=None):
    return catalog_data(read_store(root))


# Explicit account binding must not borrow the launching agent's credential
# or transport overrides. Only known environment variable *names* are used;
# no credential values are read by the registry.
ACCOUNT_OVERRIDES = {
    'codex': ('CODEX_API_KEY', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN', 'CODEX_SQLITE_HOME',
              'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'OPENAI_BASE_URL', 'OPENAI_API_BASE', 'CODEX_BASE_URL'),
    'claude': ('ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
               'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK',
               'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_AWS'),
}


def fields(payload, permitted):
    if not isinstance(payload, dict) or set(payload) - set(permitted):
        fail('Unexpected agent registry fields.')


def select_profile(pick, profiles):
    agent = provider(pick.get('agent'))
    requested = pick.get('profile')
    key = default_profile(agent) if requested in (None, '') else ident(requested)
    row = profiles.get(key)
    if row is None or row['agent'] != agent:
        fail('The assigned account profile is unavailable for this provider.')
    if pick.get('installation') not in (None, '') and ident(pick['installation']) != row['installation']:
        fail('The assigned account belongs to a different installation.')
    return row


def resolve(pick, root=None):
    # Callers may pass a full settings role; only these identity fields are
    # consumed. No user-supplied argv is interpreted or appended here.
    if not isinstance(pick, dict):
        fail('Invalid agent selection.')
    stored = read_store(root)
    data = catalog_data(stored)
    profiles = {p['id']: p for p in data['profiles']}
    account = select_profile(pick, profiles)
    install = next((p for p in data['installations'] if p['id'] == account['installation']), None)
    if not account['available'] or not install or install['agent'] != account['agent']:
        fail('The assigned installation or account is unavailable. Check its path, enabled setting and probe.')
    # Re-evaluate at resolve time (catalog already did so) and do not fall
    # back to PATH or another account if a named selection is unavailable.
    exe = install.get('resolvedExecutable')
    if not exe:
        fail('The assigned executable is unavailable.')
    agent, home = account['agent'], account['home']
    env = [item for key in ACCOUNT_OVERRIDES[agent] for item in ('-u', key)]
    variable = 'CODEX_HOME' if agent == 'codex' else 'CLAUDE_CONFIG_DIR'
    prefix = ['env', *env, variable + '=' + home, 'SHEPHERDR_AGENT_INSTALLATION=' + install['id'],
              'SHEPHERDR_AGENT_PROFILE=' + account['id'], exe]
    from . import agent_profiles
    args = agent_profiles.native_args(agent, saved_row(stored, 'profiles', account['id'], {}).get('flatArgs', []))
    return {'agent': agent, 'profile': account['id'], 'installation': install['id'], 'home': home,
            'executable': exe, 'prefix': prefix, 'args': args, 'capabilities': dict(account['capabilities'])}


@contextlib.contextmanager
def locked(root):
    parent = registry_path(root).parent
    parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(parent / '.agent-profiles.lock', os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            fail('Invalid agent registry lock.')
        deadline = time.monotonic() + 2
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    fail('The agent registry is busy. Try again.')
                time.sleep(.025)
        yield
    finally:
        os.close(fd)


def write_store(data, root):
    path = registry_path(root)
    validate_flat_store(data)
    data['version'] = VERSION
    # Materialize legacy defaults on an explicit registry write, preserving
    # original paths and unknown safe fields (no migration on reads).
    for row in data['installations']:
        row.setdefault('enabled', True)
    for row in data['profiles']:
        row.setdefault('installation', builtin(row['agent']))
        row.setdefault('enabled', True)
    content = (json.dumps(data, ensure_ascii=False, allow_nan=False) + '\n').encode()
    if len(content) > MAX_BYTES:
        fail('The agent registry is too large.')
    fd, tmp = tempfile.mkstemp(prefix='.agent-profiles-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, path)
        parent = os.open(path.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(tmp)


def upsert(data, group, row):
    rows = data[group]
    for i, current in enumerate(rows):
        if current['id'] == row['id']:
            rows[i] = row
            return
    if len(rows) >= MAX_ROWS:
        fail('The agent registry has too many rows.')
    rows.append(row)


def saved_row(data, group, key, fallback):
    return next((x for x in data[group] if x['id'] == key), fallback)


def save_installation(data, payload, adding=False):
    fields(payload, ('id', 'name', 'agent', 'executable', 'enabled'))
    key, agent = ident(payload.get('id')), provider(payload.get('agent'))
    installs, profiles = normalized_rows(data)
    previous = installs.get(key)
    if key in data.get('retiredIds', []):fail('This ID was removed; choose a new ID.')
    if adding and key in (installs.keys() | profiles.keys()):fail('That registry ID already exists. Edit it explicitly.')
    if previous and previous['agent'] != agent:
        fail('An installation ID cannot change providers.')
    raw = saved_row(data, 'installations', key, previous or {})
    updated = {**raw, **payload}
    row = check_installation(updated)
    receipt=binary(agent, row['executable'])
    if not receipt:fail('The selected executable is unavailable or not executable.')
    for other in installs.values():
        if other['id']==key:continue
        if other['name'].strip().casefold()==row['name'].strip().casefold() and (not previous or previous['name']!=row['name']):
            fail('An installation with that name already exists.')
        if other['agent']==agent and (not previous or previous['executable']!=row['executable']):
            candidate=binary(agent,other['executable'])
            if candidate and receipt['resolved']==candidate['resolved']:fail('That executable is already registered. Add an account instead.')
    if key in profiles:
        fail('An installation and account cannot share an ID.')
    if previous and row['executable'] != previous['executable']:
        updated.pop('probe', None)
    upsert(data, 'installations', {**updated, **row})


def save_account(data, payload, adding=False):
    fields(payload, ('id', 'name', 'agent', 'home', 'installation', 'enabled'))
    key, agent = ident(payload.get('id')), provider(payload.get('agent'))
    installs, profiles = normalized_rows(data)
    previous = profiles.get(key)
    if key in data.get('retiredIds', []):fail('This ID was removed; choose a new ID.')
    if adding and key in (installs.keys() | profiles.keys()):fail('That registry ID already exists. Edit it explicitly.')
    if previous and previous['agent'] != agent:
        fail('An account ID cannot change providers.')
    if key in installs:
        fail('An account and installation cannot share an ID.')
    raw = saved_row(data, 'profiles', key, previous or {})
    row = check_profile({**raw, **payload})
    install = installs.get(row['installation'])
    if not install or install['agent'] != agent:
        fail('The account must belong to an installation for the same provider.')
    if not (os.path.isdir(row['home']) and os.access(row['home'], os.R_OK | os.X_OK)):
        fail('Choose an existing account directory. The registry does not create auth homes.')
    for other in profiles.values():
        if other['id']==key or other['agent']!=agent:continue
        if other['name'].strip().casefold()==row['name'].strip().casefold() and (not previous or previous['name']!=row['name']):
            fail('An account with that provider and name already exists.')
        if other['installation']==row['installation'] and other['home']==row['home'] and (not previous or any(previous[k]!=row[k] for k in ('installation','home'))):
            fail('That account directory is already registered for this installation.')
    upsert(data, 'profiles', {**raw, **row})


def disable(data, group, payload):
    fields(payload, ('id',))
    key = ident(payload.get('id'))
    installs, profiles = normalized_rows(data)
    row = (installs if group == 'installations' else profiles).get(key)
    if row is None:
        fail('The registry entry is unavailable.')
    raw = saved_row(data, group, key, row)
    upsert(data, group, {**raw, 'enabled': False})


def remove(data, group, payload):
    fields(payload, ('id',))
    key=ident(payload.get('id'))
    installs,profiles=normalized_rows(data)
    row=(installs if group=='installations' else profiles).get(key)
    if not row:fail('The registry entry is unavailable.')
    if key in {builtin(p) for p in PROVIDERS}|{default_profile(p) for p in PROVIDERS}:
        fail('Built-in entries can be disabled, not removed.')
    if group=='installations' and any(p['installation']==key for p in profiles.values()):
        fail('Remove or reassign the installation’s accounts first.')
    retired=data.setdefault('retiredIds',[])
    if len(retired)>=4096:fail('The retired registry ID limit has been reached.')
    retired.append(key)
    data[group]=[r for r in data[group] if r['id']!=key]


def version_banner(agent, output):
    # Banners vary slightly between packaged versions, but a random string
    # or the other provider's banner is not a positive adapter observation.
    if not isinstance(output, str) or len(output) > 100 or any(ord(c) < 32 for c in output):
        return None
    if agent == 'codex' and re.fullmatch(r'codex(?:-cli)? v?\d+\.\d+\.\d+[A-Za-z0-9.+_-]*', output, re.I):
        return output
    if agent == 'claude' and re.fullmatch(r'(?:v?\d+\.\d+\.\d+[A-Za-z0-9.+_-]* \(Claude Code\)|Claude(?: Code)? v?\d+\.\d+\.\d+[A-Za-z0-9.+_-]*)', output, re.I):
        return output
    return None


def probe_env(folder):
    # No inherited provider/auth, SSH, proxy, HC, token, config or project
    # environment. The provider commands are metadata-only, in private cwd.
    return {'HOME': str(folder), 'CODEX_HOME': str(folder / 'codex'), 'CLAUDE_CONFIG_DIR': str(folder / 'claude'),
            'XDG_CONFIG_HOME': str(folder / 'config'), 'XDG_DATA_HOME': str(folder / 'data'),
            'XDG_CACHE_HOME': str(folder / 'cache'), 'XDG_STATE_HOME': str(folder / 'state'),
            'TMPDIR': str(folder), 'TEMP': str(folder), 'TMP': str(folder), 'PATH': os.defpath + ':/usr/local/bin:/opt/homebrew/bin',
            'LANG': 'C.UTF-8', 'DO_NOT_TRACK': '1'}


def limited_output():
    # Metadata output is written to private files, not unbounded PIPE memory.
    # A single schema or stream cannot exceed the bounded per-file limit.
    soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
    finite = [value for value in (soft, hard) if value != resource.RLIM_INFINITY]
    limit = min([SCHEMA_BYTES, *finite])
    resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))


def run_metadata(argv, folder, timeout=PROBE_TIMEOUT):
    with tempfile.TemporaryFile(dir=folder) as stdout, tempfile.TemporaryFile(dir=folder) as stderr:
        proc = subprocess.Popen(argv, cwd=folder, env=probe_env(folder), stdin=subprocess.DEVNULL,
                                stdout=stdout, stderr=stderr, start_new_session=True, preexec_fn=limited_output)
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            fail('The provider metadata probe timed out.')
        finally:
            # No stray helper may outlive this private metadata transaction.
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
        if proc.returncode:
            fail('The provider metadata command did not complete.')
        if stdout.tell() > 4096:
            fail('The provider metadata output was not bounded.')
        stdout.seek(0)
        try:
            return stdout.read(4097).decode('utf-8').strip()
        except UnicodeDecodeError as error:
            raise RegistryError('The provider metadata response was invalid.') from error


def native_schema(folder):
    path = folder / 'schema/v2/ThreadStartParams.json'
    try:
        canonical = path.resolve(strict=True)
        if canonical != path or not canonical.is_relative_to(folder):
            return False
        fd = os.open(canonical, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
        with os.fdopen(fd, 'rb') as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                return False
            raw = stream.read(SCHEMA_BYTES + 1)
        if len(raw) > SCHEMA_BYTES:
            return False
        obj = loads(raw)
        choices = obj['definitions']['ApprovalsReviewer']['enum']
        return isinstance(choices, list) and all(isinstance(x, str) for x in choices) and 'auto_review' in choices
    except (OSError, RegistryError, TypeError, KeyError, RuntimeError):
        return False


def metadata_probe(row, receipt):
    try:
        with tempfile.TemporaryDirectory(prefix='agent-metadata-') as directory:
            folder = Path(directory).resolve()
            for name in ('codex','claude','config','data','cache','state','schema'):
                (folder / name).mkdir(mode=0o700)
            deadline = time.monotonic() + PROBE_TIMEOUT
            version = version_banner(row['agent'], run_metadata([receipt['path'], '--version'], folder, min(4, PROBE_TIMEOUT)))
            if version is None:
                fail('The executable did not identify the expected provider.')
            native = False
            if row['agent'] == 'codex':
                # This is local schema generation, never app-server start or
                # a thread. Only a positive concrete enum member proves support.
                try:
                    run_metadata([receipt['path'], 'app-server', 'generate-json-schema', '--out', str(folder / 'schema')], folder, max(.1, deadline-time.monotonic()))
                    native = native_schema(folder)
                except (RegistryError, OSError):
                    native = False
            return {'schema': PROBE_VERSION, 'agent': row['agent'], 'version': version,
                    'fingerprint': receipt['fingerprint'], 'checkedAt': int(time.time() * 1000),
                    'nativeReview': native, 'evidence': 'codex-thread-start-schema:auto_review' if native else None}
    except (OSError, subprocess.SubprocessError) as error:
        raise RegistryError('The provider metadata probe could not be run.') from error


def probe(payload, root=None):
    fields(payload, ('id',))
    key = ident(payload.get('id'))
    data = read_store(root)
    row = normalized_rows(data)[0].get(key)
    if not row or not row['enabled']:
        fail('Choose an enabled installation to probe.')
    receipt = binary(row['agent'], row['executable'])
    if not receipt:
        fail('The installation executable is unavailable.')
    result = metadata_probe(row, receipt)
    with locked(root):
        data = read_store(root)
        fresh = normalized_rows(data)[0].get(key)
        if fresh != row or binary(row['agent'], row['executable']) != receipt:
            fail('The installation changed during the probe. Try again.')
        raw = saved_row(data, 'installations', key, row)
        upsert(data, 'installations', {**raw, 'probe': result})
        # One explicit metadata observation proves this exact binary
        # fingerprint, independent of the account using it.
        for other in normalized_rows(data)[0].values():
            if other['id']==key or other['agent']!=row['agent']:continue
            observed=binary(other['agent'],other['executable'])
            if observed and observed['fingerprint']==receipt['fingerprint']:
                raw=saved_row(data,'installations',other['id'],other)
                upsert(data,'installations',{**raw,'probe':result})
        write_store(data, root)
    return catalog(root)


def approval_argv(payload):
    """Read existing launch policy only; never execute the requested argv."""
    fields(payload, ('argv', 'space', 'role', 'cwd'))
    argv = payload.get('argv')
    if (not isinstance(argv, list) or not 0 < len(argv) <= 256 or
            any(not isinstance(a, str) or len(a)>4096 or '\0' in a for a in argv) or
            sum(len(a.encode('utf-8')) for a in argv) > MAX_REQUEST):
        fail('Invalid managed launch argument list.')
    space = text(payload.get('space'), 128)
    role = payload.get('role')
    if not re.fullmatch(r'[\w.-]{1,128}',space) or role not in ('agent','worker','reviewer','coordinator','feature','assistant'):
        fail('Invalid managed launch scope.')
    cwd = absolute(payload.get('cwd'))
    from . import approvals, settings
    from .base import Fail
    try:
        if settings.agent_key(argv) not in PROVIDERS:
            fail('Choose a supported managed provider.')
        return {'argv': approvals.launch_argv(argv, space, role, cwd)}
    except Fail as error:
        raise RegistryError(str(error)) from error


def dispatch(command, payload=None, root=None):
    payload = {} if payload is None else payload
    if command == 'list':
        fields(payload, ())
        return catalog(root)
    if command == 'resolve':
        fields(payload, ('agent', 'profile', 'installation'))
        return resolve(payload, root)
    if command == 'probe':
        return probe(payload, root)
    if command == 'approval-argv':
        return approval_argv(payload)
    if command.startswith('profile-'):
        from . import agent_profiles
        return agent_profiles.dispatch(command,payload,root)
    if command.startswith('terminal-'):
        from . import terminal_agents,agent_profiles
        if command=='terminal-list':return terminal_agents.dispatch(command,payload,root_path(root))
        # Compatibility writes must not resurrect retired flat IDs or edit a
        # legacy manifest already overlaid by the flat profile manager.
        with locked(root):
            data=read_store(root)
            key=ident(payload.get('id')) if isinstance(payload,dict) else fail('Invalid launcher definition.')
            installs,accounts=normalized_rows(data)
            if key in set(installs)|set(accounts)|set(agent_profiles.read_generic(data))|set(data.get('retiredIds',[])):
                fail('That launcher ID belongs to the flat profile registry or was retired.')
            return terminal_agents.dispatch(command,payload,root_path(root))
    if command not in ('add-installation','add-account','save-installation', 'save-account', 'disable-installation', 'disable-account','remove-installation','remove-account'):
        fail('Unknown agent registry operation.')
    with locked(root):
        data = read_store(root)
        if command in ('add-installation','save-installation','add-account','save-account'):
            from . import terminal_agents
            key=ident(payload.get('id')) if isinstance(payload,dict) else fail('Invalid registry definition.')
            if key in terminal_agents.read(root_path(root)/'programs.json')['programs']:
                fail('That ID belongs to an existing terminal launcher.')
        if command in ('add-installation','save-installation'):
            save_installation(data, payload, command=='add-installation')
        elif command in ('add-account','save-account'):
            save_account(data, payload, command=='add-account')
        elif command.startswith('remove-'):
            remove(data,'installations' if command=='remove-installation' else 'profiles',payload)
        else:
            disable(data, 'installations' if command == 'disable-installation' else 'profiles', payload)
        write_store(data, root)
    return catalog(root)


def cli(args):
    try:
        if not 1 <= len(args) <= 2 or len(args) == 2 and len(args[1].encode()) > MAX_REQUEST:
            fail('Use agent-catalog <operation> [JSON].')
        payload = loads(args[1]) if len(args) == 2 else {}
        print(json.dumps(dispatch(args[0], payload), ensure_ascii=False, allow_nan=False))
        return 0
    except (RegistryError, OSError, TypeError, ValueError) as error:
        # Never echo the supplied payload, unknown registry fields, provider
        # stdout/stderr or credential data to the caller.
        message = str(error) if isinstance(error, RegistryError) else 'The agent registry could not complete the operation.'
        print(json.dumps({'error': message}))
        return 1
