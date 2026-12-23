"""Compose role templates with common instructions, space additions and Tooling."""
import hashlib
import json
import os
import re
import stat
from pathlib import Path
from .base import Fail, HOME
from .settings import ASSISTANT_TEMPLATES, read_settings, TEMPLATES, bare
ROLES=('coordinator','feature','worker','reviewer','planner')

TOOLING_DIRECTORY = ".config/herdr-core/tooling/shepherdr"
DESCRIPTION_LIMIT = 240
COMMON_DEFAULTS = "common-instructions.md"


def guide_description(path):
    """Read the built-in skill's front matter, without adding its body to prompts."""
    if not os.path.isfile(path):
        return ""
    try:
        with open(path, encoding="utf-8") as guide:
            front = re.match(r"\A---[ \t]*\n(.*?)\n---[ \t]*(?:\n|$)", guide.read(4096), re.S)
    except (OSError, UnicodeError):
        return ""
    desc = re.search(r"^description:[ \t]*([^\n]*)(\n(?:[ \t]+[^\n]*\n?)*)?", front[1], re.M) if front else None
    if not desc:
        return ""
    value = desc[1].strip()
    if value in (">", ">-", "|", "|-"):
        value = desc[2] or ""
    else:
        value = value.strip("\"'")
    return " ".join(value.split())[:DESCRIPTION_LIMIT]


def space_layer(cfg, space, s=None):
    by_space = cfg.get("spaces")
    spaces = by_space if isinstance(by_space, dict) else {}
    own = (spaces.get(space) or spaces.get(bare(space))) if space else None
    if not space and s:
        found = [layer for layer in spaces.values()
                 if isinstance(layer, dict) and layer.get("folder") == s.loc["folder"]]
        own = found[0] if len(found) == 1 else None
    return own if isinstance(own, dict) else {}


def space_instructions(role, space, s=None, cfg=None):
    role='coordinator' if role=='assistant' else role
    if role not in ROLES:return ''
    cfg=read_settings() if cfg is None else cfg
    return instruction_text(space_layer(cfg, space, s), role)


def instruction_text(layer, key):
    values = layer.get("instructions") if isinstance(layer, dict) else None
    value = values.get(key) if isinstance(values, dict) else None
    return value.strip() if isinstance(value, str) else ""


def common_context(cfg, space, s=None):
    everywhere = cfg.get("everywhere")
    instructions = everywhere.get("instructions") if isinstance(everywhere, dict) else None
    common = instructions.get("common") if isinstance(instructions, dict) else None
    if not isinstance(common, str):
        try:
            common = Path(HOME, TOOLING_DIRECTORY, COMMON_DEFAULTS).read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            common = ""
    return {
        "common": common.strip(),
        "spaceCommon": instruction_text(space_layer(cfg, space, s), "common"),
    }


def launch_context(role, space, s=None, cfg=None):
    cfg = read_settings() if cfg is None else cfg
    return {**common_context(cfg, space, s), "tooling": tooling_block(role, space, s, cfg)}


def tooling_resolution(role, space, s=None, cfg=None, preview=False):
    """Resolve once for launch and, on request, explain the same ordered choices."""
    role = "coordinator" if role == "assistant" else role
    cfg = read_settings() if cfg is None else cfg
    built_in = os.path.join(HOME, TOOLING_DIRECTORY, "SKILL.md")
    tools, details, origins = {}, [], {}

    def add(name, path, description, origin, roles=None):
        raw_path = path if isinstance(path, str) else ""
        reason = None
        if not isinstance(name, str) or not name.strip() or not isinstance(path, str):
            reason = "Invalid name or path"
        elif roles is not None and (not isinstance(roles, list) or roles and role not in roles):
            reason = "Excluded for this role"
        else:
            path = path.strip()
            if (not path.startswith(("/", "~/")) or not path.lower().endswith(".md")
                    or any(ord(char) < 32 or ord(char) == 127 for char in name + path)):
                reason = "Invalid path"
            else:
                path = os.path.normpath(os.path.join(HOME, path[2:]) if path.startswith("~/") else path)
                if path in tools:
                    reason = "Duplicate normalized path; first entry wins"
        row = {"name": name.strip() if isinstance(name, str) else "", "path": path if not reason else raw_path, "origin": origin, "included": reason is None}
        if preview and reason and reason.startswith("Duplicate"):
            row["_checkPath"] = path
        if reason:
            row["reason"] = reason
            if reason.startswith("Duplicate"):
                row["winner"] = tools[path]["name"]
                row["winnerOrigin"] = origins[path]
        else:
            item = {"name": name.strip(), "path": path}
            if isinstance(description, str) and description.strip():
                item["description"] = " ".join(description.split())[:DESCRIPTION_LIMIT]
            tools[path] = item
            origins[path] = origin
        if preview:
            details.append(row)

    add("Shepherdr", built_in, guide_description(built_in), "built-in")
    for origin, layer in (("everywhere", cfg.get("everywhere")), ("space", space_layer(cfg, space, s))):
        entries = layer.get("tooling") if isinstance(layer, dict) else None
        for entry in entries if isinstance(entries, list) else ():
            if isinstance(entry, dict):
                add(entry.get("name"), entry.get("path"), entry.get("description"), origin, entry.get("roles"))
    rows = "\n".join("- " + json.dumps(row, ensure_ascii=False) for row in tools.values())
    block = (
        "## Tooling\n\n"
        "Use the descriptions to find guides relevant to your work. Read the procedure for your role when it applies. "
        "Follow your role, the resolved settings, exact task or revision and current authorization. "
        "Answer routine questions directly. The files below are on the machine where you run.\n\n"
        + rows
    )
    return block, details


