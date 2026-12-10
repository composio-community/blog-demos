// The app's own database: which customer gets which repo's alerts, every event accepted,
// the support record for each issue, and the outbox of Slack messages.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Route = { customerId: string; repo: string; slackChannelId: string };

// One change to an issue, as read from a Composio trigger or a Pipedream receipt
export type IssueEvent = {
  key: string; // what makes the event unique: opened:<issue id> or event:<GitHub issue event id>
  action: "opened" | "closed" | "reopened";
  issueId: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
  updatedAt: number; // when the change happened on GitHub, in ms
};

export type Job = { id: number; customerId: string; channel: string; text: string; attempts: number; leaseToken: string };

export type Outcome =
  | { status: "sent"; ts: string }
  | { status: "rate_limited"; retryAfterSeconds: number }
  | { status: "rejected" | "uncertain"; error: string };

export type Accepted = { status: "accepted" | "duplicate" } | { status: "quarantined"; reason: string };

export const MAX_ATTEMPTS = 5;
export const IMPORTED = "imported-from-pipedream:"; // marks deliveries carried over by the checkpoint import

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS routes (
    customer_id TEXT NOT NULL,
    repo TEXT NOT NULL,
    slack_channel_id TEXT NOT NULL,
    PRIMARY KEY (customer_id, repo)
  );
  CREATE TABLE IF NOT EXISTS triggers (
    trigger_id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    repo TEXT NOT NULL,
    FOREIGN KEY (customer_id, repo) REFERENCES routes (customer_id, repo)
  );
  CREATE TABLE IF NOT EXISTS deliveries (
    customer_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    webhook_id TEXT,
    received_at INTEGER NOT NULL,
    PRIMARY KEY (customer_id, event_key)
  );
  CREATE TABLE IF NOT EXISTS issues (
    customer_id TEXT NOT NULL,
    repo TEXT NOT NULL,
    issue_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    state TEXT NOT NULL,
    source_updated_at INTEGER NOT NULL,
    needs_reconciliation INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (customer_id, repo, issue_id)
  );
  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY,
    customer_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    channel TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'sent', 'rejected', 'uncertain')),
    attempts INTEGER NOT NULL DEFAULT 0,
    available_at INTEGER NOT NULL,
    lease_token TEXT,
    lease_until INTEGER,
    slack_ts TEXT,
    last_error TEXT,
    source TEXT NOT NULL DEFAULT 'composio',
    UNIQUE (customer_id, event_key),
    FOREIGN KEY (customer_id, event_key) REFERENCES deliveries (customer_id, event_key)
  );
  CREATE INDEX IF NOT EXISTS outbox_ready ON outbox (status, available_at);
  CREATE TABLE IF NOT EXISTS quarantine (
    id INTEGER PRIMARY KEY,
    received_at INTEGER NOT NULL,
    webhook_id TEXT,
    reason TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL
  );
