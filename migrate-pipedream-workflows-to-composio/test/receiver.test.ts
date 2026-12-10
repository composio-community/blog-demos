import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createReceiver, receive } from "../src/receiver.ts";
import { Store, messageFor } from "../src/store.ts";
import { changed, composio, count, deliver, opened, outbox, secret, signed, storeWithRoute, route } from "./helpers.ts";

test("a signed opened webhook saves the support record and queues one Slack message", async () => {
  const store = storeWithRoute();
  const reply = await deliver(store, opened());

  assert.deepEqual(reply, { status: 200, body: { status: "accepted" } });
  const [issue] = store.inspect().issues;
  assert.equal(issue.state, "open");
  assert.equal(issue.number, 42);
  assert.deepEqual(outbox(store).map((row) => [row.status, row.text]), [[
    "pending",
    "New issue **#42**: [Checkout page times out for carts with more than 50 items](https://github.com/your-org/your-test-repo/issues/42)",
  ]]);
});

test("the signature covers the raw body, and a wrong secret, old timestamp or missing header is refused", async () => {
  const store = storeWithRoute();
  const tampered = signed(opened());
  tampered.body = tampered.body.replace("#42", "#43").replace('"number":42', '"number":43');
  const missing = signed(opened());
  delete (missing.headers as Record<string, string>)["webhook-signature"];

  for (const request of [
    tampered,
    missing,
    signed(opened(), { key: "not-the-secret" }),
    signed(opened(), { timestamp: Math.floor(Date.now() / 1000) - 600 }),
  ]) {
    assert.equal((await receive({ composio, store, secret }, request)).status, 401);
  }
  assert.equal(count(store, "deliveries"), 0);
});

