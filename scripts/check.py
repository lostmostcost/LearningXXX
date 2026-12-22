#!/usr/bin/env python3
"""Check the living project documents: they exist and their local links resolve."""
import pathlib
import re

root = pathlib.Path(__file__).resolve().parents[1]
LIVING = ["AGENTS.md", "README.md", "CHANGELOG.md", "docs/ROADMAP.md", "docs/DEVELOPMENT.md",
          "docs/OPERATIONS.md", "SECURITY.md"]
LINK = re.compile(r"\]\(([^)#\s]+)(?:#[^)]*)?\)")

problems = []
for name in LIVING:
    path = root / name
    if not path.is_file():
        problems.append(f"missing {name}")
        continue
    for target in LINK.findall(path.read_text()):
        if re.match(r"^[a-z]+:", target):
            continue
        if not (path.parent / target).exists():
            problems.append(f"{name}: broken link {target}")

assert not problems, "\n".join(problems)
print(f"PASS: {len(LIVING)} living documents, local links resolve")
