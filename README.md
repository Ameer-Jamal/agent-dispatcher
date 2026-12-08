# Agent Dispatcher

[![CI](https://github.com/Ameer-Jamal/agent-dispatcher/actions/workflows/ci.yml/badge.svg)](https://github.com/Ameer-Jamal/agent-dispatcher/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![Agent Dispatcher — one conversation, the right agent for the job.](docs/assets/agent-dispatcher-banner.png)

**Use your coding subscriptions together. Keep one conversation.**

Agent Dispatcher is a local MCP server that lets your conversational agent delegate bounded work to Codex, Claude Code, OpenCode Go, Antigravity or Cursor. It chooses an eligible worker, runs the task in an isolated Git worktree, and returns the patch and check evidence to the originating coordinator for review.

Use the coordinator you prefer. Worker selection depends on the job type, enabled accounts, and quota. Codex and Claude Code can each coordinate jobs or run as workers.

**Local alpha · macOS · Node.js 22.13+ · Native subscription logins**

## What you can ask

> “Fix the bug described in this ticket, add a regression test, and have another agent review the change before we push.”
>
> “Update the test fixtures and lint dependencies. Use the subscriptions that make sense and preserve my Codex allowance.”
>
> “Investigate the timeout in this repository. Report the cause and a proposed fix before changing code.”

Installed coordinator policies authorize suitable delegation without requiring you to say “dispatch.” The coordinator gathers context, delegates, reviews the result and continues the conversation. Task state survives client disconnects and service restarts.

## How it works

1. **Describe the outcome** in your existing chat. The coordinator supplies a goal, repository, relevant files and acceptance checks.
2. **Route and execute.** Deterministic rules select an authenticated, enabled worker. A durable single-worker queue runs it in an isolated checkout, including a snapshot of relevant uncommitted work.
3. **Review and continue.** The coordinator inspects the incremental patch and actual check results, applies acceptable changes, and delegates a follow-up if needed. Conflicting edits are preserved.

Waiting, process monitoring and completion checks use ordinary code, not model calls. Workers do not recursively delegate. Merging and publishing require user authorization.

| Work                                                             | First-choice worker                |
| ---------------------------------------------------------------- | ---------------------------------- |
| Features and complex fixes                                       | Claude Code                        |
| Routine tests, renames, formatting, dependencies and small fixes | OpenCode Go                        |
| Broad debugging and investigation                                | Claude Code                        |
| Independent review                                               | Antigravity                        |
| Explicit requests or a concrete capability advantage             | Codex, subject to allowance policy |

Preferences are configurable. Cursor participates when enabled and its account has accessible models. These defaults are routing choices, not benchmark rankings. See [agent support](docs/agents.md).

## Quickstart

Install and sign in to the native worker CLIs you intend to use. Codex uses `codex login`; Claude Code uses `claude auth login` with subscription authentication (`claude.ai`).

```sh
git clone https://github.com/Ameer-Jamal/agent-dispatcher.git
cd agent-dispatcher
npm ci
npm run build
npm link

agent-dispatcher setup --root /absolute/path/to/your/projects
agent-dispatcher register
agent-dispatcher doctor
agent-dispatcher service install
```

`register` preserves existing settings and installs native MCP entries, coordinator instructions and supported lifecycle hooks. Reconnect clients afterwards. `doctor` checks authentication and available allowance without inference. Each task requires an allowed Git repository root with an existing commit; submodule repositories are not supported.

Codex and Claude workers are enabled by default. Enable additional subscriptions deliberately:

```sh
agent-dispatcher enable opencode
agent-dispatcher enable antigravity
agent-dispatcher enable cursor
agent-dispatcher doctor
```

OpenCode workers are restricted to the `opencode-go/` provider. No silent API-billing substitution, credit purchase or subscription change is performed. Provider-side extra-usage settings remain under your account's control.

## Keep the original conversation

**Codex:** completion delivery uses Snooze, detected during setup when configured. Its worker must be running and the task must identify the actual originating chat.

**Claude Code:** use the channel launcher for completion delivery:

```sh
agent-dispatcher claude
agent-dispatcher claude --resume SESSION_UUID
```

This enables Claude Code's custom development channel; it does not bypass permissions.

**Other MCP clients:** connect Dispatcher as a local MCP server to submit jobs and retrieve results by task ID or exact checkout. These jobs use the durable inbox. Chat-bound completion and acknowledgement support Codex and Claude Code. A dispatched worker has no Dispatcher access of its own.

**Muse:** a separately configured authenticated Mac gateway can expose dispatch, scoped waiting and reviewed finishing over Tailscale. A separate optional paired Muse transport supports explicit outbound requests. See [Muse gateway](docs/muse-gateway.md) and [paired Muse requests](docs/muse.md); neither guarantees wake-up of a closed conversation.

## Allowance and execution limits

- **Protect Codex:** automatic workers require fresh measured headroom above a configurable reserve, 30% by default. Explicit worker selection can override that reserve. It cannot bypass authentication or known exhaustion. The reserve does not cap your interactive chat's usage.
- **Measure what the account exposes:** `doctor` checks native account information and available quota without model calls. Codex and Antigravity can report measured windows. OpenCode Go can report measured allowance when `opencodeGoUsage` is enabled and its credential has access. Claude and Cursor allowance can be recorded from a verified observation with `budget-set`.
- **Run development work unattended:** OpenCode allows development shell commands, including installs and tests, with task-local package caches inside its OS write sandbox. Other workers use their native sandbox settings. OS or remaining policy denials return a blocked result. There is no unrestricted YOLO mode or relay for approving a worker prompt from another chat.
- **Supply external context:** workers have empty/isolated MCP configuration. The coordinator retrieves Jira tickets or other connected context and includes what the worker needs.
- **Recover safely:** one classified quota or availability failure can fall back when the worker checkout is unchanged. A provider-reported tool denial also permits one fallback for an automatically routed, read-only review with an unchanged checkout. For other permission blocks, the coordinator uses tools available in the originating session to continue where authorized. Notification delivery is distinct from confirmed receipt.

See [workflows and boundaries](docs/workflows.md) for remote coding examples, iterative delegation and the limits of computer control.

## Manage the service

```sh
agent-dispatcher status
agent-dispatcher recover /absolute/path/to/repository
agent-dispatcher get TASK_ID
agent-dispatcher cancel TASK_ID
agent-dispatcher service stop
agent-dispatcher service start
```

### Recover work after a timeout

Maintenance attempts default to a five-minute runtime, configurable with `maintenanceTimeoutSeconds`. The global timeout and any task deadline can shorten that window. An expiry while queued means no worker ran.

If an attempt stops, inspect `get TASK_ID` and its `continuation` field. Dispatcher preserves the incremental diff and attempt evidence when available. Review and keep useful progress, then assign only the remaining changes or checks. Use `agent-dispatcher apply TASK_ID --partial` to apply an incomplete patch after review. The command checks that changes were captured and the worker has stopped. It does not mark the task successful.

### Usage report

```sh
agent-dispatcher report          # text tables
agent-dispatcher report --json   # same data as JSON
agent-dispatcher report --open   # open a local dashboard snapshot in your browser
agent-dispatcher report --html > report.html
```

`report` is read-only. It opens the task database read-only and makes no provider or account calls. It does not refresh usage or create configuration. The 24-hour, 7-day, 30-day, and 90-day views show the activity retained in Dispatcher:

- **Assignments:** tasks counted by their final agent, with work types, preflight blocks, and coordinator outcomes. Attempts can span multiple agents for a single task.
- **Coordinator outcomes:** successful `apply` records `applied`. After reviewing a result, use `agent-dispatcher record-outcome TASK_ID accepted` for a finished report or review, `finished_elsewhere` if you took over, or `rejected` if the result was unusable. Delivery acknowledgement only confirms receipt. Older results stay unknown until reviewed.
- **Attempts:** worker runs grouped by agent, provider pool and model, with successes, blocks, unavailable (quota or availability) results, failures and mean duration. The `model source` column shows where the model came from: `observed` (named unambiguously in the worker's structured output), `resolved` (the model passed to the worker CLI), `cli_default` (no model was passed, so the CLI's default is unknown locally) or `unknown`.
- **Current allowance:** the cached usage record for each agent. Source is `provider_reported`, `manual_estimate` (`usage-set`) or `unknown`, with age, remaining percentage and cooldown. Provider-reported windows, such as `5h` and `weekly`, are listed separately. Local attempt counts for 5h, 24h and 7d are dispatcher task counts. They are not quota.

Each attempt stores compact metadata in its task record: agent, pool, requested, resolved and observed model, timing, outcome, routing category and the cached allowance freshness at the start. The report counts retries and sums reported tokens, with a sample count to show how many attempts supplied token data. Records written before this metadata existed are still counted. For those, agent and outcome are recovered from saved artifacts. Model, reported tokens, and pool information are shown when the artifacts establish them. Other records stay unrecorded. The report never shows goals, paths, file lists, summaries, errors, routing text, session IDs or task IDs.

Optional `reportHistory.codex` and `reportHistory.opencode` point to native CLI SQLite stores for historical model coverage. Lookups are read-only and match both the worker session ID and its Dispatcher checkout. Report output contains no direct chats, session IDs, or native history paths.

### Routing preview

`agent-dispatcher route-preview TASK.json` compares the current router with the experimental ranking using cached subscription state. It does not queue tasks or refresh account usage. Add `--urgent-company-work` to evaluate the Bedrock emergency criteria, and `--claude-low` if you have independently confirmed Claude is low. The preview makes no model calls. The separate emergency route uses the configured AWS identity when enabled.

### Budget pacing

Pacing is visible in the report and preview. Set `"pacing": { "enabled": true }` in the private config to use it for live subscription routing. Dispatcher keeps the Codex reserve and compares each fresh window’s remaining percentage with the time left until reset. A pool that is spending ahead of pace is deferred when another eligible worker is available. A configured `agents.AGENT.surplusModel` is used for non-maintenance work only when every available window is fresh and has surplus. Configure it for the same subscription pool. Explicit model or agent choices use the normal override rules.

For a window the provider does not expose, save a fresh balance using `agent-dispatcher budget-set FILE.json`. The example below represents a $200 monthly Claude allowance with $120 left. Replace the sample amounts and timestamps with your own observed balance and period boundaries. Use Unix milliseconds and the account’s actual reset date.

```json
{
  "agent": "claude",
  "windows": [
    {
      "name": "monthly",
      "unit": "usd",
      "allowance": 200,
      "remaining": 120,
      "startedAt": 1793491200000,
      "observedAt": 1795651200000,
      "resetsAt": 1796083200000
    }
  ]
}
```

Each update replaces the agent’s manual windows. An empty array clears them. By default, manual observations age out after 24 hours. Update the balance from the provider before relying on it again. Dispatcher does not assume more money became available after reset or estimate account-wide usage from its own worker runs. Pacing guides routing and model choice, and cannot guarantee a provider or team spending ceiling.

### Emergency Bedrock

A configured Bedrock pool is available only for urgent company tasks that explicitly set `"bedrockEmergency": { "companyWork": true }`. Use `"claudeLow": true` inside that object only when you have observed low Claude allowance. Dispatcher skips ordinary Claude routing when a job explicitly reports low Claude allowance, then tries the remaining eligible subscription workers. An authenticated Claude account is required for the Claude-low signal to qualify Bedrock. An uncertain or already-started task is not replayed on Bedrock. Before launch, the pinned AWS profile must resolve to the configured account. The defaults allow a single Bedrock attempt per job, one per UTC day, five per UTC month, up to six agent turns, and an estimated $1 per run with a five-minute timeout. Set `"unlimitedEmergency": true` to remove Dispatcher’s emergency run and estimated dollar caps. Emergency eligibility, one attempt per job, and the turn and runtime limits still apply. The client estimate can overshoot and AWS billing is authoritative. Run `agent-dispatcher bedrock-status` for a non-inference identity check.

`agent-dispatcher usage-refresh opencode` reads the first-party OpenCode Go allowance endpoint without invoking a model. Set `"opencodeGoUsage": true` to also read it during doctor and worker readiness checks. The dashboard indicates when allowance is unavailable.

To remove the integration, run `service uninstall`, `unregister`, then `npm unlink -g @ameer-jamal/agent-dispatcher`. Private configuration and saved results are retained. Cursor User Rules added through its UI are removed there. See [configuration and interfaces](docs/reference.md) for state locations and lifecycle details.

## Documentation

[Configuration and tools](docs/reference.md) · [Architecture](docs/architecture.md) · [Coordinator policies](docs/coordinator-policy.md) · [Troubleshooting](docs/troubleshooting.md) · [Verification](docs/verification.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

MIT licensed. Contributions and focused bug reports are welcome.
