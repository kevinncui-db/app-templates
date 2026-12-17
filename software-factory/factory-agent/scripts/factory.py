#!/usr/bin/env python3
"""Deterministic helper for the Software Factory agent.

The foreman agent decides *what* to build and *whether it is good*. This script does every
bookkeeping step the same way each time: claiming issues, moving GitHub labels, writing run
records to the factory's Unity Catalog volume, opening pull requests, and collecting review
feedback. It uses only the Python standard library plus the `gh`, `git`, and `databricks` CLIs,
which are preinstalled on Databricks Sandbox hosts. In a sandbox, `git` and `gh` authenticate with
the run owner's linked Git credential (Settings > Linked accounts), so no token passes through here.

Layout under FACTORY_HOME (a Unity Catalog volume path, mounted in the sandbox):

    config.json                    repo, base branch, check command, review rounds
    runs/<run_id>.json             one record per issue the factory works on
    runs/<run_id>/<artifact>.md    plan, checks, review, pull request body
    learning/learned.md            rules a person approved; every implementer reads them
    learning/proposals/<id>.json   rules the factory proposes from review comments
    learning/state.json            watermark for review-comment collection

Every command prints one JSON object on stdout so the agent can parse the result.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

INTAKE_LABEL = "factory"
STATE_LABELS = {
    "working": "factory:working",
    "pr_open": "factory:pr-open",
    "needs_human": "factory:needs-human",
    "done": "factory:done",
}
LABEL_COLORS = {
    INTAKE_LABEL: ("FF3621", "Ask the Software Factory to build this"),
    "factory:working": ("1B3139", "The factory is working on this issue"),
    "factory:pr-open": ("0E8A16", "The factory opened a pull request for review"),
    "factory:needs-human": ("FBCA04", "The factory stopped and needs a person"),
    "factory:done": ("C5DEF5", "The factory's pull request was merged"),
}
TERMINAL_STATUSES = {"merged", "closed", "failed"}
# Hidden tag on every comment the factory posts. The factory acts as its owner's GitHub account,
# so the tag, not the author, tells the factory's comments apart from the owner's own reviews.
FACTORY_MARKER = "<!-- software-factory -->"
MAX_SLUG_LENGTH = 40


# ---------------------------------------------------------------------------
# Functional core: pure functions, no I/O.
# ---------------------------------------------------------------------------


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:MAX_SLUG_LENGTH].rstrip("-") or "change"


def branch_name(issue_number: int, title: str) -> str:
    return f"factory/issue-{issue_number}-{slugify(title)}"


def is_claimable(issue: dict[str, Any]) -> bool:
    if "pull_request" in issue or issue.get("state") != "open":
        return False
    labels = {label["name"] for label in issue.get("labels", [])}
    return INTAKE_LABEL in labels and not labels & set(STATE_LABELS.values())


def pick_next_issue(issues: list[dict[str, Any]]) -> dict[str, Any] | None:
    claimable = [issue for issue in issues if is_claimable(issue)]
    return min(claimable, key=lambda issue: issue["created_at"], default=None)


def new_run(issue: dict[str, Any], repo: str, session_id: str | None, session_url: str | None, now: str) -> dict[str, Any]:
    return {
        "run_id": f"{now[:10]}-issue-{issue['number']}-{uuid.uuid4().hex[:6]}",
        "repo": repo,
        "issue_number": issue["number"],
        "issue_title": issue["title"],
        "issue_url": issue["html_url"],
        "requested_by": issue.get("user", {}).get("login"),
        "branch": branch_name(issue["number"], issue["title"]),
        "status": "working",
        "session_id": session_id,
        "session_url": session_url,
        "pr_number": None,
        "pr_url": None,
        "review_rounds": 0,
        "review_verdict": None,
        "checks_passed": None,
        "cost_usd": None,
        "learned_rules_applied": 0,
        "started_at": now,
        "updated_at": now,
        "finished_at": None,
        "events": [{"at": now, "status": "working", "note": "Claimed issue"}],
    }


def apply_event(run: dict[str, Any], status: str | None, note: str | None, fields: dict[str, Any], now: str) -> dict[str, Any]:
    updated = {**run, **fields, "updated_at": now}
    if status:
        updated["status"] = status
        if status in TERMINAL_STATUSES:
            updated["finished_at"] = now
    if status or note:
        updated["events"] = [*run.get("events", []), {"at": now, "status": updated["status"], "note": note or ""}]
    return updated


def parse_field(raw: str) -> tuple[str, Any]:
    key, sep, value = raw.partition("=")
    if not sep:
        raise ValueError(f"expected key=value, got {raw!r}")
    try:
        return key, json.loads(value)
    except json.JSONDecodeError:
        return key, value


def pr_outcome(pr: dict[str, Any]) -> str | None:
    if pr.get("merged_at"):
        return "merged"
    if pr.get("state") == "closed":
        return "closed"
    return None


def human_feedback(comments: list[dict[str, Any]], pr: dict[str, Any]) -> list[dict[str, Any]]:
    """Review comments a person left on a factory pull request, oldest first."""
    feedback = []
    for comment in comments:
        author = (comment.get("user") or {}).get("login", "")
        body = (comment.get("body") or "").strip()
        if not body or FACTORY_MARKER in body or author.endswith("[bot]"):
            continue
        feedback.append(
            {
                "pr_number": pr["number"],
                "pr_title": pr["title"],
                "pr_outcome": pr_outcome(pr) or "open",
                "author": author,
                "path": comment.get("path"),
                "body": body,
                "url": comment.get("html_url"),
                "created_at": comment.get("created_at") or comment.get("submitted_at"),
            }
        )
    return sorted(feedback, key=lambda item: item["created_at"] or "")


def render_pr_body(run: dict[str, Any], summary: str, artifacts: dict[str, str]) -> str:
    sections = [
        summary.strip(),
        f"Closes #{run['issue_number']}",
        "## How the factory built this",
        "\n".join(
            [
                f"- Plan, implementation, and checks ran in a Databricks Sandbox ([Omnigent session]({run['session_url']}))."
                if run.get("session_url")
                else "- Plan, implementation, and checks ran in a Databricks Sandbox.",
                f"- Checks: {'passed' if run.get('checks_passed') else 'did not pass, see below'}.",
                f"- Cross-vendor review: {run.get('review_verdict') or 'not run'} after {run.get('review_rounds', 0)} round(s).",
                f"- Learned rules applied: {run.get('learned_rules_applied', 0)}.",
            ]
        ),
    ]
    for title, key in [("Plan", "plan"), ("Checks", "checks"), ("Review", "review")]:
        if artifacts.get(key):
            sections.append(f"<details><summary>{title}</summary>\n\n{artifacts[key].strip()}\n\n</details>")
    sections.append("A person reviews and merges this pull request. The factory never merges.")
    return "\n\n".join(sections) + f"\n\n{FACTORY_MARKER}\n"


def numbered_rules(learned_markdown: str) -> list[str]:
    return [line[2:].strip() for line in learned_markdown.splitlines() if line.startswith("- ")]


# ---------------------------------------------------------------------------
# Imperative shell: CLIs, files, and GitHub.
# ---------------------------------------------------------------------------


class FactoryError(RuntimeError):
    pass


def run_cli(args: list[str], stdin: str | None = None) -> str:
    result = subprocess.run(args, input=stdin, capture_output=True, text=True)
    if result.returncode != 0:
        raise FactoryError(f"{' '.join(args[:3])} failed: {result.stderr.strip() or result.stdout.strip()}")
    return result.stdout


def gh_api(path: str, method: str = "GET", body: dict[str, Any] | None = None, paginate: bool = False) -> Any:
    args = ["gh", "api", path, "--method", method]
    if paginate:
        args += ["--paginate", "--slurp"]
    output = run_cli(args + (["--input", "-"] if body is not None else []), json.dumps(body) if body is not None else None)
    if not output.strip():
        return None
    parsed = json.loads(output)
    return [item for page in parsed for item in page] if paginate else parsed


class Store:
    """JSON and Markdown files under FACTORY_HOME."""

    def __init__(self, home: Path):
        self.home = home

    def path(self, *parts: str) -> Path:
        return self.home.joinpath(*parts)

    def read_json(self, *parts: str, default: Any = None) -> Any:
        path = self.path(*parts)
        return json.loads(path.read_text()) if path.exists() else default

    def write_json(self, value: Any, *parts: str) -> None:
        self.write_text(json.dumps(value, indent=2) + "\n", *parts)

    def read_text(self, *parts: str) -> str:
        path = self.path(*parts)
        return path.read_text() if path.exists() else ""

    def write_text(self, value: str, *parts: str) -> None:
        path = self.path(*parts)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value)

    def runs(self) -> list[dict[str, Any]]:
        runs_dir = self.path("runs")
        if not runs_dir.exists():
            return []
        return [json.loads(path.read_text()) for path in sorted(runs_dir.glob("*.json"))]

    def save_run(self, run: dict[str, Any]) -> None:
        self.write_json(run, "runs", f"{run['run_id']}.json")


def load_config(store: Store) -> dict[str, Any]:
    config = store.read_json("config.json")
    if not config:
        raise FactoryError(f"missing {store.path('config.json')}; run setup/setup_factory.py first")
    return {"base_branch": "main", "max_review_rounds": 2, **config}


LINK_CREDENTIAL_HINT = (
    "gh could not authenticate. Link a fine-grained GitHub token with Contents, Issues, and Pull requests "
    "read/write access in your Databricks workspace under Settings > Linked accounts, then rerun."
)


def ensure_labels(repo: str) -> list[str]:
    existing = {label["name"] for label in gh_api(f"repos/{repo}/labels?per_page=100", paginate=True)}
    created = []
    for name, (color, description) in LABEL_COLORS.items():
        if name not in existing:
            gh_api(f"repos/{repo}/labels", "POST", {"name": name, "color": color, "description": description})
            created.append(name)
    return created


def set_state_label(repo: str, issue_number: int, state: str | None) -> None:
    for name in STATE_LABELS.values():
        subprocess.run(["gh", "api", f"repos/{repo}/issues/{issue_number}/labels/{name}", "--method", "DELETE"], capture_output=True)
    if state:
        gh_api(f"repos/{repo}/issues/{issue_number}/labels", "POST", {"labels": [STATE_LABELS[state]]})


def comment(repo: str, issue_number: int, body: str) -> None:
    gh_api(f"repos/{repo}/issues/{issue_number}/comments", "POST", {"body": f"{body}\n\n{FACTORY_MARKER}"})


def prepare_scratch_dir(run_id: str) -> Path:
    """Per-run scratch space inside the checkout (where agent file tools may write), hidden from git."""
    exclude = Path(".git", "info", "exclude")
    if exclude.parent.exists() and ".factory/" not in exclude.read_text(errors="ignore").split():
        with exclude.open("a") as handle:
            handle.write("\n.factory/\n")
    scratch = Path(".factory", run_id).resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    return scratch


def find_run(store: Store, run_id: str) -> dict[str, Any]:
    run = store.read_json("runs", f"{run_id}.json")
    if not run:
        raise FactoryError(f"unknown run {run_id}")
    return run


def session_cost(session_id: str) -> float | None:
    """Total model cost of the session and its sub-agents, as priced by Omnigent."""
    try:
        costs = json.loads(run_cli(["databricks", "api", "get", f"/api/2.0/omnigent/v1/sessions/{session_id}/agent_costs"]))
    except (FactoryError, json.JSONDecodeError):
        return None
    for entry in costs.get("data", []):
        if entry.get("id") == session_id:
            return entry.get("cost_usd") or entry.get("estimated_cost_usd")
    return None


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------


def cmd_preflight(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    config = load_config(store)
    try:
        login = gh_api("user")["login"]
    except FactoryError as error:
        raise FactoryError(f"{LINK_CREDENTIAL_HINT} ({error})") from None
    created = ensure_labels(config["repo"])
    rules = numbered_rules(store.read_text("learning", "learned.md"))
    return {"ok": True, "repo": config["repo"], "github_login": login, "labels_created": created, "learned_rules": len(rules), "config": config}


def cmd_claim(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    config = load_config(store)
    repo = config["repo"]
    issues = gh_api(f"repos/{repo}/issues?state=open&labels={INTAKE_LABEL}&per_page=100", paginate=True)
    issue = pick_next_issue(issues)
    if issue is None:
        return {"run": None, "reason": "no open issues labeled 'factory' without a state label"}
    run = new_run(issue, repo, args.session_id, args.session_url, utc_now())
    set_state_label(repo, issue["number"], "working")
    where = f" in [this Omnigent session]({args.session_url})" if args.session_url else ""
    comment(repo, issue["number"], f"The Software Factory picked this up{where}. It will open a pull request for review. Run `{run['run_id']}`.")
    rules = store.read_text("learning", "learned.md")
    run["learned_rules_applied"] = len(numbered_rules(rules))
    store.save_run(run)
    scratch = prepare_scratch_dir(run["run_id"])
    return {"run": run, "scratch_dir": str(scratch), "issue_body": issue.get("body") or "", "learned_rules": rules, "check_command": config.get("check_command"), "base_branch": config["base_branch"]}


def cmd_update(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    run = find_run(store, args.run_id)
    fields = dict(parse_field(raw) for raw in args.field or [])
    for raw in args.artifact or []:
        name, _, source = raw.partition("=")
        store.write_text(Path(source).read_text(), "runs", run["run_id"], f"{name}.md")
    run = apply_event(run, args.status, args.note, fields, utc_now())
    store.save_run(run)
    return {"run": run}


def cmd_open_pr(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    config = load_config(store)
    run = find_run(store, args.run_id)
    if args.session_id or run.get("session_id"):
        run["cost_usd"] = session_cost(args.session_id or run["session_id"])
    artifacts = {name: store.read_text("runs", run["run_id"], f"{name}.md") for name in ("plan", "checks", "review")}
    body = render_pr_body(run, Path(args.summary_file).read_text(), artifacts)
    store.write_text(body, "runs", run["run_id"], "pr-body.md")
    # Push the branch by name: the implementer commits in its own worktree, which shares refs with this checkout.
    run_cli(["git", "push", "origin", f"refs/heads/{run['branch']}:refs/heads/{run['branch']}"])
    pr = gh_api(
        f"repos/{config['repo']}/pulls",
        "POST",
        {"title": args.title, "head": run["branch"], "base": config["base_branch"], "body": body, "draft": args.draft},
    )
    gh_api(f"repos/{config['repo']}/issues/{pr['number']}/labels", "POST", {"labels": [INTAKE_LABEL]})
    status = "needs_human" if args.draft else "pr_open"
    set_state_label(config["repo"], run["issue_number"], status)
    note = "Opened a draft pull request; review found blocking issues" if args.draft else "Opened pull request"
    run = apply_event(run, status, note, {"pr_number": pr["number"], "pr_url": pr["html_url"]}, utc_now())
    store.save_run(run)
    return {"run": run, "pr_url": pr["html_url"]}


def cmd_fail(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    config = load_config(store)
    run = find_run(store, args.run_id)
    set_state_label(config["repo"], run["issue_number"], "needs_human")
    comment(config["repo"], run["issue_number"], f"The Software Factory stopped and needs a person: {args.reason}")
    run = apply_event(run, "needs_human", args.reason, {}, utc_now())
    store.save_run(run)
    return {"run": run}


def cmd_reconcile(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    """Close out runs whose pull requests were merged or closed since the last fire."""
    config = load_config(store)
    changed = []
    for run in store.runs():
        if run["status"] in TERMINAL_STATUSES or not run.get("pr_number"):
            continue
        outcome = pr_outcome(gh_api(f"repos/{config['repo']}/pulls/{run['pr_number']}"))
        if outcome is None:
            continue
        set_state_label(config["repo"], run["issue_number"], "done" if outcome == "merged" else None)
        run = apply_event(run, outcome, f"Pull request {outcome}", {}, utc_now())
        store.save_run(run)
        changed.append({"run_id": run["run_id"], "status": outcome})
    return {"changed": changed}


def cmd_learn_collect(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    """Human review comments on factory pull requests since the last collection."""
    config = load_config(store)
    state = store.read_json("learning", "state.json", default={})
    since = state.get("collected_until", "1970-01-01T00:00:00+00:00")
    feedback = []
    for run in store.runs():
        if not run.get("pr_number"):
            continue
        pr = gh_api(f"repos/{config['repo']}/pulls/{run['pr_number']}")
        comments = (
            gh_api(f"repos/{config['repo']}/pulls/{pr['number']}/comments?per_page=100", paginate=True)
            + gh_api(f"repos/{config['repo']}/issues/{pr['number']}/comments?per_page=100", paginate=True)
            + gh_api(f"repos/{config['repo']}/pulls/{pr['number']}/reviews?per_page=100", paginate=True)
        )
        feedback += [item for item in human_feedback(comments, pr) if (item["created_at"] or "") > since]
    store.write_json({**state, "collected_until": utc_now()}, "learning", "state.json")
    pending = [p for p in proposals(store) if p["status"] == "pending"]
    return {"since": since, "feedback": feedback, "current_rules": numbered_rules(store.read_text("learning", "learned.md")), "pending_proposals": pending}


def proposals(store: Store) -> list[dict[str, Any]]:
    folder = store.path("learning", "proposals")
    return [json.loads(path.read_text()) for path in sorted(folder.glob("*.json"))] if folder.exists() else []


def cmd_learn_propose(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    now = utc_now()
    proposal = {
        "id": f"rule-{now[:10]}-{uuid.uuid4().hex[:6]}",
        "rule": args.rule.strip(),
        "rationale": args.rationale.strip(),
        "evidence": args.evidence or [],
        "status": "pending",
        "proposed_at": now,
        "decided_by": None,
        "decided_at": None,
    }
    store.write_json(proposal, "learning", "proposals", f"{proposal['id']}.json")
    return {"proposal": proposal}


def cmd_status(store: Store, args: argparse.Namespace) -> dict[str, Any]:
    runs = store.runs()
    by_status: dict[str, int] = {}
    for run in runs:
        by_status[run["status"]] = by_status.get(run["status"], 0) + 1
    return {"runs": len(runs), "by_status": by_status, "pending_proposals": sum(p["status"] == "pending" for p in proposals(store))}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="factory.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--home", default=os.environ.get("FACTORY_HOME"), help="factory volume path (default: $FACTORY_HOME)")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("preflight", help="check GitHub access through the linked Git credential and create labels")

    claim = sub.add_parser("claim", help="claim the oldest unclaimed 'factory' issue")
    claim.add_argument("--session-id")
    claim.add_argument("--session-url")

    update = sub.add_parser("update", help="record progress on a run")
    update.add_argument("run_id")
    update.add_argument("--status")
    update.add_argument("--note")
    update.add_argument("--field", action="append", help="key=value (JSON values allowed)")
    update.add_argument("--artifact", action="append", help="name=path, saved as runs/<run_id>/<name>.md")

    open_pr = sub.add_parser("open-pr", help="push the run branch and open its pull request")
    open_pr.add_argument("run_id")
    open_pr.add_argument("--title", required=True)
    open_pr.add_argument("--summary-file", required=True)
    open_pr.add_argument("--session-id")
    open_pr.add_argument("--draft", action="store_true", help="open as a draft and hand the issue to a person")

    fail = sub.add_parser("fail", help="stop a run and hand the issue to a person")
    fail.add_argument("run_id")
    fail.add_argument("--reason", required=True)

    sub.add_parser("reconcile", help="close out runs whose pull requests were merged or closed")
    sub.add_parser("learn-collect", help="collect human review comments on factory pull requests")

    propose = sub.add_parser("learn-propose", help="propose a rule for a person to approve in the Factory Console")
    propose.add_argument("--rule", required=True)
    propose.add_argument("--rationale", required=True)
    propose.add_argument("--evidence", action="append", help="URL of a review comment that motivated the rule")

    sub.add_parser("status", help="summarize runs and pending proposals")
    return parser


COMMANDS = {
    "preflight": cmd_preflight,
    "claim": cmd_claim,
    "update": cmd_update,
    "open-pr": cmd_open_pr,
    "fail": cmd_fail,
    "reconcile": cmd_reconcile,
    "learn-collect": cmd_learn_collect,
    "learn-propose": cmd_learn_propose,
    "status": cmd_status,
}


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.home:
        print(json.dumps({"ok": False, "error": "set --home or FACTORY_HOME to the factory volume path"}))
        return 2
    try:
        result = COMMANDS[args.command](Store(Path(args.home)), args)
    except (FactoryError, ValueError, OSError) as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        return 1
    print(json.dumps({"ok": True, **result}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
