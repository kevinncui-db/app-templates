# Software Factory

An unattended software factory on Databricks that turns your team's feature requests into reviewed pull requests, on any GitHub repository. File a feature request as an issue with the `factory` label, and the factory does the rest:

1. It plans the feature as a contract with acceptance criteria and a test plan.
2. Claude Code implements it in a Databricks Sandbox.
3. Codex reviews the diff.
4. It opens a pull request for a person to merge.

It also reads human review comments on its pull requests and proposes rules. Once you approve a rule, every future plan includes it.

Built with [Omnigent](https://docs.databricks.com/aws/en/omnigent/) (managed sessions, automations, and policies), [Databricks Sandbox](https://docs.databricks.com/aws/en/compute/serverless/sandbox) (isolated compute per run), [Unity Gateway](https://docs.databricks.com/aws/en/unity-gateway/) (governed model access with no API keys), Unity Catalog volumes (factory state), and a Databricks App built with AppKit (the Factory Console).

## Architecture

```
(optional) Slack channel or Jira query --> intake automation files the issue and replies with links
        |
Feature request (issue, label: factory)           Factory Console (Databricks App)
        |                                     board · run detail · feature requests · rule approvals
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

Guardrails are enforced by Omnigent policies, not just prompts. Write scope comes from the linked GitHub token, which covers only the target repository. Every policy either allows or denies; none asks for approval, because an unattended run has nobody to answer.

| Policy                                        | Agent                 | Effect                                                                                                |
| --------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| `cost_budget`                                 | foreman               | Caps model spend per session ($10 default), on top of the automation's `max_cost_usd`.                |
| CEL `no_merge_no_direct_push`                 | foreman               | Denies `gh pr merge`, force and tag pushes, and pushes to `main` or `master`. A person always merges. |
| CEL `no_publish`                              | implementer, reviewer | The implementer can commit but not push. The reviewer can't commit or push.                           |
| `read_only_os`                                | reviewer              | The reviewer reports findings and can't edit files.                                                   |
| `blast_radius`, `spawn_bounds`, `detect_loop` | foreman               | Block destructive shell commands, cap sub-agent fan-out, and stop retry loops.                        |

## Components

- **`factory-agent/`**: the Omnigent agent bundle. `config.yaml` is the foreman, and its prompt is the FIRE and LEARN protocol. `agents/implementer` and `agents/reviewer` are its workers.
- **`factory-agent/scripts/factory.py`**: a deterministic helper (Python standard library, `gh`, `databricks`). It claims issues, moves labels, writes run records, opens pull requests, and collects review feedback. Tests are in `test_factory.py`.
- **`setup/setup_factory.py`**: an idempotent provisioning script. It creates the volume, uploads config and the helper, creates labels, installs the agent, and creates both automations.
- **`client/`, `server/`, `shared/`**: the Factory Console, an AppKit app. It shows the board and stats, run detail (plan, checks, Codex review, pull request body, timeline), a feature request form, and rule approvals.
- **`target-repo/`**: files to copy into the repository the factory works on: a **Feature request** issue form and an `AGENTS.md` starter.
- **`intake-agent/`** and **`setup/setup_intake.py`** (optional, not installed by default): an intake agent and its setup script that take feature requests from a Slack channel or a Jira query. See [Optional: take requests from Slack or Jira](#optional-take-requests-from-slack-or-jira).

## Prerequisites

- An AWS workspace in a region that supports Databricks Sandbox and Unity Gateway. See [Databricks Sandbox limitations](https://docs.databricks.com/aws/en/compute/serverless/sandbox#limitations).
- The **Omnigent** and **Databricks Sandbox** previews enabled on the workspace Previews page.
- The Databricks CLI, `gh`, and the [Omnigent CLI](https://docs.databricks.com/aws/en/omnigent/quickstart) installed locally (`curl -fsSL https://omnigent.ai/install.sh | sh`).
- A Unity Catalog schema where you can create a volume.
- A GitHub repository the factory works on. Any language works, as long as its checks run from the command line in a Linux sandbox.
- A [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) scoped to that repository only, with read and write access to **Contents**, **Pull requests**, and **Issues**.

## Setup

### 1. Prepare the target repository

Copy the kit into the repository the factory works on, fill in `AGENTS.md`, and commit both:

```bash
cp -r target-repo/.github target-repo/AGENTS.md /path/to/your-repo/
```

`AGENTS.md` is how you teach the factory your conventions, off-limits areas, and checks. The issue form gives every feature request the same shape: what the feature should do, how you'll know it works, and optional notes for the implementer.

### 2. Link GitHub to your workspace

In your Databricks workspace, open **Settings > Linked accounts > Git integration**, choose **GitHub**, and add the fine-grained token with your GitHub username. This is the same credential Git folders use.

Every Databricks Sandbox has `git` and `gh` wrappers that fetch your workspace Git configuration and authenticate with this linked credential, so the factory's sandboxes push branches and open pull requests as you, and the token never passes through the factory's code. Use a token rather than the Databricks GitHub App: a linked GitHub App account can push but can't open pull requests.

### 3. Sign in to Omnigent

```bash
omni login https://<workspace-host>
gh auth login   # an account that can create labels in the target repository
```

### 4. Provision the factory

```bash
python3 setup/setup_factory.py \
  --profile <PROFILE> \
  --repo <owner>/<repo> \
  --volume <catalog>.<schema>.software_factory \
  --check-command "npm test && npm run lint"
```

The script prints the automations URL and a command to run a build now. Rerun it any time you change a flag. Use `--paused` to create the automations without starting them, and `--build-schedule` / `--learn-schedule` (RRULEs) to change how often they run.

| What                                                                                          | Where                                      | How                                                             |
| --------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------- |
| Volume `<catalog>.<schema>.software_factory`                                                  | Unity Catalog                              | Created by the script (`databricks volumes create`)             |
| `config.json`, `bin/factory.py`, `learning/learned.md`                                        | The volume                                 | Uploaded by the script                                          |
| Labels `factory`, `factory:working`, `factory:pr-open`, `factory:needs-human`, `factory:done` | Target repository                          | Created by the script                                           |
| Agent `software-factory`                                                                      | Omnigent                                   | `omni agent add ./factory-agent` (run by the script)            |
| Automations **Software Factory: build** and **Software Factory: learn**                       | Omnigent, `<workspace-url>/omnigent/tasks` | `POST /api/2.0/omnigent/v1/scheduled-tasks` (run by the script) |

### 5. Deploy the Factory Console

The Console reads GitHub with its own copy of the token, because a Databricks App can't use your linked Git credential. Store it in a secret scope (the scope name is yours to pick):

```bash
databricks secrets create-scope software-factory --profile <PROFILE>
databricks secrets put-secret software-factory github-token --profile <PROFILE>   # paste the token at the prompt
```

Set `workspace.host`, `factory_volume`, and `github_secret_scope` in `databricks.yml`, then:

```bash
npm install
npm run build
databricks bundle deploy --profile <PROFILE>
databricks bundle run console --profile <PROFILE>
```

The app's service principal gets `WRITE_VOLUME` on the factory volume and `READ` on the secret scope through the app resources in `databricks.yml`.

### 6. File a feature request

Open an issue with the **Feature request** form, which adds the `factory` label, or use the Console's **Feature request** page. The next build run picks it up. To run one now:

```bash
databricks api post /api/2.0/omnigent/v1/scheduled-tasks/<build-task-id>/run --profile <PROFILE>
```

Watch the run live from the Omnigent session linked in the issue comment. You can open the implementer's and reviewer's terminals there, or take over.

## Optional: take requests from Slack or Jira

This step is optional, and `setup_factory.py` doesn't set it up. Without it, people file requests with the GitHub issue form or the Console. With it, an extra Omnigent automation reads a Slack channel or a Jira query, files each new request as a GitHub issue in the Feature request layout, and replies with the issue link. When the factory opens the pull request, it replies again with that link. GitHub issues stay the factory's only queue, so the board, labels, and learning work the same way.

The automation runs in a Databricks Sandbox with a Unity Gateway MCP attached: `system.ai.slack` for Slack or `system.ai.atlassian` for Jira. Unity Gateway handles the OAuth sign-in and logs each call, so no Slack or Jira token is stored anywhere.

1. Connect the service once: in your workspace, open **Unity Gateway > MCPs**, select `system.ai.slack` or `system.ai.atlassian`, and sign in. Your Slack or Atlassian admin may need to approve the Databricks app first. The automation reads and replies as you.
2. Create the intake automation. Pass a Slack channel ID, a JQL query, or both:

   ```bash
   python3 setup/setup_intake.py --profile <PROFILE> --volume <catalog>.<schema>.software_factory \
     --slack-channel C0123456789
   python3 setup/setup_intake.py --profile <PROFILE> --volume <catalog>.<schema>.software_factory \
     --jira-jql 'project = APP AND labels = factory-request AND statusCategory != Done'
   ```

   It installs the `software-factory-intake` agent and creates **Software Factory: Slack intake** or **Software Factory: Jira intake**. Both run every 15 minutes (change it with `--schedule`). To turn intake off, rerun with `--remove`.

How it treats requests:

- In Slack, every new top-level message in the channel is a candidate. In Jira, every ticket the query matches is. Questions and chatter are skipped.
- A request that says what to build and how you'll know it works is filed with the `factory` label, so the next build run picks it up. A request without acceptance criteria is filed without the label, and the reply asks the requester to add them on the issue and apply the label. Intake never invents acceptance criteria.
- Each message or ticket is filed at most once. Intake keeps its watermark and the issues it filed in `intake/<source>.json` on the factory volume.

Anyone who can post in the channel or create a matching ticket can queue work for the factory, so use a channel or Jira project limited to people you'd let file issues. Intake's own policies keep it to filing issues: it can't commit, push, or call `gh` directly, and it has a $2 cost cap per run.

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
- **Request intake (optional)**: take requests from Slack or Jira with `setup/setup_intake.py`. The same pattern works for other Unity Gateway MCPs, such as `system.ai.asana`: add the source to `INTAKE_SOURCES` in `factory.py` and `SOURCES` in `setup_intake.py`, and describe how to read it in `intake-agent/config.yaml`.
- **Team-owned GitHub access**: the factory acts as the automation owner through their linked credential. For a credential owned by a team rather than a person, put the token in a Unity Catalog HTTP connection and call GitHub through the [connection proxy](https://docs.databricks.com/aws/en/query-federation/http), or govern the agent's GitHub tools with the GitHub MCP service in Unity Gateway.
- **Models**: model calls go through Unity Gateway with each harness's default. To pin a foreman model, set `executor.config.model` in `factory-agent/config.yaml`, or use `model_override` on the automation.
- **Harnesses**: swap `harness: claude-native` or `harness: codex-native` in `factory-agent/agents/*/config.yaml` for any Omnigent harness. Keep the implementer and reviewer on different vendors.
- **Budgets and cadence**: `--max-cost-usd`, `--build-schedule`, `--learn-schedule`, and `--max-review-rounds`.
- **Policies**: add built-in or CEL policies under `guardrails.policies`. Managed Omnigent supports built-in and CEL policies, not Python policies.
- **Spend reporting**: run costs come from Omnigent's per-session cost. For gateway-level detail by model and user, query `system.ai_gateway.usage`.

## Tech stack

Omnigent (managed, Beta) · Databricks Sandbox (Beta) · Unity Gateway · Unity Catalog volumes · Databricks Apps + AppKit (Express, React 19, Tailwind) · Claude Code and Codex harnesses · GitHub
