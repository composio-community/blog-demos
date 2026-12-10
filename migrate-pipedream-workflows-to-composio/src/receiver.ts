// Handles webhooks from Composio. It only records the event and queues the Slack message,
// so it replies in milliseconds: Composio resends any webhook not answered within 3 seconds.
import { createServer } from "node:http";
import type { Composio } from "@composio/core";
import type { Accepted, IssueEvent, Route, Store } from "./store.ts";

export const OPENED_TRIGGER = "GITHUB_ISSUE_ADDED_EVENT";
export const CHANGES_TRIGGER = "GITHUB_ISSUE_EVENT_OCCURRED_TRIGGER";

type Deps = { composio: Composio; store: Store; secret: string };
export type Request = { body: string; headers: Record<string, string | string[] | undefined> };
export type Reply = { status: number; body: Accepted | { status: "invalid_signature" | "ignored" } };

export async function receive({ composio, store, secret }: Deps, request: Request, now = Date.now()): Promise<Reply> {
  // Check the webhook really came from Composio, then read it
  let event;
  try {
    ({ payload: event } = await composio.triggers.parse(request, { verifySecret: secret }));
  } catch {
    return { status: 401, body: { status: "invalid_signature" } };
  }

  // A 200 tells Composio not to resend, so events we can't use are set aside for a person to look at
  const webhookId = request.headers["webhook-id"]?.toString();
  const setAside = (reason: string): Reply => ({ status: 200, body: store.quarantine(request.body, reason, webhookId, now) });

  const read = readIssueEvent(event.triggerSlug, event.payload);
  if (read === "ignore") return { status: 200, body: { status: "ignored" } };

  // event.id is the trigger ID, which tells us the customer and repo
  const route = store.routeForTrigger(event.id);
  if (!route || route.customerId !== event.userId) return setAside("unknown_trigger");
  if (!read) return setAside("invalid_issue");
  if (!fromRepo(read.url, route)) return setAside("unexpected_repository");

  return { status: 200, body: store.accept(route, read.event, request.body, webhookId, now) };
}

// Turns either trigger's payload into one IssueEvent. Returns "ignore" for events this app doesn't handle.
function readIssueEvent(slug: string, payload: Record<string, unknown> = {}) {
  if (slug === OPENED_TRIGGER) {
    // This trigger also fires on reopen. Reopens come from the changes trigger, which has the event's ID and time.
    if (payload.action !== "opened") return "ignore";
    return checked({
      key: `opened:${payload.issue_id}`, action: "opened", issueId: String(payload.issue_id),
      number: payload.number, title: payload.title, url: payload.url, state: "open", updatedAt: payload.createdAt,
    });
  }
  if (slug === CHANGES_TRIGGER) {
    if (payload.event !== "closed" && payload.event !== "reopened") return "ignore";
    const issue = (payload.issue ?? {}) as Record<string, unknown>;
    return checked({
      key: `event:${payload.id}`, action: payload.event, issueId: String(issue.id),
      number: issue.number, title: issue.title, url: issue.html_url, state: issue.state, updatedAt: payload.created_at,
    });
  }
  return "ignore";
}

// Returns the event if every field looks right, or null
function checked(e: Record<string, unknown>): { event: IssueEvent; url: string } | null {
  const expectedState = e.action === "closed" ? "closed" : "open";
  const ok =
    /^(opened|event):[1-9]\d{0,19}$/.test(String(e.key)) &&
    /^[1-9]\d{0,19}$/.test(String(e.issueId)) &&
    Number.isSafeInteger(e.number) && (e.number as number) > 0 &&
    typeof e.title === "string" && e.title.length > 0 && e.title.length <= 1024 &&
    typeof e.url === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/.test(e.url) &&
    e.state === expectedState &&
    typeof e.updatedAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(e.updatedAt) &&
    Number.isFinite(Date.parse(e.updatedAt));
  if (!ok) return null;
  return { event: { ...e, updatedAt: Date.parse(e.updatedAt as string) } as IssueEvent, url: e.url as string };
}

// The issue must belong to the repo this customer picked
const fromRepo = (url: string, route: Route) =>
  url.toLowerCase().startsWith(`https://github.com/${route.repo.toLowerCase()}/issues/`);

// The HTTP side: POST /webhooks/composio, plus GET /health
export function createReceiver(deps: Deps, maxBytes = 1024 * 1024) {
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/health") return reply(200, { status: "ok" });
    if (req.method !== "POST" || req.url !== "/webhooks/composio") return reply(404, { status: "not_found" });

    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBytes) return reply(413, { status: "payload_too_large" });
        chunks.push(chunk);
      }
      const result = await receive(deps, { body: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
      console.log(new Date().toISOString(), result.status, JSON.stringify(result.body));
      reply(result.status, result.body);
    } catch (error) {
      // Couldn't save the event. A non-2xx reply makes Composio send it again.
      console.error(error);
      reply(503, { status: "try_again" });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}
