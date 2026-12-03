"""Bounded, lossy evidence for the normal Advice worker. No provider integration."""
from .approval_shell import parse

FIELDS = ('explanation', 'risks', 'uncertainties', 'recommendation')

# A fixed vocabulary, not a best-effort search for secrets in arbitrary text.
# Only statistics and these literal categories are included in the brief's
# request evidence. Paths, URLs, scripts, identifiers and arbitrary values
# are omitted. This is not a restriction on a normal worker's tools.
PROGRAMS = frozenset('git ls cat head tail rg grep find pwd stat wc sort uniq diff cp mv rm mkdir rmdir chmod chown touch tee curl wget ssh scp rsync python python3 node bun npm pip pip3 bash sh zsh make docker kubectl sudo env tar zip unzip echo printf sed awk'.split())
GIT_ACTIONS = frozenset('status diff log show branch switch checkout add commit push pull fetch clone reset restore merge rebase clean stash tag remote'.split())
FLAGS = frozenset('--short --branch --porcelain --stat --dry-run --force --recursive --verbose --quiet --all --no-pager --cached --staged --hard --soft --mixed -r -R -f -n -v -q -a -l -p'.split())
TOOLS = {'Read': 'read file', 'Glob': 'find files', 'Grep': 'search files',
         'Write': 'write file', 'Edit': 'edit file', 'MultiEdit': 'edit files',
         'apply_patch': 'apply patch', 'WebFetch': 'fetch web content',
         'WebSearch': 'search web'}
SHELL = frozenset(('Bash', 'shell', 'shell_command', 'local_shell', 'exec_command',
                   'container.exec', 'functions.exec_command'))


def evidence(req):
    """An intentionally lossy description, sufficient for *general* advice only."""
    tool = req.get('tool_name')
    out = {'operation': 'unknown tool', 'all_private_values_omitted': True}
    if not isinstance(tool, str):
        return out
    if tool not in SHELL:
        out['operation'] = TOOLS.get(tool, 'unknown tool')
        return out
    out['operation'] = 'shell command'
    value = req.get('tool_input')
    command = value.get('command', value.get('cmd')) if isinstance(value, dict) else None
    # Never parse an unbounded script; don't send a misleading partial command.
    if not (isinstance(command, str) and len(command) <= 4096 or
            isinstance(command, list) and len(command) <= 64 and
            all(isinstance(x, str) and len(x) <= 256 for x in command)):
        out['structure_unknown'] = True
        return out
    try:
        parsed = parse(command)
    except (ValueError, TypeError, RecursionError):
        out['structure_unknown'] = True
        return out
    stages = parsed['stages']
    out['structure_unknown'] = not parsed['complete'] or len(stages) > 8
    out['multiple_operations'] = bool(parsed.get('contains_chain'))
    out['stages'] = []
    for stage in stages[:8]:
        argv = stage['argv']
        program = argv[0] if argv and isinstance(argv[0], str) and argv[0] in PROGRAMS else None
        item = {'program': program or 'unknown', 'argument_count': max(0, len(argv)-1)}
        # Only an exact bare executable and allowlisted literals in known positions.
        if program == 'git' and len(argv) > 1 and isinstance(argv[1], str) and argv[1] in GIT_ACTIONS:
            item['git_operation'] = argv[1]
        if program:
            item['possible_flags'] = [x for x in argv[1:] if isinstance(x, str) and x in FLAGS][:8]
        out['stages'].append(item)
    return out
