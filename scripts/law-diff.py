"""Shows which articles changed between two saved texts of the same law:

  python -I -X utf8 scripts/law-diff.py <old.txt> <new.txt> [article ...]

Without articles: the list of changed ones. With them (e.g. 6 40 117): the changed lines too.
Only spacing is ignored, so a new "изм. - ДВ" note alone also counts as a change.
See docs/runbooks/law-changes.md.
"""
import difflib
import re
import sys


def articles(path):
    out, key = {}, "начало"
    for line in open(path, encoding="utf-8"):
        line = re.sub(r"\s+", " ", line).strip(" |-")
        m = re.match(r"(Чл\. \d+[а-я]?\d*|§ \d+[а-я]?)\.", line)
        if m:
            # The numbers of the final provisions repeat; every repetition gets its own name.
            base, n = m.group(1), 1
            key = base
            while key in out:
                n += 1
                key = f"{base} ({n})"
            out[key] = []
        if line and line != ">":
            out.setdefault(key, []).append(line)
    return out


old, new = articles(sys.argv[1]), articles(sys.argv[2])
wanted = {f"Чл. {a}" for a in sys.argv[3:]}
changed = [k for k in new if old.get(k) != new[k] and not k.startswith("§")]
changed_final = {tuple(v) for k, v in new.items() if k.startswith("§")} - {
    tuple(v) for k, v in old.items() if k.startswith("§")
}
if wanted:
    for key in sorted(wanted):
        if key not in new:
            sys.exit(f"{key}: not in the new text")
        print(f"== {key}: {'CHANGED' if key in changed else 'the same'}")
        if key in changed:
            for d in difflib.unified_diff(old.get(key, []), new[key], lineterm="", n=0):
                if not d.startswith(("---", "+++", "@@")):
                    print(d[:700])
else:
    print("changed or new:", ", ".join(changed) or "none")
    print("no longer there:", ", ".join(k for k in old if k not in new and not k.startswith("§")) or "none")
    print("changed or new paragraphs (§) of final provisions:", len(changed_final))
