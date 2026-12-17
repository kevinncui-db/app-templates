#!/usr/bin/env python3
"""Optional: take feature requests from Slack or Jira instead of only the GitHub issue form.

The factory works without this. Run it after setup/setup_factory.py only if you want an intake
automation. It is idempotent; rerun it to change the channel, query, or schedule.

    python3 setup/setup_intake.py --profile my-workspace --volume main.software_factory.state \\
      --slack-channel C0123456789

    python3 setup/setup_intake.py --profile my-workspace --volume main.software_factory.state \\
      --jira-jql 'project = APP AND labels = factory-request AND statusCategory != Done'

Before you run it, connect the service once under Unity Gateway > MCPs in your workspace
(`system.ai.slack` or `system.ai.atlassian`). The intake automation reads and replies as you.

What it does:
  1. Uploads the current bin/factory.py, which has the intake commands, to the factory volume.
  2. Installs the `software-factory-intake` agent on your workspace's Omnigent server.
  3. Creates or updates "Software Factory: Slack intake" and/or "Software Factory: Jira intake",
     Omnigent automations that run in a fresh Databricks Sandbox with the service's Unity
     Gateway MCP attached. Each run files new requests as GitHub issues and replies with links.
  4. With --remove, deletes the intake automations instead.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from setup_factory import HELPER, TEMPLATE_DIR, databricks, omni_cli, omnigent_api, upsert_task, workspace_host  # noqa: E402

INTAKE_AGENT_DIR = TEMPLATE_DIR / "intake-agent"
INTAKE_AGENT_NAME = "software-factory-intake"
SOURCES = {
    "slack": ("Software Factory: Slack intake", "system.ai.slack"),
    "jira": ("Software Factory: Jira intake", "system.ai.atlassian"),
}


def read_config(profile: str, home: str) -> dict:
    result = databricks(profile, "fs", "cat", f"dbfs:{home}/config.json", check=False)
    if result.returncode != 0:
        sys.exit(f"error: {home}/config.json not found. Run setup/setup_factory.py first.")
    return json.loads(result.stdout)


def install_intake_agent(host: str) -> str:
    omni = omni_cli()
    result = subprocess.run(
        [omni, "agent", "add", str(INTAKE_AGENT_DIR), "--server", f"{host}/api/2.0/omnigent"],
        capture_output=True, text=True, env=os.environ, stdin=subprocess.DEVNULL,
    )
    if result.returncode != 0:
        sys.exit(f"error: {omni} agent add failed. Run `{omni} login {host}` first.\n{result.stderr.strip() or result.stdout.strip()}")
    line = next((l for l in result.stdout.splitlines() if "id " in l), result.stdout.strip())
    agent_id = line.rsplit("id ", 1)[-1].strip(" )")
    print(f"installed agent {INTAKE_AGENT_NAME} ({agent_id})")
    return agent_id


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--profile", required=True, help="Databricks CLI profile")
    parser.add_argument("--volume", required=True, help="the factory's volume, catalog.schema.volume")
    parser.add_argument("--slack-channel", help="Slack channel ID to read requests from, for example C0123456789")
    parser.add_argument("--jira-jql", help="JQL that selects Jira tickets to file as requests")
    parser.add_argument("--schedule", default="FREQ=MINUTELY;INTERVAL=15", help="RRULE for the intake automations")
    parser.add_argument("--timezone", default="America/Los_Angeles")
    parser.add_argument("--max-cost-usd", type=float, default=2.0, help="budget per intake run")
    parser.add_argument("--paused", action="store_true", help="create the automations paused")
    parser.add_argument("--remove", action="store_true", help="delete the intake automations instead")
    args = parser.parse_args()

    catalog, schema, name = args.volume.split(".")
    home = f"/Volumes/{catalog}/{schema}/{name}"
    listing = omnigent_api(args.profile, "get", "/scheduled-tasks")
    existing = {task["name"]: task for task in listing.get("scheduled_tasks", listing.get("data", []))}

    if args.remove:
        for task_name, _ in SOURCES.values():
            if task_name in existing:
                omnigent_api(args.profile, "delete", f"/scheduled-tasks/{existing[task_name]['id']}")
                print(f"deleted automation {task_name}")
        return

    sources = {"slack": args.slack_channel, "jira": args.jira_jql}
    if not any(sources.values()):
        parser.error("pass --slack-channel, --jira-jql, or both (or --remove)")

    host = workspace_host(args.profile)
    config = read_config(args.profile, home)
    databricks(args.profile, "fs", "cp", str(HELPER), f"dbfs:{home}/bin/factory.py", "--overwrite")
    print(f"uploaded bin/factory.py to {home}")
    agent_id = install_intake_agent(host)

    for source, selector in sources.items():
        if not selector:
            continue
        task_name, mcp_service = SOURCES[source]
        where = f"CHANNEL={selector}" if source == "slack" else f"JQL={json.dumps(selector)}"
        task_id = upsert_task(
            args.profile,
            existing,
            {
                "name": task_name,
                "agent_id": agent_id,
                "execution_target": "managed_sandbox",
                "session_mode": "new",
                "workspace": f"https://github.com/{config['repo']}",
                "timezone": args.timezone,
                "notifications": True,
                "rrule": args.schedule,
                "max_cost_usd": args.max_cost_usd,
                "mcp_services": [mcp_service],
                "prompt": f"SOFTWARE FACTORY INTAKE. SOURCE={source} {where}. FACTORY_HOME={home}. Follow your protocol for one run, then stop.",
            },
        )
        if args.paused:
            omnigent_api(args.profile, "patch", f"/scheduled-tasks/{task_id}", {"state": "paused"})
        print(f"  Run it now: databricks api post /api/2.0/omnigent/v1/scheduled-tasks/{task_id}/run --profile {args.profile}")

    print(f"\nIntake is ready. Connect the service under Unity Gateway > MCPs if you haven't: {host}")


if __name__ == "__main__":
    main()
