import { test } from "node:test";
import assert from "node:assert/strict";
import { ComposioToolExecutionRateLimitError } from "@composio/core";
import { MAX_ATTEMPTS } from "../src/store.ts";
import { runOnce, type Send } from "../src/worker.ts";
import { deliver, opened, outbox, posted, storeWithRoute } from "./helpers.ts";

async function storeWithQueuedMessage() {
  const store = storeWithRoute();
  await deliver(store, opened());
  return store;
}

// The SDK's own error for a 429 from Composio, with the wait it asked for
const composioRateLimit = (seconds: number) =>
  new ComposioToolExecutionRateLimitError("Too many requests", { status: 429, headers: new Headers({ "retry-after": String(seconds) }) } as never);

test("competing workers post once and record Slack's receipt", async () => {
  const store = await storeWithQueuedMessage();
  let calls = 0;
  const send: Send = async (job) => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posted(job);
  };

  const results = await Promise.all([runOnce({ store, send }), runOnce({ store, send })]);
  assert.equal(calls, 1);
  assert.deepEqual(results.filter(Boolean), [{ id: 1, status: "sent", ts: "1796880000.000001" }]);
  assert.equal(outbox(store)[0].slack_ts, "1796880000.000001");
});

test("a timeout after Slack may have accepted the message stays uncertain and is never resent", async () => {
  const store = await storeWithQueuedMessage();
  let calls = 0;
  const slowButPosted: Send = async (job) => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return posted(job);
  };

  assert.deepEqual(await runOnce({ store, send: slowButPosted, timeoutMs: 10, leaseMs: 100 }), { id: 1, status: "uncertain", error: "timed_out" });
  assert.equal(await runOnce({ store, send: slowButPosted }), null);
  assert.equal(calls, 1);
});

test("a Composio rate limit waits for Retry-After, then gives up after a set number of attempts", async () => {
  const store = await storeWithQueuedMessage();
  let clock = Date.now();
  let calls = 0;
  const limited: Send = async () => {
    calls += 1;
    throw composioRateLimit(7);
  };
  const run = () => runOnce({ store, send: limited, now: () => clock });

  assert.deepEqual(await run(), { id: 1, status: "rate_limited", retryAfterSeconds: 7 });
  clock += 6_000;
  assert.equal(await run(), null); // not ready yet
  for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
    clock += 7_000;
    await run();
  }
  assert.equal(calls, MAX_ATTEMPTS);
  assert.deepEqual([outbox(store)[0].status, outbox(store)[0].last_error], ["rejected", "rate_limit_attempts_exhausted"]);
});

test("a Slack rate limit error is retried later as well", async () => {
  const store = await storeWithQueuedMessage();
  const result = await runOnce({ store, send: async () => ({ resultType: "failed", error: "Slack API error: ratelimited" }) });

  assert.deepEqual(result, { id: 1, status: "rate_limited", retryAfterSeconds: 30 });
  assert.equal(outbox(store)[0].status, "pending");
});

test("a revoked token or a channel the app was removed from is rejected and kept for someone to fix", async () => {
  for (const error of ["Slack API error: token_revoked", "Slack API error: not_in_channel"]) {
    const store = await storeWithQueuedMessage();
    const result = await runOnce({ store, send: async () => ({ resultType: "failed", error }) });
    assert.deepEqual(result, { id: 1, status: "rejected", error });
  }
});

test("unknown errors, receipts without a timestamp and posts to the wrong channel stay uncertain", async () => {
  const answers: Send[] = [
    async () => ({ resultType: "failed", error: "Internal server error" }),
    async () => ({ resultType: "completed", data: { ok: true } }),
    async (job) => ({ resultType: "completed", data: { ok: true, channel: "C0SOMEWHEREELSE", ts: "1796880000.000001" } }),
    async () => { throw new Error("socket hang up"); },
  ];
  for (const send of answers) {
    const store = await storeWithQueuedMessage();
    assert.equal((await runOnce({ store, send }))?.status, "uncertain");
  }
});

test("an expired lease becomes uncertain, and only the worker that held it can settle it", async () => {
  const store = await storeWithQueuedMessage();
  const start = Date.now();
  const job = store.claim(start, 100)!;

  assert.equal(store.claim(start + 200, 100), null); // a second worker finds nothing to send
  assert.equal(outbox(store)[0].status, "uncertain");
  assert.equal(store.finish({ ...job, leaseToken: "someone-else" }, { status: "sent", ts: "1.2" }), 0);
  assert.equal(store.finish(job, { status: "sent", ts: "1796880000.000001" }), 1);
  assert.equal(outbox(store)[0].status, "sent");
});
