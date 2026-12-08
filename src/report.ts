import { join, relative } from "node:path";
import { parseOutcome } from "./adapters.js";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { Agent, agents } from "./config.js";
import type { AttemptOutcome, Store, Task, Usage } from "./store.js";

/**
 * Read-only usage analytics over saved task records. Only closed enums, model identifiers,
 * counts, timings and allowance numbers are rendered: goals, paths, summaries, errors, routing
 * text, session IDs and task IDs never appear in the report.
 */
const HOUR = 3600_000;
export const reportPeriods = { "24h": 24 * HOUR, "7d": 7 * 24 * HOUR } as const;
type PeriodName = keyof typeof reportPeriods;
const outcomes: AttemptOutcome[] = [
  "success",
  "quota",
  "availability",
  "permission",
  "failure",
];
type ModelSource = "observed" | "resolved" | "cli_default" | "unknown";
interface AttemptRow {
  agent: Agent;
  provider: string;
  model: string;
  modelSource: ModelSource;
  outcome: AttemptOutcome | "unknown";
  blocked: boolean;
  at: number;
  durationMs?: number;
  tokens?: number;
  retry: boolean;
}
export interface AttemptGroup {
  agent: Agent;
  provider: string;
  model: string;
  modelSource: ModelSource;
  attempts: number;
  retries: number;
  successes: number;
  blocks: number;
  unavailable: number;
  failures: number;
  unknownOutcome: number;
  totalTokens: number | null;
  attemptsWithTokens: number;
  /** Mean over attempts with recorded timing; null when none had it. */
  meanDurationMs: number | null;
}
export interface AssignmentGroup {
  agent: Agent | "unassigned";
  provider: string;
  tasks: number;
  completed: number;
  blocked: number;
  failed: number;
  active: number;
  other: number;
}
export interface PeriodReport {
  since: number;
  tasks: number;
  assignments: AssignmentGroup[];
  attempts: AttemptGroup[];
  historical: {
    /** Tasks with attempts but no per-attempt metadata in SQLite. */
    tasksWithoutAttemptMetadata: number;
    /** Of those attempts, how many were recovered (agent and outcome only) from artifacts. */
    attemptsFromArtifacts: number;
    /** Attempts counted on a task but with no recoverable agent or outcome. */
    attemptsUnattributed: number;
  };
}
export interface AllowanceReport {
  agent: Agent;
  provider: string;
  /** provider_reported: measured from the provider; manual_estimate: usage-set; unknown otherwise. */
  source: "provider_reported" | "manual_estimate" | "unknown" | "none";
  observedAt: number | null;
  ageSeconds: number | null;
  remainingPercent: number | null;
  resetsAt: number | null;
  cooldownUntil: number | null;
  allowanceIssue?: "credential_rejected" | "unavailable";
  windows: {
    label: string;
    group?: string;
    remainingPercent: number;
    resetsAt: number | null;
  }[];
  /** Dispatcher-recorded attempts only; never an allowance or provider quota figure. */
  localAttempts: { "5h": number; "24h": number; "7d": number };
}
export interface UsageReport {
  generatedAt: number;
  note: string;
  periods: Record<PeriodName, PeriodReport>;
  allowance: AllowanceReport[];
}
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@()\- ]{0,119}$/;
const cleanModel = (v: unknown) =>
  typeof v === "string" && modelPattern.test(v) ? v : undefined;
