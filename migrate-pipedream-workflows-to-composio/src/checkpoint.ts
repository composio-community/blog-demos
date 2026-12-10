// Carries over issue state and Slack messages the Pipedream workflow already sent, without sending
// anything. Run it while the Pipedream workflow is paused and this app's worker is stopped.
import { IMPORTED, messageFor, type IssueEvent, type Store } from "./store.ts";

// The shape saved by the Pipedream workflow's record_receipt step
export type Receipt = {
  customerId: string;
  repo: string;
  deliveryId: string;
  action: "opened" | "closed" | "reopened";
  issueId: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
  updatedAt: string;
  receipt: { channel: string; ts: string };
};

export function importCheckpoint(store: Store, receipts: unknown, now = Date.now()) {
  if (!Array.isArray(receipts) || receipts.length === 0) throw new Error("Expected a JSON array of receipts");
  const checked = receipts.map(checkReceipt); // check every receipt before writing any

  return store.transaction(() => {
    const open = store.db.prepare("SELECT count(*) AS n FROM outbox WHERE status IN ('pending', 'in_flight', 'uncertain')").get();
    if (Number(open?.n)) throw new Error("Send or reconcile every queued message before importing");

    return checked.map((r) => {
      const route = store.db.prepare("SELECT * FROM routes WHERE customer_id = ? AND repo = ?").get(r.customerId, r.repo);
      if (!route) throw new Error(`No route for ${r.customerId} / ${r.repo}. Run npm run routes first.`);
      if (r.receipt.channel !== route.slack_channel_id) throw new Error(`${r.repo}#${r.number} was sent to a different channel than this route uses`);

      // An opened issue has the same key as the Composio event, so its later webhook is a duplicate.
      // Closed and reopened events can't be matched that way, so keep only one sender per customer.
      const event: IssueEvent = {
        key: r.action === "opened" ? `opened:${r.issueId}` : `pipedream:${r.deliveryId}`,
        action: r.action, issueId: r.issueId, number: r.number, title: r.title, url: r.url,
        state: r.state, updatedAt: Date.parse(r.updatedAt),
      };
      if (store.db.prepare("SELECT 1 FROM deliveries WHERE customer_id = ? AND event_key = ?").get(r.customerId, event.key)) {
        throw new Error(`${r.repo}#${r.number} ${r.action} is already recorded. Check it with npm run inspect.`);
      }
      const current = store.db.prepare("SELECT * FROM issues WHERE customer_id = ? AND repo = ? AND issue_id = ?")
        .get(r.customerId, r.repo, r.issueId);
      if (current && (Number(current.source_updated_at) > event.updatedAt ||
        (Number(current.source_updated_at) === event.updatedAt && current.state !== event.state))) {
        throw new Error(`${r.repo}#${r.number} has newer or different state here than the receipt`);
      }

      const routeForEvent = { customerId: r.customerId, repo: r.repo, slackChannelId: r.receipt.channel };
      store.db.prepare("INSERT INTO deliveries VALUES (?, ?, ?, ?, ?)").run(r.customerId, event.key, IMPORTED + r.deliveryId, null, now);
      store.saveSnapshot(routeForEvent, event);
      store.db.prepare(`
        INSERT INTO outbox (customer_id, event_key, channel, text, status, available_at, slack_ts, source)
        VALUES (?, ?, ?, ?, 'sent', ?, ?, 'pipedream')
      `).run(r.customerId, event.key, r.receipt.channel, messageFor(event), now, r.receipt.ts);
      return { issue: `${r.repo}#${r.number}`, action: r.action, result: "imported" };
    });
  });
}

function checkReceipt(value: unknown, index: number): Receipt {
  const r = (value ?? {}) as Record<string, any>;
  const ok =
    typeof r.customerId === "string" && r.customerId.length > 0 &&
    typeof r.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(r.repo) &&
    typeof r.deliveryId === "string" && /^[\w.:-]{1,200}$/.test(r.deliveryId) &&
    ["opened", "closed", "reopened"].includes(r.action) &&
    typeof r.issueId === "string" && /^[1-9]\d{0,19}$/.test(r.issueId) &&
    Number.isSafeInteger(r.number) && r.number > 0 &&
    typeof r.title === "string" && r.title.length > 0 && r.title.length <= 1024 &&
    typeof r.url === "string" && r.url.toLowerCase().startsWith(`https://github.com/${r.repo.toLowerCase()}/issues/`) &&
    r.state === (r.action === "closed" ? "closed" : "open") &&
    typeof r.updatedAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(r.updatedAt) &&
    typeof r.receipt?.channel === "string" && /^[CG][A-Z0-9]+$/.test(r.receipt.channel) &&
    typeof r.receipt?.ts === "string" && /^\d+\.\d+$/.test(r.receipt.ts);
  if (!ok) throw new Error(`Receipt ${index} is missing a field or has a bad value`);
  return r as Receipt;
}
