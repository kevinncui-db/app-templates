#!/usr/bin/env python3
"""Provision the Software Factory in a Databricks workspace.

Idempotent: rerun it after changing any flag. It uses the `databricks`, `gh`, and `omni` CLIs.

    python3 setup/setup_factory.py \\
      --profile my-workspace \\
      --repo my-org/my-repo \\
      --volume main.software_factory.state \\
      --secret-scope software-factory

What it does:
  1. Creates the Unity Catalog volume that holds factory state, if it is missing.
  2. Writes config.json and uploads the helper (bin/factory.py) and an empty learned.md.
  3. Checks that the GitHub token secret exists.
  4. Creates the factory labels in the target repository.
  5. Installs the `software-factory` agent on your workspace's Omnigent server.
  6. Creates or updates two Omnigent automations, each running in a fresh Databricks Sandbox:
     "Software Factory: build" (claims and builds one issue) and
     "Software Factory: learn" (proposes rules from human review comments).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TEMPLATE_DIR = Path(__file__).resolve().parent.parent
AGENT_DIR = TEMPLATE_DIR / "factory-agent"
HELPER = AGENT_DIR / "scripts" / "factory.py"
AGENT_NAME = "software-factory"
BUILD_TASK = "Software Factory: build"
LEARN_TASK = "Software Factory: learn"
LEARNED_HEADER = "# Learned rules\n\nRules a person approved in the Factory Console. Every plan includes them.\n\n"


def run(args: list[str], stdin: str | None = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(args, input=stdin, capture_output=True, text=True)
    if check and result.returncode != 0:
        sys.exit(f"error: {' '.join(args[:4])} failed:\n{result.stderr.strip() or result.stdout.strip()}")
    return result


def databricks(profile: str, *args: str, stdin: str | None = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    return run(["databricks", *args, "--profile", profile], stdin, check)


def omnigent_api(profile: str, method: str, path: str, body: dict | None = None) -> dict:
    args = ["api", method, f"/api/2.0/omnigent/v1{path}"]
    if body is not None:
        args += ["--json", json.dumps(body)]
    output = databricks(profile, *args).stdout
    return json.loads(output) if output.strip() else {}


def workspace_host(profile: str) -> str:
    env = json.loads(databricks(profile, "auth", "env", "-o", "json").stdout)["env"]
    return env["DATABRICKS_HOST"].rstrip("/")


def omni_cli() -> str:
    for name in ("omni", "omnigent"):
        if shutil.which(name):
            return name
    sys.exit("error: install the Omnigent CLI first: curl -fsSL https://omnigent.ai/install.sh | sh")


def ensure_volume(profile: str, volume: str) -> str:
    catalog, schema, name = volume.split(".")
    if databricks(profile, "volumes", "read", volume, check=False).returncode != 0:
        databricks(profile, "volumes", "create", catalog, schema, name, "MANAGED")
        print(f"created volume {volume}")
    return f"/Volumes/{catalog}/{schema}/{name}"


def upload_state(profile: str, home: str, config: dict) -> None:
    with tempfile.TemporaryDirectory() as scratch:
        config_path = Path(scratch, "config.json")
        config_path.write_text(json.dumps(config, indent=2) + "\n")
        for folder in ("bin", "runs", "learning", "learning/proposals"):
            databricks(profile, "fs", "mkdir", f"dbfs:{home}/{folder}")
        databricks(profile, "fs", "cp", str(config_path), f"dbfs:{home}/config.json", "--overwrite")
        databricks(profile, "fs", "cp", str(HELPER), f"dbfs:{home}/bin/factory.py", "--overwrite")
        if databricks(profile, "fs", "ls", f"dbfs:{home}/learning/learned.md", check=False).returncode != 0:
            learned = Path(scratch, "learned.md")
            learned.write_text(LEARNED_HEADER)
            databricks(profile, "fs", "cp", str(learned), f"dbfs:{home}/learning/learned.md")
    print(f"uploaded config.json and bin/factory.py to {home}")


def check_secret(profile: str, scope: str, key: str) -> None:
    listing = databricks(profile, "secrets", "list-secrets", scope, "-o", "json", check=False)
    keys = {item["key"] for item in json.loads(listing.stdout or "[]")} if listing.returncode == 0 else set()
    if key not in keys:
        sys.exit(
            f"error: secret {scope}/{key} is missing. Create a fine-grained GitHub token for the repo "
            f"(Contents, Pull requests, Issues: read and write), then run:\n"
            f"  databricks secrets create-scope {scope} --profile {profile}\n"
            f"  databricks secrets put-secret {scope} {key} --profile {profile}"
        )


def ensure_labels(home: str, repo: str) -> None:
    # Reuse the helper so labels are defined in exactly one place.
    sys.path.insert(0, str(HELPER.parent))
    import factory  # noqa: E402

    created = factory.ensure_labels(repo)
    print(f"labels ready in {repo}" + (f" (created {', '.join(created)})" if created else ""))


def install_agent(host: str, repo: str) -> str:
    server = f"{host}/api/2.0/omnigent"
    omni = omni_cli()
    env = {**os.environ, "FACTORY_REPO": repo}
    result = subprocess.run([omni, "agent", "add", str(AGENT_DIR), "--server", server], capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL)
    if result.returncode != 0:
        sys.exit(f"error: {omni} agent add failed. Run `{omni} login {host}` first.\n{result.stderr.strip() or result.stdout.strip()}")
    line = next((l for l in result.stdout.splitlines() if "id " in l), result.stdout.strip())
    agent_id = line.rsplit("id ", 1)[-1].strip(" )")
    print(f"installed agent {AGENT_NAME} ({agent_id})")
    return agent_id


def upsert_task(profile: str, existing: dict[str, dict], body: dict) -> str:
    task = existing.get(body["name"])
    if task:
        omnigent_api(profile, "patch", f"/scheduled-tasks/{task['id']}", body)
        print(f"updated automation {body['name']}")
        return task["id"]
    created = omnigent_api(profile, "post", "/scheduled-tasks", body)
    print(f"created automation {body['name']}")
    return created["id"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--profile", required=True, help="Databricks CLI profile")
    parser.add_argument("--repo", required=True, help="target GitHub repository, owner/name")
    parser.add_argument("--volume", required=True, help="Unity Catalog volume for factory state, catalog.schema.volume")
    parser.add_argument("--secret-scope", required=True, help="Databricks secret scope holding the GitHub token")
    parser.add_argument("--secret-key", default="github-token")
    parser.add_argument("--base-branch", default="main")
    parser.add_argument("--check-command", help="command that must pass before a pull request opens (default: what AGENTS.md says)")
    parser.add_argument("--build-schedule", default="FREQ=MINUTELY;INTERVAL=30", help="RRULE for the build automation")
    parser.add_argument("--learn-schedule", default="FREQ=DAILY;BYHOUR=7;BYMINUTE=0", help="RRULE for the learn automation")
    parser.add_argument("--timezone", default="America/Los_Angeles")
    parser.add_argument("--max-cost-usd", type=float, default=10.0, help="budget per build session")
    parser.add_argument("--max-review-rounds", type=int, default=2)
    parser.add_argument("--paused", action="store_true", help="create the automations paused")
    args = parser.parse_args()

    host = workspace_host(args.profile)
    home = ensure_volume(args.profile, args.volume)
    config = {
        "repo": args.repo,
        "base_branch": args.base_branch,
        "check_command": args.check_command,
        "secret_scope": args.secret_scope,
        "secret_key": args.secret_key,
        "max_review_rounds": args.max_review_rounds,
    }
    check_secret(args.profile, args.secret_scope, args.secret_key)
    upload_state(args.profile, home, config)
    ensure_labels(home, args.repo)
    agent_id = install_agent(host, args.repo)

    existing = {task["name"]: task for task in omnigent_api(args.profile, "get", "/scheduled-tasks").get("data", [])}
    common = {
        "agent_id": agent_id,
        "execution_target": "managed_sandbox",
        "session_mode": "new",
        "workspace": f"https://github.com/{args.repo}",
        "timezone": args.timezone,
        "notifications": True,
    }
    build_id = upsert_task(
        args.profile,
        existing,
        {
            **common,
            "name": BUILD_TASK,
            "rrule": args.build_schedule,
            "max_cost_usd": args.max_cost_usd,
            "prompt": f"SOFTWARE FACTORY FIRE. FACTORY_HOME={home}. Follow your FIRE protocol for one issue, then stop.",
        },
    )
    learn_id = upsert_task(
        args.profile,
        existing,
        {
            **common,
            "name": LEARN_TASK,
            "rrule": args.learn_schedule,
            "max_cost_usd": 2.0,
            "prompt": f"SOFTWARE FACTORY LEARN. FACTORY_HOME={home}. Follow your LEARN protocol, then stop.",
        },
    )
    if args.paused:
        for task_id in (build_id, learn_id):
            omnigent_api(args.profile, "patch", f"/scheduled-tasks/{task_id}", {"state": "paused"})

    print(
        "\nThe factory is ready.\n"
        f"  Automations: {host}/omnigent/tasks\n"
        f"  Run a build now: databricks api post /api/2.0/omnigent/v1/scheduled-tasks/{build_id}/run --profile {args.profile}\n"
        f"  Factory state: {home}\n"
        f"  File an issue in https://github.com/{args.repo} with the 'factory' label to start."
    )


if __name__ == "__main__":
    main()