const cleanProvider = (v: unknown) =>
  typeof v === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : "unknown";
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;
/** Recover closed categories and unambiguous structured provider fields only. */
function artifactAttempt(
  state: string,
  task: Task,
  attempt: number,
):
  | {
      agent: Agent;
      outcome: AttemptOutcome;
      model?: string;
      tokens?: number;
      authFailure?: boolean;
      timedOut?: boolean;
    }
  | undefined {
  // Derived from the task ID, not the stored path, so a report never reads outside state.
  if (!/^[0-9a-f-]{36}$/i.test(task.id)) return undefined;
  const path = join(state, "tasks", task.id, `attempt-${attempt}.json`);
  try {
    if (
      relative(realpathSync(state), realpathSync(path)) !==
      relative(state, path)
    )
      return undefined;
    const info = lstatSync(path);
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES) return undefined;
    const data = JSON.parse(readFileSync(path, "utf8")) as {
      agent?: unknown;
      outcome?: {
        kind?: unknown;
        model?: unknown;
        tokens?: unknown;
        authFailure?: unknown;
      };
      stdout?: unknown;
      code?: unknown;
      stopReason?: unknown;
    };
    const agent = Agent.safeParse(data.agent);
    const kind = data.outcome?.kind;
    if (!agent.success || !outcomes.includes(kind as AttemptOutcome))
      return undefined;
    const model =
      cleanModel(data.outcome?.model) ??
      (typeof data.stdout === "string"
        ? cleanModel(
            parseOutcome(agent.data, {
              code: typeof data.code === "number" ? data.code : 1,
              stdout: data.stdout,
              stderr: "",
            }).model,
          )
        : undefined);
    const tokens = data.outcome?.tokens;
    return {
      agent: agent.data,
      outcome: kind as AttemptOutcome,
      model,
      tokens:
        typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0
          ? tokens
          : undefined,
      authFailure: typeof data.outcome?.authFailure === "string",
      timedOut: data.stopReason === "timeout",
    };
  } catch {
    return undefined;
  }
}
function attemptRows(state: string, task: Task, since: number, now: number) {
  const rows: AttemptRow[] = [];
  let fromArtifacts = 0,
    unattributed = 0;
  const log = Array.isArray(task.attemptLog) ? task.attemptLog : [];
  for (const r of log) {
    const agent = Agent.safeParse(r?.agent);
    if (!agent.success) continue;
    const observed = cleanModel(r.observedModel);
    const resolved = cleanModel(r.resolvedModel);
    rows.push({
      agent: agent.data,
      provider: cleanProvider(r.provider),
      model: observed ?? resolved ?? "cli-default",
      modelSource: observed
        ? "observed"
        : resolved
          ? "resolved"
          : "cli_default",
      outcome: outcomes.includes(r.outcome) ? r.outcome : "unknown",
      blocked: r.outcome === "permission" || r.authFailure === true,
      at: typeof r.startedAt === "number" ? r.startedAt : task.createdAt,
      durationMs:
        typeof r.durationMs === "number" && r.durationMs >= 0
          ? r.durationMs
          : undefined,
      tokens:
        typeof r.tokens === "number" &&
        Number.isFinite(r.tokens) &&
        r.tokens >= 0
          ? r.tokens
          : undefined,
      retry: r.attempt > 1,
    });
  }
  const counted =
    task.createdAt >= since &&
    task.createdAt <= now &&
    Number.isSafeInteger(task.attempts)
      ? task.attempts
      : 0;
  // Attempts without metadata: older records, or a runner that stopped mid-attempt.
  for (let attempt = log.length + 1; attempt <= counted; attempt++) {
    const recovered = artifactAttempt(state, task, attempt);
    if (recovered) fromArtifacts++;
    else unattributed++;
    const agent = recovered?.agent;
    if (!agent) continue;
    rows.push({
      agent,
      provider:
        recovered.model?.startsWith("opencode-go/") && agent === "opencode"
          ? "opencode-go"
          : "unknown",
      model: recovered.model ?? "unknown",
      modelSource: recovered.model ? "observed" : "unknown",
      outcome: recovered.outcome,
      blocked: recovered.outcome === "permission" || !!recovered.authFailure,
      tokens: recovered.tokens,
      at: task.createdAt,
      retry: attempt > 1,
    });
  }
  return { rows, fromArtifacts, unattributed, legacy: counted > log.length };
}
function taskBucket(status: Task["status"]) {
  if (status === "completed") return "completed";
  if (status === "blocked") return "blocked";
  if (status === "failed") return "failed";
  if (status === "queued" || status === "running") return "active";
  return "other";
}
export function buildReport(store: Store, now = Date.now()): UsageReport {
  const tasks = store.all();
  const perTask = tasks.map((task) => ({
    task,
    ...attemptRows(store.state, task, now - reportPeriods["7d"], now),
  }));
  const periods = {} as Record<PeriodName, PeriodReport>;
  for (const [name, span] of Object.entries(reportPeriods) as [
    PeriodName,
    number,
  ][]) {
    const since = now - span;
    const assignments = new Map<string, AssignmentGroup>();
    const groups = new Map<string, AttemptGroup & { timed: number[] }>();
    const historical = {
      tasksWithoutAttemptMetadata: 0,
      attemptsFromArtifacts: 0,
      attemptsUnattributed: 0,
    };
    let count = 0;
    for (const { task, rows, fromArtifacts, unattributed, legacy } of perTask) {
      if (task.createdAt >= since && task.createdAt <= now) {
        count++;
        const agent = Agent.safeParse(task.agent);
        const last = (task.attemptLog ?? []).at(-1);
        const assigned = agent.success ? agent.data : "unassigned";
        // Provider comes only from a recorded attempt; never inferred from current config.
        const provider =
          last && last.agent === assigned
            ? cleanProvider(last.provider)
            : "unknown";
        const key = `${assigned}\0${provider}`;
        const a = assignments.get(key) ?? {
          agent: assigned,
          provider,
          tasks: 0,
          completed: 0,
          blocked: 0,
          failed: 0,
          active: 0,
          other: 0,
        };
        a.tasks++;
        a[taskBucket(task.status)]++;
        assignments.set(key, a);
        if (legacy) {
          historical.tasksWithoutAttemptMetadata++;
          historical.attemptsFromArtifacts += fromArtifacts;
          historical.attemptsUnattributed += unattributed;
        }
      }
      for (const row of rows) {
        if (row.at < since || row.at > now) continue;
        const key = [row.agent, row.provider, row.model, row.modelSource].join(
          "\0",
        );
        const g = groups.get(key) ?? {
          agent: row.agent,
          provider: row.provider,
          model: row.model,
          modelSource: row.modelSource,
          attempts: 0,
          retries: 0,
          successes: 0,
          blocks: 0,
          unavailable: 0,
          failures: 0,
          unknownOutcome: 0,
          totalTokens: null,
          attemptsWithTokens: 0,
          meanDurationMs: null,
          timed: [],
        };
        g.attempts++;
        if (row.retry) g.retries++;
        if (row.tokens !== undefined) {
          g.totalTokens = (g.totalTokens ?? 0) + row.tokens;
          g.attemptsWithTokens++;
        }
        if (row.outcome === "success") g.successes++;
        else if (row.blocked) g.blocks++;
        else if (row.outcome === "quota" || row.outcome === "availability")
          g.unavailable++;
        else if (row.outcome === "failure") g.failures++;
        else g.unknownOutcome++;
        if (row.durationMs !== undefined) g.timed.push(row.durationMs);
        groups.set(key, g);
      }
    }
    periods[name] = {
      since,
      tasks: count,
      assignments: [...assignments.values()].sort(
        (a, b) => b.tasks - a.tasks || a.agent.localeCompare(b.agent),
      ),
      attempts: [...groups.values()]
        .map(({ timed, ...g }) => ({
          ...g,
          meanDurationMs: timed.length
            ? Math.round(timed.reduce((s, d) => s + d, 0) / timed.length)
            : null,
        }))
        .sort(
          (a, b) =>
            b.attempts - a.attempts ||
            a.agent.localeCompare(b.agent) ||
            a.model.localeCompare(b.model),
        ),
      historical,
    };
  }
  const allRows = perTask.flatMap((t) => t.rows);
  const local = (agent: Agent, span: number) =>
    allRows.filter(
      (r) => r.agent === agent && r.at >= now - span && r.at <= now,
    ).length;
  const allowance = agents.map((agent) =>
    allowanceFor(agent, store.usage(agent), now, {
      "5h": local(agent, 5 * HOUR),
      "24h": local(agent, reportPeriods["24h"]),
      "7d": local(agent, reportPeriods["7d"]),
    }),
  );
  return {
    generatedAt: now,
    note: "Assignments count tasks by final agent; attempts count worker runs. Allowance figures come only from provider-reported or manually estimated usage records; local attempt counts are not quota.",
    periods,
    allowance,
  };
}
const finite = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
function windowLabel(w: NonNullable<Usage["windows"]>[number]) {
  const minutes = finite(w.windowMinutes);
  if (minutes === 300 || w.kind === "5h") return "5h";
  if (minutes === 10080 || w.kind === "weekly") return "weekly";
  if (minutes) return minutes % 60 ? `${minutes}m` : `${minutes / 60}h`;
  return /^[A-Za-z0-9_-]{1,32}$/.test(String(w.kind))
    ? `${w.kind} (duration unreported)`
    : "unknown";
}
function allowanceFor(
  agent: Agent,
  u: Usage | undefined,
  now: number,
  localAttempts: AllowanceReport["localAttempts"],
): AllowanceReport {
  const observedAt = finite(u?.observedAt);
  const cooldown = finite(u?.blockedUntil);
  return {
    agent,
    provider: u ? cleanProvider(u.pool) : "unknown",
    source: !u
      ? "none"
      : u.quality === "measured"
        ? "provider_reported"
        : u.quality === "estimated"
          ? "manual_estimate"
          : "unknown",
    observedAt,
    ageSeconds:
      observedAt === null
        ? null
        : Math.max(0, Math.round((now - observedAt) / 1000)),
    remainingPercent: finite(u?.remainingPercent),
    resetsAt: finite(u?.resetsAt),
    cooldownUntil: cooldown !== null && cooldown > now ? cooldown : null,
    ...(u?.allowanceIssue === "credential_rejected" ||
    u?.allowanceIssue === "unavailable"
      ? { allowanceIssue: u.allowanceIssue }
      : {}),
    // Windows are only ever provider-reported; manual estimates carry none.
    windows: (u?.quality === "measured" && Array.isArray(u.windows)
      ? u.windows
      : []
    )
      .filter((w) => finite(w?.remainingPercent) !== null)
      .map((w) => ({
        label: windowLabel(w),
        ...(typeof w.group === "string" && modelPattern.test(w.group)
          ? { group: w.group }
          : {}),
        remainingPercent: Math.round(w.remainingPercent * 10) / 10,
        resetsAt: finite(w.resetsAt),
      })),
    localAttempts,
  };
}
const iso = (ms: number | null) =>
  ms === null ? "-" : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
