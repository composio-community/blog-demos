// Sends queued Slack messages one at a time and records what happened to each.
import { isComposioRateLimitError } from "@composio/core";
import type { Job, Outcome, Store } from "./store.ts";

// The parts of a Composio tool result the worker reads
export type ToolResult = { resultType: string; data?: unknown; error?: string | null };
export type Send = (job: Job) => Promise<ToolResult>;

// Slack errors that mean nothing was posted, so someone can fix the cause and send it again
const REJECTED = [
  "invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "missing_scope",
  "channel_not_found", "not_in_channel", "is_archived", "restricted_action", "no_text", "msg_too_long",
];
const SLACK_RATE_LIMIT_WAIT = 30; // seconds. Slack's limit for posting is about one message a second per channel.

export function outcomeOf(result: ToolResult, job: Job): Outcome {
  // session.execute() doesn't throw when a tool fails, so read the result itself
  const data = (result.data ?? {}) as { channel?: unknown; ts?: unknown };
  if (result.resultType === "completed" && data.channel === job.channel && typeof data.ts === "string" && /^\d+\.\d+$/.test(data.ts)) {
    return { status: "sent", ts: data.ts };
  }
  const error = result.error ?? "";
  if (/\bratelimited\b|rate_limited/.test(error)) return { status: "rate_limited", retryAfterSeconds: SLACK_RATE_LIMIT_WAIT };
  if (REJECTED.some((code) => error.includes(code))) return { status: "rejected", error };
  return { status: "uncertain", error: error || "unconfirmed_delivery" };
}

export async function runOnce({ store, send, now = Date.now, timeoutMs = 60_000, leaseMs = 120_000 }: {
  store: Store; send: Send; now?: () => number; timeoutMs?: number; leaseMs?: number;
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
    outcome = outcomeOf(await Promise.race([send(job), timeout]), job);
  } catch (error) {
    if (isComposioRateLimitError(error)) {
      // Composio turned the call away before running it, so nothing was posted
      outcome = { status: "rate_limited", retryAfterSeconds: Math.max(1, Math.ceil(error.retryAfterSeconds ?? SLACK_RATE_LIMIT_WAIT)) };
    } else {
      // No answer came back, so the message may have been posted anyway. A timeout doesn't cancel the call either.
      outcome = { status: "uncertain", error: error instanceof Error && error.message === "timed_out" ? "timed_out" : "no_response" };
    }
  } finally {
    clearTimeout(timer);
  }
  store.finish(job, outcome, now());
  return { id: job.id, ...outcome };
}
