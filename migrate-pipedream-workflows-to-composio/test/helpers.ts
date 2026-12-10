// Shared test setup: a synthetic customer, Composio webhooks built from real captured payloads,
// signed the way Composio signs them.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Composio } from "@composio/core";
import { receive } from "../src/receiver.ts";
import { Store, type Job, type Route } from "../src/store.ts";
import type { ToolResult } from "../src/worker.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

export const route: Route = fixture("routes.example.json")[0];
export const triggers = ["ti_synthetic_opened", "ti_synthetic_changes"];
export const receipts = fixture("checkpoint.synthetic.json");
export const secret = "synthetic-webhook-secret";

// Only used to verify and parse webhooks here, which the SDK does locally without an API call
export const composio = new Composio({ apiKey: "synthetic-api-key", allowTracking: false });

export function storeWithRoute(path?: string) {
  const store = new Store(path);
  store.addRoute(route, triggers);
  return store;
}

// The webhook Composio sends when an issue is opened. Pass fields to change the issue or the trigger metadata.
export function opened(issue: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) {
  const event = fixture("issue-opened.synthetic.json");
  Object.assign(event.data, issue);
  Object.assign(event.metadata, metadata);
  return event;
}

// The webhook Composio sends when the polled trigger sees an issue closed or reopened
export function changed(
  action: "closed" | "reopened",
  { at = "2026-12-10T10:05:00Z", eventId = 40000000001, issue = {} as Record<string, unknown>, metadata = {} as Record<string, unknown> } = {},
) {
  const event = fixture("issue-closed.synthetic.json");
  Object.assign(event.data, { event: action, id: eventId, created_at: at });
  Object.assign(event.data.issue, {
    state: action === "closed" ? "closed" : "open", updated_at: at, closed_at: action === "closed" ? at : null, ...issue,
  });
  Object.assign(event.metadata, metadata);
  return event;
}

// Signs a webhook like Composio does: HMAC-SHA256 over "<webhook-id>.<timestamp>.<body>"
export function signed(
  event: unknown,
  { key = secret, webhookId = `msg_${randomUUID()}`, timestamp = Math.floor(Date.now() / 1000) } = {},
) {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  const signature = createHmac("sha256", key).update(`${webhookId}.${timestamp}.${body}`).digest("base64");
  return {
    body,
    headers: {
      "webhook-id": webhookId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": `v1,${signature}`,
      "x-composio-webhook-version": "V3",
    },
  };
}

export const deliver = (store: Store, event: unknown, options?: Parameters<typeof signed>[1]) =>
  receive({ composio, store, secret }, signed(event, options));

// What SLACK_SEND_MESSAGE returns when the post works
export const posted = (job: Job, ts = "1796880000.000001"): ToolResult => ({
  resultType: "completed", data: { ok: true, channel: job.channel, ts },
});

export const outbox = (store: Store) => store.db.prepare("SELECT * FROM outbox ORDER BY id").all();
export const count = (store: Store, table: string) => Number(store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