test("closed and reopened events update the issue's state and each queue their own message", async () => {
  const store = storeWithRoute();
  await deliver(store, opened());
  await deliver(store, changed("closed", { at: "2026-12-10T10:05:00Z", eventId: 40000000001 }));
  await deliver(store, changed("reopened", { at: "2026-12-10T10:07:00Z", eventId: 40000000002 }));

  assert.equal(store.inspect().issues[0].state, "open");
  assert.deepEqual(outbox(store).map((row) => row.event_key), ["opened:3456789012", "event:40000000001", "event:40000000002"]);
  assert.match(String(outbox(store)[1].text), /^Issue \*\*#42\*\* closed: /);
});

test("the opened trigger's copy of a reopen, other issue events and other triggers are acknowledged and ignored", async () => {
  const store = storeWithRoute();
  const labeled = changed("closed");
  labeled.data.event = "labeled";

  for (const event of [opened({ action: "reopened" }), labeled, opened({}, { trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE" })]) {
    assert.deepEqual(await deliver(store, event), { status: 200, body: { status: "ignored" } });
  }
  assert.equal(count(store, "deliveries") + count(store, "quarantine"), 0);
});

test("unknown triggers, the wrong customer and the wrong repo are set aside", async () => {
  const store = storeWithRoute();
  const replies = await Promise.all([
    deliver(store, opened({}, { trigger_id: "ti_someone_else" })),
    deliver(store, opened({}, { user_id: "customer_999" })),
    deliver(store, opened({ url: "https://github.com/another-org/another-repo/issues/42" })),
  ]);

  assert.deepEqual(replies.map((r) => r.body), [
    { status: "quarantined", reason: "unknown_trigger" },
    { status: "quarantined", reason: "unknown_trigger" },
    { status: "quarantined", reason: "unexpected_repository" },
  ]);
  assert.equal(count(store, "outbox"), 0);
});

test("malformed fields can't produce a write", async () => {
  const store = storeWithRoute();
  for (const event of [
    opened({ number: -1 }),
    opened({ url: "https://example.com/issues/42" }),
    opened({ createdAt: "yesterday" }),
    opened({ issue_id: undefined }),
    opened({ title: "" }),
    changed("closed", { issue: { state: "open" } }),
  ]) {
    assert.deepEqual((await deliver(store, event)).body, { status: "quarantined", reason: "invalid_issue" });
  }
  assert.equal(count(store, "deliveries") + count(store, "issues") + count(store, "outbox"), 0);
});

test("a resent webhook is a duplicate, and the same event with different content is set aside", async () => {
  const store = storeWithRoute();
  const first = opened();

  assert.equal((await deliver(store, first, { webhookId: "msg_1" })).body.status, "accepted");
  assert.equal((await deliver(store, first, { webhookId: "msg_1" })).body.status, "duplicate");
  assert.equal((await deliver(store, first, { webhookId: "msg_2" })).body.status, "duplicate");
  assert.deepEqual((await deliver(store, opened({ title: "Edited title" }))).body, { status: "quarantined", reason: "delivery_conflict" });
  assert.equal(count(store, "outbox"), 1);
});

test("events that arrive out of order keep the newest state but still send each message", async () => {
  const store = storeWithRoute();
  await deliver(store, opened());
  await deliver(store, changed("reopened", { at: "2026-12-10T10:07:00Z", eventId: 40000000002 }));
  await deliver(store, changed("closed", { at: "2026-12-10T10:05:00Z", eventId: 40000000001 }));

  const [issue] = store.inspect().issues;
  assert.equal(issue.state, "open");
  assert.equal(issue.source_updated_at, Date.parse("2026-12-10T10:07:00Z"));
  assert.equal(count(store, "outbox"), 3);
});

test("two different versions of an issue at the same moment are flagged for a person to check", async () => {
  const store = storeWithRoute();
  await deliver(store, changed("closed", { at: "2026-12-10T10:05:00Z", eventId: 40000000001 }));
  await deliver(store, changed("reopened", { at: "2026-12-10T10:05:00Z", eventId: 40000000002 }));

  assert.equal(store.inspect().issues[0].needs_reconciliation, 1);
});

test("if queueing the message fails, the event and the issue are rolled back too", async () => {
  const store = storeWithRoute();
  store.db.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'disk full'); END");

  await assert.rejects(deliver(store, opened()), /disk full/);
  assert.equal(count(store, "deliveries") + count(store, "issues") + count(store, "outbox"), 0);
});

test("two customers watching the same repo each get their own message, and duplicates are caught per customer", async () => {
  const store = storeWithRoute();
  store.addRoute({ customerId: "customer_456", repo: route.repo, slackChannelId: "C0456" }, ["ti_b_opened", "ti_b_changes"]);
  const forB = { trigger_id: "ti_b_opened", user_id: "customer_456" };

  assert.equal((await deliver(store, opened())).body.status, "accepted");
  assert.equal((await deliver(store, opened({}, forB))).body.status, "accepted");
  assert.equal((await deliver(store, opened({}, forB))).body.status, "duplicate");
  assert.deepEqual(outbox(store).map((row) => row.channel), [route.slackChannelId, "C0456"]);
  assert.throws(() => store.addRoute({ customerId: "customer_456", repo: route.repo, slackChannelId: "C0456" }, ["ti_synthetic_opened"]),
    /belongs to another customer/);
});

test("two connections to the same database share duplicate detection", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "composio-demo-")), "app.sqlite");
  const first = storeWithRoute(path);
  const second = new Store(path);
  const event = opened();

  const replies = await Promise.all([deliver(first, event, { webhookId: "msg_a" }), deliver(second, event, { webhookId: "msg_b" })]);
  assert.deepEqual(replies.map((r) => r.body.status).sort(), ["accepted", "duplicate"]);
  assert.equal(count(first, "outbox"), 1);
  first.close();
  second.close();
});

test("the HTTP receiver accepts signed requests at once and refuses oversized ones", async () => {
  const store = storeWithRoute();
  const server = createReceiver({ composio, store, secret }, 64 * 1024).listen(0);
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  try {
    const requests = [42, 43, 44, 45, 46].map((n) =>
      signed(opened({ number: n, issue_id: 3456789000 + n, url: `https://github.com/your-org/your-test-repo/issues/${n}` })));
    const replies = await Promise.all(requests.map((r) => fetch(`${url}/webhooks/composio`, { method: "POST", ...r })));
    assert.deepEqual(replies.map((r) => r.status), [200, 200, 200, 200, 200]);
    assert.equal(count(store, "outbox"), 5);

    const big = await fetch(`${url}/webhooks/composio`, { method: "POST", body: "x".repeat(70 * 1024) });
    assert.equal(big.status, 413);
    assert.equal((await fetch(`${url}/health`)).status, 200);
    assert.equal((await fetch(`${url}/somewhere-else`)).status, 404);
  } finally {
    server.close();
  }
});

test("each action gets a readable Slack message, and square brackets can't break the link", () => {
  const issue = { number: 7, title: "Fix [urgent] login", url: "https://github.com/a/b/issues/7" };
  assert.equal(messageFor({ ...issue, action: "opened" }), "New issue **#7**: [Fix urgent login](https://github.com/a/b/issues/7)");
  assert.equal(messageFor({ ...issue, action: "reopened" }), "Issue **#7** reopened: [Fix urgent login](https://github.com/a/b/issues/7)");
});
