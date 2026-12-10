// Runs queued jobs one stage at a time: write to Linear, then post new tickets to Slack.
import { isComposioRateLimitError } from "@composio/core";
import { slackMessageFor, type Job, type Outcome, type Store } from "./store.ts";

// The parts of a Composio tool result the worker reads
export type ToolResult = { resultType: string; data?: unknown; error?: string | null };
export type Tools = {
  createIssue(job: Job): Promise<ToolResult>;
  findIssue(job: Job): Promise<ToolResult>;
  addComment(job: Job): Promise<ToolResult>;
  findComment(job: Job): Promise<ToolResult>;
  postToSlack(job: Job, text: string): Promise<ToolResult>;
};

const RETRY_WAIT = 30; // seconds
const LINEAR_REJECTED = /authenticat|not authorized|forbidden|argument validation|invalid input|entity not found/i;
const SLACK_REJECTED = [
  "invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "missing_scope",
  "channel_not_found", "not_in_channel", "is_archived", "restricted_action", "no_text", "msg_too_long",
];

// Linear's GraphQL result, whether or not the tool wraps it in another `data`
function graphql(result: ToolResult): Record<string, any> {
  const data = (result.data ?? {}) as Record<string, any>;
  return (data.data ?? data) as Record<string, any>;
}
// The issue's link, built from the workspace key. Composio masks values that look like secrets,
// and Linear's own `url` includes the title, so an issue about a "password" comes back masked.
function linkFor(issue: any): { identifier: string; url: string } | null {
  const workspace = issue?.team?.organization?.urlKey;
  if (typeof issue?.identifier !== "string" || typeof workspace !== "string") return null;
  return { identifier: issue.identifier, url: `https://linear.app/${workspace}/issue/${issue.identifier}` };
}

async function linearStep(job: Job, tools: Tools): Promise<Outcome> {
  if (job.kind === "issue") {
    const created = await tools.createIssue(job);
    const issue = linkFor(graphql(created).issueCreate?.issue);
    if (issue) return { status: "done", issue };
    // Not confirmed. We chose the issue's ID, so ask Linear whether it exists before deciding.
    const existing = linkFor(graphql(await tools.findIssue(job)).issue);
    if (existing) return { status: "done", issue: existing };
    return linearFailed(created.error);
  }

  const created = await tools.addComment(job);
  if (graphql(created).commentCreate?.comment?.id) return { status: "done" };
  if (graphql(await tools.findComment(job)).comment?.id) return { status: "done" };
  return linearFailed(created.error);
}

// Nothing was written, so trying again is safe, unless Linear says the request itself is wrong
function linearFailed(error?: string | null): Outcome {
  const text = error || "linear_unconfirmed";
  return LINEAR_REJECTED.test(text) ? { status: "rejected", error: text } : { status: "retry", retryAfterSeconds: RETRY_WAIT, error: text };
}

async function slackStep(job: Job, tools: Tools): Promise<Outcome> {
  if (!job.issue) return { status: "rejected", error: "linear_issue_missing" };
  const result = await tools.postToSlack(job, slackMessageFor(job, job.issue));
  // session.execute() doesn't throw when a tool fails, so read the result itself
  const data = (result.data ?? {}) as { channel?: unknown; ts?: unknown };
  if (result.resultType === "completed" && data.channel === job.channel && typeof data.ts === "string" && /^\d+\.\d+$/.test(data.ts)) {
    return { status: "done", ts: data.ts };
  }
  const error = result.error ?? "";
  if (/\bratelimited\b|rate_limited/.test(error)) return { status: "retry", retryAfterSeconds: RETRY_WAIT, error };
  if (SLACK_REJECTED.some((code) => error.includes(code))) return { status: "rejected", error };
  return { status: "uncertain", error: error || "unconfirmed_delivery" };
}

// What to record when the call threw or timed out
function failedCall(error: unknown, job: Job): Outcome {
  if (isComposioRateLimitError(error)) {
    // Composio turned the call away before running it, so nothing was written
    return { status: "retry", retryAfterSeconds: Math.max(1, Math.ceil(error.retryAfterSeconds ?? RETRY_WAIT)), error: "rate_limited" };
  }
  const reason = error instanceof Error && error.message === "timed_out" ? "timed_out" : "no_response";
  // Linear writes use an ID we chose, so trying again can't make a duplicate.
  // Slack has no such ID: the message may have been posted, so leave it for a person to check.
  return job.stage === "linear" ? { status: "retry", retryAfterSeconds: RETRY_WAIT, error: reason } : { status: "uncertain", error: reason };
}

export async function runOnce({ store, tools, now = Date.now, timeoutMs = 60_000, leaseMs = 120_000 }: {
  store: Store; tools: Tools; now?: () => number; timeoutMs?: number; leaseMs?: number;
}) {
  if (leaseMs <= timeoutMs) throw new Error("The lease must last longer than the request timeout");
  const job = store.claim(now(), leaseMs);
  if (!job) return null;

  let outcome: Outcome;
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed_out")), timeoutMs);
    });
    const step = job.stage === "linear" ? linearStep(job, tools) : slackStep(job, tools);
    outcome = await Promise.race([step, timeout]);
  } catch (error) {
    outcome = failedCall(error, job);
  } finally {
    clearTimeout(timer);
  }
  store.finish(job, outcome, now());
  return { id: job.id, kind: job.kind, stage: job.stage, ...outcome };
}