def tooling_block(role, space, s=None, cfg=None):
    return tooling_resolution(role, space, s, cfg)[0]


def guide_status(path):
    """Check a regular file without reading it; retain the configured symlink path."""
    try:
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode):
            return "inaccessible"
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
        os.close(fd)
        return "readable"
    except (FileNotFoundError, NotADirectoryError):
        return "missing"
    except (OSError, ValueError):
        return "inaccessible"


def tooling_preview(role, space, cfg):
    block, rows = tooling_resolution(role, space, cfg=cfg, preview=True)
    # Bound filesystem work even if a hand-edited settings file has many rows.
    names, identities = {}, {}
    for index, row in enumerate(rows):
        checked_path = row.pop("_checkPath", row["path"])
        row["status"] = (guide_status(checked_path) if index < 200 and
                         (row["included"] or row.get("winner")) else "not checked")
        if row["name"] in names:
            row["diagnostic"] = "Same name as " + names[row["name"]]
        elif row["name"]:
            names[row["name"]] = row["path"]
        if row["status"] == "readable":
            try:
                info = os.stat(checked_path)
                identity = (info.st_dev, info.st_ino)
                if identity in identities and identities[identity] != checked_path:
                    row["diagnostic"] = (row.get("diagnostic", "") + "; " if row.get("diagnostic") else "") + "Filesystem alias of " + identities[identity]
                else:
                    identities[identity] = checked_path
            except OSError:
                row["status"] = "inaccessible"
    context = common_context(cfg, space)
    return {"version": 1, "rows": rows, "toolingChars": len(block),
            "commonChars": len(context["common"]), "spaceCommonChars": len(context["spaceCommon"]),
            "nativeDiscovery": "unknown"}


def terminal_tooling(terminal, *, fresh=False):
    labels = terminal.get("labels") or {}
    role = labels.get("herdr.role")
    if role is None and terminal.get("template") in ASSISTANT_TEMPLATES:
        role = "coordinator"
    if role == "worker" and labels.get("herdr.task.kind") == "plan":
        role = "planner"
    if role not in ROLES:
        return ""
    space = labels.get("herdr.task.space") or labels.get("herdr.space") or labels.get("herdr.coordinator.space")
    if fresh:
        context = launch_context(role, space)
        common = append_common("", context)
        return "\n\n".join(part for part in (common.strip(), context["tooling"]) if part)
    return tooling_block(role, space)


def append_section(body, title, text):
    if not text.strip():
        return body
    prefix = body.rstrip()
    return (prefix + "\n\n" if prefix else "") + f"## {title}\n\n{text.strip()}\n"


def append_common(body, context):
    body = append_section(body, "Common instructions", context["common"])
    return append_section(body, "Common instructions for this space", context["spaceCommon"])


def append_instructions(body, extra):
    return append_section(body, "Space-specific instructions", extra or "")


def role_instructions(body, role, space, s=None, cfg=None):
    cfg = read_settings() if cfg is None else cfg
    context = launch_context(role, space, s, cfg)
    body = append_common(body, context)
    body = append_instructions(body, space_instructions(role, space, s, cfg))
    return body.rstrip() + "\n\n" + context["tooling"]


def worker_instructions(s,task,space=None,load=None):
    from .templates import instructions
    instructions=load or instructions
    space=space or task.get('space') or (task.get('queue') or {}).get('space')
    cfg=read_settings()
    body=role_instructions(instructions('worker'),'worker',space,s,cfg)
    reviewer_common = append_common("", common_context(cfg, space, s))
    additions = append_instructions(reviewer_common, space_instructions("reviewer", space, s, cfg))
    if additions:
        suffix=hashlib.sha256(str(space or '').encode()).hexdigest()[:10]
        path=f'{s.path}.{task["id"]}.{suffix}.reviewer.md'
        instructions('reviewer')  # ensure the global file exists, but keep reading it at review time
        os.makedirs(os.path.dirname(path),exist_ok=True)
        tmp=f'{path}.{os.getpid()}.tmp'
        with open(tmp,'w',encoding='utf8') as f:f.write(additions)
        os.replace(tmp,path)
        body=body.replace('~/.config/herdr-core/templates/reviewer.md','~/.config/herdr-core/templates/reviewer.md followed by '+path)
        body+='\n\nFor this task’s reviewer, read '+os.path.join(TEMPLATES,'reviewer.md')+' first, then append the additional instructions from '+path+'. Keep the global file unchanged.\n'
    return body

def cmd_instructions(args):
    role='coordinator' if args.role=='assistant' else args.role
    cfg=read_settings()
    if getattr(args, "tooling_preview", False):
        print(json.dumps(tooling_preview(role, args.space, cfg), ensure_ascii=False))
        return
    if getattr(args, "launch_context", False):
        print(json.dumps(launch_context(role, args.space, cfg=cfg), ensure_ascii=False))
        return
    if getattr(args,'tooling_only',False):
        text=tooling_block(role,args.space,cfg=cfg)
    elif args.extra_only:
        extra=space_instructions(role,args.space,cfg=cfg)
        text=append_instructions('',extra).strip() if extra else ''
    else:
        name='assistant' if role=='coordinator' else role
        try:
            with open(os.path.join(TEMPLATES,name+'.md'),encoding='utf8') as f:body=f.read()
        except OSError as e:raise Fail(str(e))
        body=re.sub(r'^---\r?\n[\s\S]*?\r?\n---\r?\n?','',body,count=1)
        text=role_instructions(body.strip(),role,args.space,cfg=cfg)
    print(json.dumps({'role':role,'space':args.space,'text':text}) if getattr(args,'json',False) else text)