`;

export class Store {
  db: DatabaseSync;

  constructor(path = ":memory:") {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // The receiver, worker and dashboard share this file, so wait up to 5 s for a lock
    // and create the tables in one transaction that takes the write lock up front.
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.transaction(() => this.db.exec(SCHEMA));
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // Save a customer's choice of repo and channel, and the Composio triggers watching that repo.
  // Re-running updates the channel; a trigger can never move to a different customer.
  addRoute(route: Route, triggerIds: string[]) {
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO routes (customer_id, repo, slack_channel_id) VALUES (?, ?, ?)
        ON CONFLICT (customer_id, repo) DO UPDATE SET slack_channel_id = excluded.slack_channel_id
      `).run(route.customerId, route.repo, route.slackChannelId);
      for (const triggerId of triggerIds) {
        this.db.prepare("INSERT OR IGNORE INTO triggers VALUES (?, ?, ?)").run(triggerId, route.customerId, route.repo);
        const owner = this.db.prepare("SELECT * FROM triggers WHERE trigger_id = ?").get(triggerId);
        if (owner?.customer_id !== route.customerId || owner?.repo !== route.repo) {
          throw new Error(`Trigger ${triggerId} already belongs to another customer or repo`);
        }
      }
    });
  }

  routeForTrigger(triggerId: string): Route | undefined {
    const row = this.db.prepare(`
      SELECT r.* FROM triggers t JOIN routes r ON r.customer_id = t.customer_id AND r.repo = t.repo
      WHERE t.trigger_id = ?
    `).get(triggerId);
    return row && { customerId: String(row.customer_id), repo: String(row.repo), slackChannelId: String(row.slack_channel_id) };
  }

  quarantine(raw: string, reason: string, webhookId?: string, now = Date.now()): Accepted {
    this.db.prepare("INSERT INTO quarantine (received_at, webhook_id, reason, payload_sha256) VALUES (?, ?, ?, ?)")
      .run(now, webhookId ?? null, reason, sha256(raw));
    return { status: "quarantined", reason };
  }

  // Record the event, update the support record and queue its Slack message, all or nothing.
  accept(route: Route, event: IssueEvent, raw: string, webhookId?: string, now = Date.now()): Accepted {
    return this.transaction(() => {
      const fingerprint = sha256(JSON.stringify({ repo: route.repo, ...event }));
      const previous = this.db.prepare("SELECT fingerprint FROM deliveries WHERE customer_id = ? AND event_key = ?")
        .get(route.customerId, event.key);
      if (previous) {
        // The same event again is a resend, and so is an event Pipedream already sent (see checkpoint.ts).
        // The same key with different content needs a person to look.
        const known = previous.fingerprint === fingerprint || String(previous.fingerprint).startsWith(IMPORTED);
        return known ? { status: "duplicate" } : this.quarantine(raw, "delivery_conflict", webhookId, now);
      }
      this.db.prepare("INSERT INTO deliveries VALUES (?, ?, ?, ?, ?)")
        .run(route.customerId, event.key, fingerprint, webhookId ?? null, now);
      this.saveSnapshot(route, event);
      this.db.prepare(`
        INSERT INTO outbox (customer_id, event_key, channel, text, status, available_at) VALUES (?, ?, ?, ?, 'pending', ?)
      `).run(route.customerId, event.key, route.slackChannelId, messageFor(event), now);
      return { status: "accepted" };
    });
  }

  // Keep the newest state of each issue, even when events arrive out of order
  saveSnapshot(route: Route, event: IssueEvent) {
    const key = [route.customerId, route.repo, event.issueId];
    const old = this.db.prepare("SELECT * FROM issues WHERE customer_id = ? AND repo = ? AND issue_id = ?").get(...key);
    if (!old) {
      this.db.prepare(`
        INSERT INTO issues (customer_id, repo, issue_id, number, title, url, state, source_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(...key, event.number, event.title, event.url, event.state, event.updatedAt);
    } else if (event.updatedAt > Number(old.source_updated_at)) {
      this.db.prepare(`
        UPDATE issues SET number = ?, title = ?, url = ?, state = ?, source_updated_at = ?
        WHERE customer_id = ? AND repo = ? AND issue_id = ?
      `).run(event.number, event.title, event.url, event.state, event.updatedAt, ...key);
    } else if (event.updatedAt === Number(old.source_updated_at) &&
      (event.state !== old.state || event.title !== old.title || event.number !== Number(old.number))) {
      // Two different versions of the issue at the same moment: flag it instead of guessing
      this.db.prepare("UPDATE issues SET needs_reconciliation = 1 WHERE customer_id = ? AND repo = ? AND issue_id = ?").run(...key);
    }
  }

  // Take the next ready message and lease it, so no other worker sends it.
  claim(now = Date.now(), leaseMs = 120_000): Job | null {
    return this.transaction(() => {
      // A worker whose lease ran out may have posted already, so never turn that into a resend
      this.db.prepare(`
        UPDATE outbox SET status = 'uncertain', last_error = 'lease_expired' WHERE status = 'in_flight' AND lease_until <= ?
      `).run(now);
      const row = this.db.prepare(`
        SELECT * FROM outbox WHERE status = 'pending' AND available_at <= ? ORDER BY id LIMIT 1
      `).get(now);
      if (!row) return null;
      const leaseToken = randomUUID();
      this.db.prepare(`
        UPDATE outbox SET status = 'in_flight', attempts = attempts + 1, lease_token = ?, lease_until = ? WHERE id = ?
      `).run(leaseToken, now + leaseMs, row.id);
      return {
        id: Number(row.id), customerId: String(row.customer_id), channel: String(row.channel),
        text: String(row.text), attempts: Number(row.attempts) + 1, leaseToken,
      };
    });
  }

  // Record what happened. Only the worker holding the lease can do this.
  finish(job: Job, outcome: Outcome, now = Date.now()) {
    let status: string = outcome.status;
    let error = outcome.status === "rejected" || outcome.status === "uncertain" ? outcome.error : null;
    let availableAt = now;
    if (outcome.status === "rate_limited") {
      const retry = job.attempts < MAX_ATTEMPTS;
      status = retry ? "pending" : "rejected";
      error = retry ? "rate_limited" : "rate_limit_attempts_exhausted";
      availableAt = now + outcome.retryAfterSeconds * 1000;
    }
    return this.db.prepare(`
      UPDATE outbox SET status = ?, available_at = ?, lease_token = NULL, lease_until = NULL, slack_ts = ?, last_error = ?
      WHERE id = ? AND lease_token = ? AND status IN ('in_flight', 'uncertain')
    `).run(status, availableAt, outcome.status === "sent" ? outcome.ts : null, error, job.id, job.leaseToken).changes;
  }

  // Everything the dashboard and `npm run inspect` show
  inspect() {
    const all = (sql: string) => this.db.prepare(sql).all();
    return {
      routes: all("SELECT * FROM routes"),
      triggers: all("SELECT * FROM triggers"),
      issues: all("SELECT * FROM issues ORDER BY source_updated_at DESC"),
      outbox: all("SELECT id, customer_id, event_key, text, status, attempts, slack_ts, last_error, source FROM outbox ORDER BY id DESC"),
      deliveries: all("SELECT * FROM deliveries ORDER BY received_at DESC"),
      quarantine: all("SELECT * FROM quarantine ORDER BY id DESC"),
    };
  }

  close() {
    this.db.close();
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// The Slack message for an event. Square brackets would break the Markdown link.
export function messageFor(event: Pick<IssueEvent, "action" | "number" | "title" | "url">) {
  const link = `[${event.title.replace(/[[\]]/g, "")}](${event.url})`;
  return event.action === "opened"
    ? `New issue **#${event.number}**: ${link}`
    : `Issue **#${event.number}** ${event.action}: ${link}`;
}
