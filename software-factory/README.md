# Software Factory

An unattended software factory on Databricks. File a GitHub issue with the `factory` label, and the factory does the rest:

1. It plans the change.
2. Claude Code implements it in a Databricks Sandbox.
3. Codex reviews the diff.
4. It opens a pull request for a person to merge.

It also reads human review comments on its pull requests and proposes rules. Once you approve a rule, every future plan includes it.

Built with [Omnigent](https://docs.databricks.com/aws/en/omnigent/) (managed sessions, automations, and policies), [Databricks Sandbox](https://docs.databricks.com/aws/en/compute/serverless/sandbox) (isolated compute per run), [Unity Gateway](https://docs.databricks.com/aws/en/unity-gateway/) (governed model access with no API keys), Unity Catalog volumes (factory state), and a Databricks App built with AppKit (the Factory Console).

## Architecture

```
GitHub issue (label: factory)               Factory Console (Databricks App)
        |                                     board · run detail · new request · rule approvals
        |  Omnigent automation, every 30 min        ^                         |
        v  (fresh Databricks Sandbox per run)       | reads                   | approves rules
  software-factory agent (foreman, Claude SDK)      |                         v
    1. claim issue           ---------------->  UC volume: config.json, runs/*.json,
    2. plan (contract + learned rules)              learning/learned.md, learning/proposals/
    3. implementer (Claude Code)  writes + tests + commits
    4. checks in a clean worktree
    5. reviewer (Codex)           cross-vendor review, read-only
    6. fix loop (up to 2 rounds)
    7. open pull request (draft if still blocked)  --->  person reviews and merges
        |
  every model call goes through Unity Gateway (usage in system.ai_gateway.usage)

  Omnigent automation, daily: LEARN mode reads human review comments --> proposes rules
```

Guardrails are enforced by Omnigent policies, not just prompts:

| Policy                                        | Agent                 | Effect                                                                                 |
| --------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------- |
| `cost_budget`                                 | foreman               | Caps model spend per session ($10 default), on top of the automation's `max_cost_usd`. |
| `github_policy`                               | foreman               | Allows writes only to the target repository. Denies force pushes and tag pushes.       |
| CEL `no_merge_no_direct_push`                 | foreman               | Denies `gh pr merge` and pushes to `main` or `master`. A person always merges.         |
| CEL `no_publish`                              | implementer, reviewer | The implementer can commit but not push. The reviewer can't commit or push.            |
| `read_only_os`                                | reviewer              | The reviewer reports findings and can't edit files.                                    |
| `blast_radius`, `spawn_bounds`, `detect_loop` | foreman               | Block destructive shell commands, cap sub-agent fan-out, and stop retry loops.         |

## Components

- **`factory-agent/`**: the Omnigent agent bundle. `config.yaml` is the foreman, and its prompt is the FIRE and LEARN protocol. `agents/implementer` and `agents/reviewer` are its workers.
- **`factory-agent/scripts/factory.py`**: a deterministic helper (Python standard library, `gh`, `databricks`). It claims issues, moves labels, writes run records, opens pull requests, and collects review feedback. Tests are in `test_factory.py`.
- **`setup/setup_factory.py`**: an idempotent provisioning script. It creates the volume, uploads config and the helper, creates labels, installs the agent, and creates both automations.
- **`client/`, `server/`, `shared/`**: the Factory Console, an AppKit app. It shows the board and stats, run detail (plan, checks, Codex review, pull request body, timeline), a form for new requests, and rule approvals.

## Prerequisites

- An AWS workspace in a region that supports Databricks Sandbox and Unity Gateway. See [Databricks Sandbox limitations](https://docs.databricks.com/aws/en/compute/serverless/sandbox#limitations).
- The **Omnigent** and **Databricks Sandbox** previews enabled on the workspace Previews page.
- The Databricks CLI, `gh`, and the [Omnigent CLI](https://docs.databricks.com/aws/en/omnigent/quickstart) installed locally (`curl -fsSL https://omnigent.ai/install.sh | sh`).
- A Unity Catalog schema where you can create a volume.
- A GitHub repository the factory works on, with an `AGENTS.md` that names its checks (for example `python3 -m unittest -q`). To try the factory first, fork [usage-billing](https://github.com/kevinncui-db/usage-billing), a small invoicing service with a ready-made backlog of `factory` issues.
- A [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) scoped to that repository only, with read and write access to **Contents**, **Pull requests**, and **Issues**.

## Setup

### 1. Store the GitHub token

```bash
databricks secrets create-scope software-factory --profile <PROFILE>
databricks secrets put-secret software-factory github-token --profile <PROFILE>   # paste the token at the prompt
```

The factory reads the token inside each sandbox with the run owner's identity. Only you, and the Factory Console's service principal after step 4, can read the scope.

### 2. Sign in to Omnigent

```bash
omni login https://<workspace-host>
gh auth login   # an account that can create labels in the target repository
```

### 3. Provision the factory

```bash
python3 setup/setup_factory.py \
  --profile <PROFILE> \
  --repo <owner>/<repo> \
  --volume <catalog>.<schema>.software_factory \
  --secret-scope software-factory \
  --check-command "python3 -m unittest -q && python3 -m compileall -q billing"
```

The script prints the automations URL and a command to run a build now. Rerun it any time you change a flag. Use `--paused` to create the automations without starting them, and `--build-schedule` / `--learn-schedule` (RRULEs) to change how often they run.

| What                                                                                          | Where                                      | How                                                             |
| --------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------- |
| Volume `<catalog>.<schema>.software_factory`                                                  | Unity Catalog                              | Created by the script (`databricks volumes create`)             |
| `config.json`, `bin/factory.py`, `learning/learned.md`                                        | The volume                                 | Uploaded by the script                                          |
| Labels `factory`, `factory:working`, `factory:pr-open`, `factory:needs-human`, `factory:done` | Target repository                          | Created by the script                                           |
| Agent `software-factory`                                                                      | Omnigent                                   | `omni agent add ./factory-agent` (run by the script)            |
| Automations **Software Factory: build** and **Software Factory: learn**                       | Omnigent, `<workspace-url>/omnigent/tasks` | `POST /api/2.0/omnigent/v1/scheduled-tasks` (run by the script) |

### 4. Deploy the Factory Console

Set `workspace.host` and `factory_volume` in `databricks.yml` (and `github_secret_scope` if you didn't use `software-factory`), then:

```bash
npm install
npm run build
databricks bundle deploy --profile <PROFILE>
databricks bundle run console --profile <PROFILE>
```

The app's service principal gets `WRITE_VOLUME` on the factory volume and `READ` on the secret scope through the app resources in `databricks.yml`.

### 5. File an issue

Open an issue with the `factory` label, either from the **Factory request** issue form or the Console's **New request** page. The next build run picks it up. To run one now:

```bash
databricks api post /api/2.0/omnigent/v1/scheduled-tasks/<build-task-id>/run --profile <PROFILE>
```

Watch the run live from the Omnigent session linked in the issue comment. You can open the implementer's and reviewer's terminals there, or take over.

## Run locally

```bash
export DATABRICKS_CONFIG_PROFILE=<PROFILE>
export FACTORY_HOME=<catalog>.<schema>.software_factory
export GITHUB_TOKEN=$(gh auth token)
npm install && npm run dev        # http://localhost:8000
npm test                          # Console unit tests
python3 -m unittest discover -s factory-agent/scripts   # helper unit tests
```

## Make it yours

- **Target repository**: `--repo`. The factory follows the repository's `AGENTS.md`, so put your conventions and checks there.
- **Models**: model calls go through Unity Gateway with each harness's default. To pin a foreman model, set `executor.config.model` in `factory-agent/config.yaml`, or use `model_override` on the automation.
- **Harnesses**: swap `harness: claude-native` or `harness: codex-native` in `factory-agent/agents/*/config.yaml` for any Omnigent harness. Keep the implementer and reviewer on different vendors.
- **Budgets and cadence**: `--max-cost-usd`, `--build-schedule`, `--learn-schedule`, and `--max-review-rounds`.
- **Policies**: add built-in or CEL policies under `guardrails.policies`. Managed Omnigent supports built-in and CEL policies, not Python policies.
- **Spend reporting**: run costs come from Omnigent's per-session cost. For gateway-level detail by model and user, query `system.ai_gateway.usage`.

## Tech stack

Omnigent (managed, Beta) · Databricks Sandbox (Beta) · Unity Gateway · Unity Catalog volumes · Databricks Apps + AppKit (Express, React 19, Tailwind) · Claude Code and Codex harnesses · GitHub