function table(headers: string[], rows: (string | number)[][]) {
  if (!rows.length) return "  (none)";
  const cells = [headers, ...rows.map((r) => r.map(String))];
  const widths = headers.map((_, i) =>
    Math.max(...cells.map((r) => r[i]!.length)),
  );
  return cells
    .map((r) => "  " + r.map((c, i) => c.padEnd(widths[i]!)).join("  "))
    .join("\n")
    .replace(/ +$/gm, "");
}
export function renderReport(report: UsageReport) {
  const out = [`Agent Dispatcher usage report (${iso(report.generatedAt)})`];
  for (const [name, p] of Object.entries(report.periods)) {
    out.push(
      "",
      `== Last ${name} (since ${iso(p.since)}): ${p.tasks} task(s) ==`,
      "Assignments (tasks by final agent):",
      table(
        [
          "agent",
          "provider",
          "tasks",
          "completed",
          "blocked",
          "failed",
          "active",
          "other",
        ],
        p.assignments.map((a) => [
          a.agent,
          a.provider,
          a.tasks,
          a.completed,
          a.blocked,
          a.failed,
          a.active,
          a.other,
        ]),
      ),
      "Attempts (worker runs by model):",
      table(
        [
          "agent",
          "provider",
          "model",
          "model source",
          "attempts",
          "retries",
          "success",
          "blocked",
          "unavailable",
          "failed",
          "unknown",
          "mean s",
          "tokens",
          "token samples",
        ],
        p.attempts.map((g) => [
          g.agent,
          g.provider,
          g.model,
          g.modelSource,
          g.attempts,
          g.retries,
          g.successes,
          g.blocks,
          g.unavailable,
          g.failures,
          g.unknownOutcome,
          g.meanDurationMs === null
            ? "-"
            : (g.meanDurationMs / 1000).toFixed(1),
          g.totalTokens ?? "unknown",
          g.attemptsWithTokens,
        ]),
      ),
    );
    const h = p.historical;
    if (h.tasksWithoutAttemptMetadata)
      out.push(
        `Historical: ${h.tasksWithoutAttemptMetadata} task(s) predate attempt metadata; ${h.attemptsFromArtifacts} attempt(s) recovered from artifacts, ${h.attemptsUnattributed} unattributed.`,
      );
  }
  out.push(
    "",
    "== Current allowance (provider-reported unless marked) ==",
    table(
      [
        "agent",
        "source",
        "observed",
        "age s",
        "remaining %",
        "resets",
        "cooldown until",
      ],
      report.allowance.map((a) => [
        a.agent,
        a.source,
        iso(a.observedAt),
        a.ageSeconds ?? "-",
        a.remainingPercent ?? "unknown",
        iso(a.resetsAt),
        iso(a.cooldownUntil),
      ]),
    ),
    "Provider-reported windows:",
    table(
      ["agent", "window", "group", "remaining %", "resets"],
      report.allowance.flatMap((a) =>
        a.windows.map((w) => [
          a.agent,
          w.label,
          w.group ?? "-",
          w.remainingPercent,
          iso(w.resetsAt),
        ]),
      ),
    ),
    "Local dispatcher attempts (task counts, not provider allowance):",
    table(
      ["agent", "5h", "24h", "7d"],
      report.allowance.map((a) => [
        a.agent,
        a.localAttempts["5h"],
        a.localAttempts["24h"],
        a.localAttempts["7d"],
      ]),
    ),
    "",
    report.note,
  );
  return out.join("\n");
}
