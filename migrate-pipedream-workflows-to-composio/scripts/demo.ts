// Runs the whole flow with no accounts. Signed Composio webhooks, built from real captured payloads,
// go through the real receiver, and a fake Slack stands in for the SLACK_SEND_MESSAGE tool.
import { rmSync } from "node:fs";
import { ComposioToolExecutionRateLimitError } from "@composio/core";
import { importCheckpoint } from "../src/checkpoint.ts";
import { runOnce, type Send } from "../src/worker.ts";
import { changed, deliver, opened, outbox, posted, receipts, storeWithRoute } from "../test/helpers.ts";

const databasePath = "data/demo/app.sqlite";
rmSync("data/demo", { recursive: true, force: true });
const store = storeWithRoute(databasePath);

let skipped = 0; // lets the demo skip ahead in time instead of waiting
const now = () => Date.now() + skipped;
let slackPosts = 0;
const fakeSlack: Send = async (job) => posted(job, `1796880000.00000${++slackPosts}`);

async function webhook(label: string, event: unknown, options?: Parameters<typeof deliver>[2]) {
  const { status, body } = await deliver(store, event, options);
  console.log(`  ${label.padEnd(58)} ${status} ${body.status}${"reason" in body ? ` (${body.reason})` : ""}`);
}
async function work(label: string, send: Send, options: { timeoutMs?: number; leaseMs?: number } = {}) {
  const result = await runOnce({ store, send, now, ...options });
  if (!result) return console.log(`  ${label.padEnd(58)} nothing ready`);
  const detail = "ts" in result ? result.ts : "error" in result ? result.error : `retry in ${result.retryAfterSeconds} s`;
  console.log(`  ${label.padEnd(58)} ${result.status} (${detail})`);
}

console.log("\n1. Composio sends webhooks");
const issue42 = opened();
await webhook("#42 opened (instant trigger)", issue42, { webhookId: "msg_demo_opened" });
await webhook("Composio resends the same webhook", issue42, { webhookId: "msg_demo_opened" });
await webhook("#42 closed (polled trigger)", changed("closed", { at: "2026-12-10T10:05:00Z", eventId: 40000000001 }));
await webhook("Webhook from a trigger this app doesn't know", opened({}, { trigger_id: "ti_unknown" }));
await webhook("Webhook signed with the wrong secret", opened(), { key: "wrong-secret" });

console.log("\n2. The worker posts the queue");
await work("Message for #42 opened", fakeSlack);
await work("Message for #42 closed", fakeSlack);

console.log("\n3. Switching over: Pipedream already posted #44");
for (const row of importCheckpoint(store, receipts)) console.log(`  Imported ${row.issue} ${row.action} from Pipedream, nothing sent`);
await webhook("#44 opened arrives from Composio as well", opened({
  issue_id: Number(receipts[0].issueId), number: 44, title: receipts[0].title, url: receipts[0].url, createdAt: receipts[0].updatedAt,
}));

console.log("\n4. When Slack misbehaves");
await webhook("#42 reopened", changed("reopened", { at: "2026-12-10T10:07:00Z", eventId: 40000000002 }));
await work("Slack posts it but answers after our timeout", async (job) => {
  const answer = await fakeSlack(job); // the post happens now...
  await new Promise((resolve) => setTimeout(resolve, 30)); // ...but the answer is late
  return answer;
}, { timeoutMs: 5, leaseMs: 50 });
await webhook("#43 opened", opened({ issue_id: 3456789043, number: 43, title: "CSV export drops the last row",
  url: "https://github.com/your-org/your-test-repo/issues/43" }));
await work("Composio says slow down", async () => {
  throw new ComposioToolExecutionRateLimitError("Too many requests", { status: 429, headers: new Headers({ "retry-after": "7" }) } as never);
});
skipped += 2_000;
await work("Worker checks again 2 seconds later", fakeSlack);
skipped += 5_000;
await work("Worker checks again once the 7 seconds are up", fakeSlack);

console.log("\n5. Support records");
console.table(store.inspect().issues.map((row) => ({ issue: `#${row.number}`, state: row.state, title: row.title })));
console.log("6. Slack messages");
console.table(outbox(store).map((row) => ({ event: row.event_key, status: row.status, attempts: row.attempts, sentBy: row.source })));
console.log(`Fake Slack posts: ${slackPosts} (one of them landed after the timeout, so it's marked uncertain).`);
console.log(`Set aside for review: ${store.inspect().quarantine.length}.`);
console.log(`\nSee it in the dashboard: DATABASE_PATH=${databasePath} npm run dashboard`);
store.close();
