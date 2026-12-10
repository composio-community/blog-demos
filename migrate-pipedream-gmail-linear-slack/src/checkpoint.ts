// Carries over the emails the Pipedream workflow already handled, and the Linear issue each thread
// belongs to, without writing to Linear or Slack. After this, a reply in one of those threads becomes
// a comment on the same Linear issue. Run it while the Pipedream workflow is paused and the worker is stopped.
import { IMPORTED, type Store } from "./store.ts";

// The shape saved by the Pipedream workflow's record_receipt step
export type Receipt = {
  teamId: string;
  messageId: string;
  threadId: string;
  from: string;
  subject: string;
  receivedAt: string;
  kind: "issue" | "comment";
  linear: { id: string; identifier: string; url: string };
  slack?: { channel: string; ts: string };
};

export function importCheckpoint(store: Store, receipts: unknown, now = Date.now()) {
  if (!Array.isArray(receipts) || receipts.length === 0) throw new Error("Expected a JSON array of receipts");
  const checked = receipts.map(checkReceipt); // check every receipt before writing any

  return store.transaction(() => {
    const open = store.db.prepare("SELECT count(*) AS n FROM outbox WHERE status IN ('pending', 'in_flight', 'uncertain')").get();
    if (Number(open?.n)) throw new Error("Finish or reconcile every queued job before importing");

    return checked.map((r) => {
      const route = store.db.prepare("SELECT * FROM routes WHERE team_id = ?").get(r.teamId);
      if (!route) throw new Error(`No route for ${r.teamId}. Run npm run routes first.`);
      if (r.slack && r.slack.channel !== route.slack_channel_id) throw new Error(`Email ${r.messageId} was posted to a different Slack channel than this route uses`);
      if (store.db.prepare("SELECT 1 FROM deliveries WHERE team_id = ? AND message_id = ?").get(r.teamId, r.messageId)) {
        throw new Error(`Email ${r.messageId} is already recorded. Check it with npm run inspect.`);
      }

      const ticket = store.db.prepare("SELECT * FROM tickets WHERE team_id = ? AND thread_id = ?").get(r.teamId, r.threadId);
      if (ticket && ticket.linear_issue_uuid !== r.linear.id) throw new Error(`Thread ${r.threadId} already belongs to a different Linear issue`);
      if (ticket) {
        store.db.prepare("UPDATE tickets SET emails = emails + 1, last_email_at = max(last_email_at, ?) WHERE team_id = ? AND thread_id = ?")
          .run(Date.parse(r.receivedAt), r.teamId, r.threadId);
      } else {
        store.db.prepare(`
          INSERT INTO tickets (team_id, thread_id, subject, customer, linear_issue_uuid, linear_identifier, linear_url, last_email_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(r.teamId, r.threadId, r.subject, r.from, r.linear.id, r.linear.identifier, r.linear.url, Date.parse(r.receivedAt));
      }

      // The same Gmail message ID reaches Composio too, so its webhook will be a duplicate
      store.db.prepare("INSERT INTO deliveries VALUES (?, ?, ?, ?, ?)").run(r.teamId, r.messageId, IMPORTED + r.messageId, null, now);
      store.db.prepare(`
        INSERT INTO outbox (team_id, message_id, thread_id, kind, stage, status, available_at, title, body, sender, slack_ts, source)
        VALUES (?, ?, ?, ?, ?, 'done', ?, ?, '', ?, ?, 'pipedream')
      `).run(r.teamId, r.messageId, r.threadId, r.kind, r.kind === "issue" ? "slack" : "linear", now, r.subject, r.from, r.slack?.ts ?? null);
      return { email: r.messageId, linear: r.linear.identifier, result: "imported" };
    });
  });
}

function checkReceipt(value: unknown, index: number): Receipt {
  const r = (value ?? {}) as Record<string, any>;
  const ok =
    typeof r.teamId === "string" && r.teamId.length > 0 &&
    typeof r.messageId === "string" && /^[0-9a-f]{8,32}$/i.test(r.messageId) &&
    typeof r.threadId === "string" && /^[0-9a-f]{8,32}$/i.test(r.threadId) &&
    typeof r.from === "string" && r.from.length > 0 &&
    typeof r.subject === "string" &&
    typeof r.receivedAt === "string" && Number.isFinite(Date.parse(r.receivedAt)) &&
    (r.kind === "issue" || r.kind === "comment") &&
    typeof r.linear?.id === "string" && /^[0-9a-f-]{36}$/.test(r.linear.id) &&
    typeof r.linear?.identifier === "string" && /^[A-Z0-9]+-\d+$/.test(r.linear.identifier) &&
    typeof r.linear?.url === "string" && r.linear.url.startsWith("https://linear.app/") &&
    (r.slack === undefined || (/^[CG][A-Z0-9]+$/.test(r.slack.channel) && /^\d+\.\d+$/.test(r.slack.ts))) &&
    (r.kind === "comment" || r.slack !== undefined);
  if (!ok) throw new Error(`Receipt ${index} is missing a field or has a bad value`);
  return r as Receipt;
}
