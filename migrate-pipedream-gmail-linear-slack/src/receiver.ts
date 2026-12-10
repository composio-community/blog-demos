// Handles webhooks from Composio. It only records the email and queues the Linear and Slack work,
// so it replies in milliseconds: Composio resends any webhook not answered within 3 seconds.
import { createServer } from "node:http";
import type { Composio } from "@composio/core";
import type { Accepted, Email, Store } from "./store.ts";

export const GMAIL_TRIGGER = "GMAIL_NEW_GMAIL_MESSAGE";
const MAX_BODY = 20_000; // characters of the email kept for Linear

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
  if (event.triggerSlug !== GMAIL_TRIGGER) return { status: 200, body: { status: "ignored" } };

  // A 200 tells Composio not to resend, so events we can't use are set aside for a person to look at
  const webhookId = request.headers["webhook-id"]?.toString();
  const setAside = (reason: string): Reply => ({ status: 200, body: store.quarantine(request.body, reason, webhookId, now) });

  // event.id is the trigger ID, which tells us the team
  const route = store.routeForTrigger(event.id);
  if (!route || route.teamId !== event.userId) return setAside("unknown_trigger");

  const email = readEmail(event.payload);
  if (!email) return setAside("invalid_email");

  return { status: 200, body: store.accept(route, email, request.body, webhookId, now) };
}

// Returns the email if every field looks right, or null
function readEmail(payload: Record<string, unknown> = {}): Email | null {
  const { id, thread_id, sender, subject, message_text, message_timestamp } = payload;
  // Accept an ISO date or milliseconds since 1970
  const ts = String(message_timestamp ?? "");
  const receivedAt = /^\d{10,16}$/.test(ts) ? Number(ts) : Date.parse(ts);
  const ok =
    typeof id === "string" && /^[0-9a-f]{8,32}$/i.test(id) &&
    typeof thread_id === "string" && /^[0-9a-f]{8,32}$/i.test(thread_id) &&
    typeof sender === "string" && sender.trim().length > 0 && sender.length <= 512 &&
    (subject === undefined || (typeof subject === "string" && subject.length <= 998)) &&
    (message_text === undefined || typeof message_text === "string") &&
    Number.isFinite(receivedAt);
  if (!ok) return null;
  return {
    messageId: id as string,
    threadId: thread_id as string,
    from: (sender as string).trim(),
    subject: (subject as string | undefined)?.trim() || "(no subject)",
    body: newText((message_text as string | undefined) ?? "").slice(0, MAX_BODY),
    receivedAt,
  };
}

// Replies carry the earlier email underneath as quoted HTML. Keep only what the customer just wrote.
export function newText(text: string) {
  const beforeQuote = text.split(/<div class="gmail_quote"|<blockquote|\nOn .{5,200} wrote:/)[0];
  return beforeQuote.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}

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
      // Couldn't save the email. A non-2xx reply makes Composio send it again.
      console.error(error);
      reply(503, { status: "try_again" });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}
