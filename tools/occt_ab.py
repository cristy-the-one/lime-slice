#!/usr/bin/env python3
"""Pair kernel records from two Open CASCADE builds and report geometry differences.

Each line is one JSON request answered by lime_model_occt::tree when LIME_OCCT_AB
names a file (docs/plan-occt-8.md, section 6). Lines pair by the request hash.
A request with nothing rewritten hashes its raw bytes, and that hash is what an
allowlist entry names. A saved solid, a STEP file, an STL, and a stepPath are
left out. So are an allocated node or last, an edge signature, and the kernel's
edge and face indexes. A request that is still on only one side is named with
its payload, or as a request that does not match. A line may also carry `raw`,
the hash of the bytes as sent; a difference whose two sides share that hash is
still the allowlist's entry.

A difference, and a failing one unless named in the allowlist:

- face count differs
- edge count differs
- volume beyond Fingerprint::matches' tolerance: 1e-6 times the larger of the two
  absolute volumes and 1 (the same floor the Rust check uses)
- a bounding-box coordinate beyond 1e-6 mm
- a refusal on one side and a solid, mesh, or other reply on the other
- any other kind mismatch
- a request present on only one side

A request issued more than once is compared as a multiset of answers. The same
answer any number of times is not a difference: several tests share a short
request such as closing one key. A different triangle count is listed and is
not a failure: 8.0.2 changed the mesher on purpose (docs/plan-occt-8.md D4).
Mesh triangle counts and volumes inside the tolerance above are not listed.

The allowlist (tools/occt_ab-accepted.json) names hashes the owner has accepted.
Each entry needs the difference kind and the upstream reason. This script does not
decide a face, edge, volume, or refusal change on its own.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

VOLUME_REL = 1e-6
BBOX_MM = 1e-6

FAILING_KINDS = (
    "faces",
    "edges",
    "volume",
    "bbox",
    "refusal",
    "kind",
    "only",
)


def load_lines(paths: list[Path]) -> dict[str, list[dict]]:
    """Every answer for a request hash. Repeats stay, so two sides can be compared as a multiset."""
    grouped: dict[str, list[dict]] = defaultdict(list)
    for path in paths:
        text = path.read_text(encoding="utf-8")
        for lineno, line in enumerate(text.splitlines(), 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as err:
                raise SystemExit(f"{path}:{lineno}: not a JSON line: {err}") from err
            digest = row.get("hash")
            if not isinstance(digest, str) or not digest:
                raise SystemExit(f"{path}:{lineno}: a line needs a hash")
            grouped[digest].append(row)
    return grouped


def comparable(row: dict) -> str:
    kept = {
        key: row.get(key)
        for key in ("kind", "faces", "edges", "volume", "bbox", "triangles", "text")
    }
    return json.dumps(kept, sort_keys=True, separators=(",", ":"))


def volume_differs(left: float, right: float) -> bool:
    tolerance = VOLUME_REL * max(abs(left), abs(right), 1.0)
    return abs(left - right) > tolerance


def bbox_differs(left: list, right: list) -> bool:
    if len(left) != 6 or len(right) != 6:
        return True
    return any(abs(float(a) - float(b)) > BBOX_MM for a, b in zip(left, right))


def differences(left: dict, right: dict) -> list[dict]:
    found: list[dict] = []
    lk, rk = left.get("kind"), right.get("kind")
    if lk != rk:
        if "refusal" in (lk, rk):
            found.append(item("refusal", left, right, f"{lk} vs {rk}"))
        else:
            found.append(item("kind", left, right, f"{lk} vs {rk}"))
        return found
    if lk == "solid":
        if left.get("faces") != right.get("faces"):
            found.append(item("faces", left, right, f"{left.get('faces')} vs {right.get('faces')}"))
        if left.get("edges") != right.get("edges"):
            found.append(item("edges", left, right, f"{left.get('edges')} vs {right.get('edges')}"))
        lv, rv = left.get("volume"), right.get("volume")
        if isinstance(lv, (int, float)) and isinstance(rv, (int, float)) and volume_differs(float(lv), float(rv)):
            found.append(item("volume", left, right, f"{lv} vs {rv}"))
        lb, rb = left.get("bbox"), right.get("bbox")
        if lb is None and rb is None:
            pass
        elif not isinstance(lb, list) or not isinstance(rb, list) or bbox_differs(lb, rb):
            found.append(item("bbox", left, right, f"{lb} vs {rb}"))
        lt, rt = left.get("triangles"), right.get("triangles")
        if lt != rt and (lt is not None or rt is not None):
            found.append(item("triangles", left, right, f"{lt} vs {rt}"))
    elif lk == "mesh":
        if left.get("triangles") != right.get("triangles"):
            found.append(item("triangles", left, right, f"{left.get('triangles')} vs {right.get('triangles')}"))
    elif lk == "refusal":
        if left.get("text") != right.get("text"):
            found.append(item("refusal", left, right, f"{left.get('text')!r} vs {right.get('text')!r}"))
    return found


def item(kind: str, left: dict, right: dict, detail: str) -> dict:
    return {
        "kind": kind,
        "hash": left.get("hash") or right.get("hash"),
        "call": left.get("call") or right.get("call"),
        "key": left.get("key") or right.get("key"),
        "detail": detail,
        "failing": kind in FAILING_KINDS,
    }


def load_allow(path: Path | None) -> dict[tuple[str, str], str]:
    if path is None:
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    accepted = data.get("accepted", [])
    if not isinstance(accepted, list):
        raise SystemExit(f"{path}: accepted must be a list")
    out: dict[tuple[str, str], str] = {}
    for entry in accepted:
        if not isinstance(entry, dict):
            raise SystemExit(f"{path}: each accepted entry is an object")
        digest = entry.get("hash")
        kind = entry.get("kind")
        reason = entry.get("reason")
        if not isinstance(digest, str) or not digest:
            raise SystemExit(f"{path}: an accepted entry needs a hash")
        if kind not in FAILING_KINDS:
            raise SystemExit(f"{path}: kind {kind!r} is not a failing difference")
        if not isinstance(reason, str) or not reason.strip():
            raise SystemExit(f"{path}: an accepted entry needs its upstream reason")
        out[(digest, kind)] = reason.strip()
    return out


def compare_hash(left_rows: list[dict], right_rows: list[dict]) -> list[dict]:
    """Answers that match drop out. What is left is paired one to one and compared."""
    pending = list(right_rows)
    unmatched_left: list[dict] = []
    for row in left_rows:
        comp = comparable(row)
        match = next((i for i, other in enumerate(pending) if comparable(other) == comp), None)
        if match is None:
            unmatched_left.append(row)
        else:
            del pending[match]
    found: list[dict] = []
    for left, right in zip(unmatched_left, pending):
        paired = differences(left, right)
        raw_left = left.get("raw")
        raw_right = right.get("raw")
        if isinstance(raw_left, str) and raw_left == raw_right:
            for diff in paired:
                diff["raw"] = raw_left
        found.extend(paired)
    extra_left = unmatched_left[len(pending):]
    extra_right = pending[len(unmatched_left):]
    found.extend(only_item("left", row) for row in extra_left)
    found.extend(only_item("right", row) for row in extra_right)
    return found


def only_item(side: str, row: dict) -> dict:
    payload = row.get("payload")
    if isinstance(payload, str) and payload:
        detail = f"only on {side}: its {payload} bytes do not match"
    else:
        detail = f"only on {side}: the request does not match"
    return {
        "kind": "only",
        "hash": row.get("hash"),
        "call": row.get("call"),
        "key": row.get("key"),
        "detail": detail,
        "failing": True,
    }


def accepted_reason(diff: dict, allow: dict[tuple[str, str], str]) -> str | None:
    """The allowlist names the raw request when both sides sent the same bytes."""
    reason = allow.get((diff["hash"], diff["kind"]))
    raw = diff.get("raw")
    if reason is None and isinstance(raw, str):
        reason = allow.get((raw, diff["kind"]))
    return reason


def summarize(found: list[dict], allow: dict[tuple[str, str], str]) -> tuple[list[dict], list[dict]]:
    unexplained: list[dict] = []
    accepted: list[dict] = []
    for diff in found:
        reason = accepted_reason(diff, allow)
        if diff["failing"] and reason is None:
            unexplained.append(diff)
        elif diff["failing"] and reason is not None:
            noted = dict(diff)
            noted["reason"] = reason
            accepted.append(noted)
    return unexplained, accepted


def only_breakdown(rows: dict[str, list[dict]], other: dict[str, list[dict]]) -> tuple[int, str]:
    counts: dict[str, int] = defaultdict(int)
    total = 0
    for digest, group in rows.items():
        if digest in other:
            continue
        for row in group:
            total += 1
            payload = row.get("payload")
            name = payload if isinstance(payload, str) and payload else "request"
            counts[name] += 1
    if not counts:
        return total, ""
    parts = ", ".join(f"{name} {counts[name]}" for name in sorted(counts))
    return total, parts


def report(
    left_n: int,
    right_n: int,
    paired: int,
    found: list[dict],
    unexplained: list[dict],
    accepted: list[dict],
    paired_lines: tuple[int, int],
    only_lines: tuple[str, str],
) -> None:
    by_kind: dict[str, int] = defaultdict(int)
    for diff in found:
        by_kind[diff["kind"]] += 1
    print(f"requests compared: {paired}")
    print(f"lines read: left {left_n}, right {right_n}")
    print(f"lines paired: left {paired_lines[0]}, right {paired_lines[1]}")
    print(f"lines only on one side: left {only_lines[0]}, right {only_lines[1]}")
    if by_kind:
        kinds = ", ".join(f"{kind} {by_kind[kind]}" for kind in sorted(by_kind))
        print(f"differences by kind: {kinds}")
    else:
        print("differences by kind: none")
    print(f"unexplained failing differences: {len(unexplained)}")
    print(f"accepted failing differences: {len(accepted)}")
    listed = [diff for diff in found if diff["kind"] == "triangles"]
    print(f"triangle-count differences (listed, not a failure): {len(listed)}")
    for diff in unexplained + accepted + listed:
        where = diff.get("key") or ""
        call = diff.get("call") or ""
        mark = "FAIL" if diff in unexplained or (diff["failing"] and diff not in accepted) else "note"
        if diff in accepted:
            mark = "accepted"
        if diff["kind"] == "triangles":
            mark = "listed"
        reason = f" — {diff['reason']}" if diff.get("reason") else ""
        print(f"  {mark} {diff['kind']} {call} {where} {diff['hash'][:12]} {diff['detail']}{reason}")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--left", action="append", type=Path, default=None, help="7.9.2 record, repeatable")
    parser.add_argument("--right", action="append", type=Path, default=None, help="8.0.2 record, repeatable")
    parser.add_argument("--accept", type=Path, default=None, help="allowlist JSON")
    parser.add_argument("--self-test", action="store_true", help="check the difference rules on built-in lines and exit")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    if not args.left or not args.right:
        parser.error("--left and --right are required unless --self-test")
    left = load_lines(args.left)
    right = load_lines(args.right)
    allow = load_allow(args.accept)
    found: list[dict] = []
    paired = 0
    for digest, rows in left.items():
        other = right.get(digest)
        if other is None:
            found.extend(only_item("left", row) for row in rows)
            continue
        paired += 1
        found.extend(compare_hash(rows, other))
    for digest, rows in right.items():
        if digest not in left:
            found.extend(only_item("right", row) for row in rows)
    unexplained, accepted_rows = summarize(found, allow)
    left_n = sum(1 for path in args.left for line in path.read_text(encoding="utf-8").splitlines() if line.strip())
    right_n = sum(1 for path in args.right for line in path.read_text(encoding="utf-8").splitlines() if line.strip())
    paired_left = sum(len(rows) for digest, rows in left.items() if digest in right)
    paired_right = sum(len(rows) for digest, rows in right.items() if digest in left)
    only_left_n, only_left_parts = only_breakdown(left, right)
    only_right_n, only_right_parts = only_breakdown(right, left)
    only_left = f"{only_left_n} ({only_left_parts})" if only_left_parts else str(only_left_n)
    only_right = f"{only_right_n} ({only_right_parts})" if only_right_parts else str(only_right_n)
    report(
        left_n,
        right_n,
        paired,
        found,
        unexplained,
        accepted_rows,
        (paired_left, paired_right),
        (only_left, only_right),
    )
    return 1 if unexplained else 0


def self_test() -> int:
    import tempfile

    solid = {
        "hash": "a" * 64,
        "call": "open",
        "key": "box",
        "kind": "solid",
        "faces": 6,
        "edges": 12,
        "volume": 1000.0,
        "bbox": [0, 0, 0, 10, 10, 10],
        "triangles": 12,
    }
    cases = [
        ("same solid", solid, solid, 0, set()),
        ("volume inside 1e-6", solid, {**solid, "volume": 1000.0 + 1e-6 * 1000.0}, 0, set()),
        ("volume outside 1e-6", solid, {**solid, "volume": 1421.6}, 1, {"volume"}),
        ("faces", solid, {**solid, "faces": 7}, 1, {"faces"}),
        ("edges", solid, {**solid, "edges": 13}, 1, {"edges"}),
        ("bbox", solid, {**solid, "bbox": [0, 0, 0, 10, 10, 10.000002]}, 1, {"bbox"}),
        ("triangles listed", solid, {**solid, "triangles": 40}, 0, set()),
        (
            "refusal vs solid",
            solid,
            {"hash": solid["hash"], "call": "open", "kind": "refusal", "text": "no"},
            1,
            {"refusal"},
        ),
    ]
    failed = 0
    for name, left, right, expect, kinds in cases:
        with tempfile.TemporaryDirectory() as tmp:
            left_path = Path(tmp) / "l.jsonl"
            right_path = Path(tmp) / "r.jsonl"
            left_path.write_text(json.dumps(left) + "\n", encoding="utf-8")
            right_path.write_text(json.dumps(right) + "\n", encoding="utf-8")
            code = main(["--left", str(left_path), "--right", str(right_path)])
            got = load_lines([left_path])
            diffs = compare_hash(got[solid["hash"]], load_lines([right_path])[solid["hash"]])
            got_kinds = {diff["kind"] for diff in diffs if diff["failing"]}
            if code != expect or got_kinds != kinds:
                print(f"self-test {name}: exit {code} expected {expect}, kinds {got_kinds} expected {kinds}", file=sys.stderr)
                failed += 1
    only_left = {"hash": "b" * 64, "kind": "other", "call": "close"}
    with tempfile.TemporaryDirectory() as tmp:
        left_path = Path(tmp) / "l.jsonl"
        right_path = Path(tmp) / "r.jsonl"
        left_path.write_text(json.dumps(only_left) + "\n", encoding="utf-8")
        right_path.write_text("", encoding="utf-8")
        code = main(["--left", str(left_path), "--right", str(right_path)])
        if code != 1:
            print(f"self-test only-on-left: exit {code}", file=sys.stderr)
            failed += 1
    allow = {"accepted": [{"hash": "a" * 64, "kind": "volume", "reason": "upstream example"}]}
    with tempfile.TemporaryDirectory() as tmp:
        left_path = Path(tmp) / "l.jsonl"
        right_path = Path(tmp) / "r.jsonl"
        accept = Path(tmp) / "ok.json"
        left_path.write_text(json.dumps(solid) + "\n", encoding="utf-8")
        right_path.write_text(json.dumps({**solid, "volume": 1.0}) + "\n", encoding="utf-8")
        accept.write_text(json.dumps(allow), encoding="utf-8")
        code = main(["--left", str(left_path), "--right", str(right_path), "--accept", str(accept)])
        if code != 0:
            print(f"self-test allowlist: exit {code}", file=sys.stderr)
            failed += 1
    repeated = solid
    with tempfile.TemporaryDirectory() as tmp:
        left_path = Path(tmp) / "l.jsonl"
        right_path = Path(tmp) / "r.jsonl"
        left_path.write_text(json.dumps(repeated) + "\n" + json.dumps({**repeated, "volume": 1.0}) + "\n", encoding="utf-8")
        right_path.write_text(json.dumps({**repeated, "volume": 1.0}) + "\n" + json.dumps(repeated) + "\n", encoding="utf-8")
        code = main(["--left", str(left_path), "--right", str(right_path)])
        if code != 0:
            print(f"self-test repeated answers: exit {code}", file=sys.stderr)
            failed += 1
    with tempfile.TemporaryDirectory() as tmp:
        left_path = Path(tmp) / "l.jsonl"
        right_path = Path(tmp) / "r.jsonl"
        left_path.write_text(json.dumps(repeated) + "\n" + json.dumps(repeated) + "\n", encoding="utf-8")
        right_path.write_text(json.dumps(repeated) + "\n" + json.dumps({**repeated, "volume": 1.0}) + "\n", encoding="utf-8")
        code = main(["--left", str(left_path), "--right", str(right_path)])
        if code != 1:
            print(f"self-test repeated volume: exit {code}", file=sys.stderr)
            failed += 1
    brep_only = only_item("left", {"hash": "c" * 64, "kind": "solid", "call": "open", "payload": "brep"})
    if "its brep bytes do not match" not in brep_only["detail"]:
        print(f"self-test payload reason: {brep_only['detail']}", file=sys.stderr)
        failed += 1
    plain_only = only_item("right", {"hash": "d" * 64, "kind": "other", "call": "close"})
    if plain_only["detail"] != "only on right: the request does not match":
        print(f"self-test request reason: {plain_only['detail']}", file=sys.stderr)
        failed += 1
    # A difference of one request that both sides sent byte for byte is still the
    # allowlist's entry when the pairing hash had to look past something else.
    shared = "e" * 64
    canonical = "f" * 64
    kept = {**solid, "hash": canonical, "raw": shared, "volume": 16150.3}
    moved = {**solid, "hash": canonical, "raw": shared, "volume": 16150.2}
    fresh = {**solid, "hash": canonical, "raw": "9" * 64, "volume": 10.0}
    allow_raw = {"accepted": [{"hash": shared, "kind": "volume", "reason": "the same lettering on both kernels"}]}
    with tempfile.TemporaryDirectory() as tmp:
        left_path = Path(tmp) / "l.jsonl"
        right_path = Path(tmp) / "r.jsonl"
        accept = Path(tmp) / "ok.json"
        left_path.write_text(json.dumps(kept) + "\n" + json.dumps(fresh) + "\n", encoding="utf-8")
        right_path.write_text(
            json.dumps(moved) + "\n" + json.dumps({**fresh, "raw": "8" * 64, "volume": 11.0}) + "\n",
            encoding="utf-8",
        )
        accept.write_text(json.dumps(allow_raw), encoding="utf-8")
        code = main(["--left", str(left_path), "--right", str(right_path), "--accept", str(accept)])
        if code != 1:
            print(f"self-test raw allowlist: exit {code}", file=sys.stderr)
            failed += 1
    if failed:
        print(f"self-test: {failed} failed", file=sys.stderr)
        return 1
    print("self-test: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
