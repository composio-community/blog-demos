import { test } from "node:test";
import assert from "node:assert/strict";
import { importCheckpoint } from "../src/checkpoint.ts";
import { count, deliver, opened, outbox, receipts, storeWithRoute } from "./helpers.ts";

const receipt44 = receipts[0];
const opened44 = () => opened({
  issue_id: Number(receipt44.issueId), number: 44, title: receipt44.title, url: receipt44.url, createdAt: receipt44.updatedAt,
});

test("an imported receipt carries over the issue without sending anything, and its Composio webhook is a duplicate", async () => {
  const store = storeWithRoute();

  assert.deepEqual(importCheckpoint(store, receipts), [{ issue: "your-org/your-test-repo#44", action: "opened", result: "imported" }]);
  assert.deepEqual(outbox(store).map((row) => [row.status, row.source, row.slack_ts]), [["sent", "pipedream", "1796833200.000100"]]);
  assert.equal(store.inspect().issues[0].state, "open");

  assert.equal((await deliver(store, opened44())).body.status, "duplicate");
  assert.equal(store.claim(), null);
});

test("an imported closed receipt sets the issue's state", () => {
  const store = storeWithRoute();
  importCheckpoint(store, [{ ...receipt44, action: "closed", state: "closed", updatedAt: "2026-12-09T17:00:00Z" }]);

  assert.equal(store.inspect().issues[0].state, "closed");
  assert.equal(outbox(store)[0].event_key, `pipedream:${receipt44.deliveryId}`);
});

test("the import refuses bad receipts, other channels, unknown routes, repeats, older state and a busy outbox", async () => {
  const refuse = (receiptsToImport: unknown[], pattern: RegExp, prepare?: (s: ReturnType<typeof storeWithRoute>) => Promise<unknown> | void) =>
    async () => {
      const store = storeWithRoute();
      await prepare?.(store);
      const before = count(store, "deliveries");
      assert.throws(() => importCheckpoint(store, receiptsToImport), pattern);
      assert.equal(count(store, "deliveries"), before);
    };

  await refuse([{ ...receipt44, receipt: { channel: "C0123", ts: "yesterday" } }], /Receipt 0/)();
  await refuse([{ ...receipt44, receipt: { ...receipt44.receipt, channel: "C0OTHER" } }], /different channel/)();
  await refuse([{ ...receipt44, customerId: "customer_999" }], /No route/)();
  await refuse(receipts, /already recorded/, (s) => { importCheckpoint(s, receipts); })();
  await refuse([{ ...receipt44, updatedAt: "2026-12-09T16:00:00Z", action: "closed", state: "closed" }], /newer or different/,
    (s) => { importCheckpoint(s, [{ ...receipt44, deliveryId: "earlier-delivery" }]); })();
  await refuse(receipts, /Send or reconcile/, (s) => deliver(s, opened()))();
});

test("if any write fails, the whole import is rolled back", () => {
  const store = storeWithRoute();
  store.db.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'disk full'); END");

  assert.throws(() => importCheckpoint(store, receipts), /disk full/);
  assert.equal(count(store, "deliveries") + count(store, "issues") + count(store, "outbox"), 0);
});
