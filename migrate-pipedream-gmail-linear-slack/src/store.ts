// The app's own database: which team owns which Gmail trigger, every email accepted, one support
// ticket per Gmail thread (and its Linear issue), and the outbox of work for the worker.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Route = { teamId: string; linearTeamId: string; slackChannelId: string };

// One email, as read from the Gmail trigger or a Pipedream receipt
export type Email = {
  messageId: string;
  threadId: string;
  from: string;
  subject: string;
  body: string;
  receivedAt: number; // ms
};

// Each job has two stages: write to Linear (new issue, or a comment for a reply), then post to Slack.
// Replies stop after Linear, since the team already has the thread in Linear.
export type Job = {
  id: number;
  teamId: string;
  kind: "issue" | "comment";
  stage: "linear" | "slack";
  attempts: number;
  leaseToken: string;
  linearTeamId: string;
  channel: string;
  issueUuid: string;
  issue: { identifier: string; url: string } | null; // set once the Linear issue exists
  commentUuid: string | null;
  title: string;
  body: string;
  from: string;
};

export type Outcome =
  | { status: "done"; issue?: { identifier: string; url: string }; ts?: string }
  | { status: "retry"; retryAfterSeconds: number; error: string }
  | { status: "rejected" | "uncertain"; error: string };

export type Accepted = { status: "accepted" | "duplicate" } | { status: "quarantined"; reason: string };

export const MAX_ATTEMPTS = 5;
export const IMPORTED = "imported-from-pipedream:"; // marks emails carried over by the checkpoint import

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS routes (
    team_id TEXT PRIMARY KEY,
    linear_team_id TEXT NOT NULL,
    slack_channel_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS triggers (
    trigger_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES routes (team_id)
  );
  CREATE TABLE IF NOT EXISTS deliveries (
    team_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    webhook_id TEXT,
    received_at INTEGER NOT NULL,
    PRIMARY KEY (team_id, message_id)
  );
  CREATE TABLE IF NOT EXISTS tickets (
    team_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    customer TEXT NOT NULL,
    linear_issue_uuid TEXT NOT NULL UNIQUE,
    linear_identifier TEXT,
    linear_url TEXT,
    emails INTEGER NOT NULL DEFAULT 1,
    last_email_at INTEGER NOT NULL,
    PRIMARY KEY (team_id, thread_id)
  );
  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY,
    team_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('issue', 'comment')),
    stage TEXT NOT NULL CHECK (stage IN ('linear', 'slack')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'done', 'rejected', 'uncertain')),
    attempts INTEGER NOT NULL DEFAULT 0,
    available_at INTEGER NOT NULL,
    lease_token TEXT,
    lease_until INTEGER,
    comment_uuid TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    sender TEXT NOT NULL,
    slack_ts TEXT,
    last_error TEXT,
    source TEXT NOT NULL DEFAULT 'composio',
    UNIQUE (team_id, message_id),
    FOREIGN KEY (team_id, message_id) REFERENCES deliveries (team_id, message_id)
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

  // Save the team's Linear team and Slack channel, and the Gmail trigger watching its inbox.
  // Re-running updates them; a trigger can never move to a different team.
  addRoute(route: Route, triggerIds: string[]) {
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO routes (team_id, linear_team_id, slack_channel_id) VALUES (?, ?, ?)
        ON CONFLICT (team_id) DO UPDATE SET linear_team_id = excluded.linear_team_id, slack_channel_id = excluded.slack_channel_id
      `).run(route.teamId, route.linearTeamId, route.slackChannelId);
      for (const triggerId of triggerIds) {
        this.db.prepare("INSERT OR IGNORE INTO triggers VALUES (?, ?)").run(triggerId, route.teamId);
        const owner = this.db.prepare("SELECT team_id FROM triggers WHERE trigger_id = ?").get(triggerId);
        if (owner?.team_id !== route.teamId) throw new Error(`Trigger ${triggerId} already belongs to another team`);
      }
    });
  }

  routeForTrigger(triggerId: string): Route | undefined {
    const row = this.db.prepare(`
      SELECT r.* FROM triggers t JOIN routes r ON r.team_id = t.team_id WHERE t.trigger_id = ?
    `).get(triggerId);
    return row && { teamId: String(row.team_id), linearTeamId: String(row.linear_team_id), slackChannelId: String(row.slack_channel_id) };
  }

  quarantine(raw: string, reason: string, webhookId?: string, now = Date.now()): Accepted {
    this.db.prepare("INSERT INTO quarantine (received_at, webhook_id, reason, payload_sha256) VALUES (?, ?, ?, ?)")
      .run(now, webhookId ?? null, reason, sha256(raw));
    return { status: "quarantined", reason };
  }

  // Record the email, open or update its ticket and queue the Linear work, all or nothing.
  // The first email in a thread becomes a Linear issue; later ones become comments on it.
  accept(route: Route, email: Email, raw: string, webhookId?: string, now = Date.now()): Accepted {
    return this.transaction(() => {
      const fingerprint = sha256(JSON.stringify(email));
      const previous = this.db.prepare("SELECT fingerprint FROM deliveries WHERE team_id = ? AND message_id = ?")
        .get(route.teamId, email.messageId);
      if (previous) {
        // The same email again is a resend, and so is one Pipedream already handled (see checkpoint.ts).
        // The same message ID with different content needs a person to look.
        const known = previous.fingerprint === fingerprint || String(previous.fingerprint).startsWith(IMPORTED);
        return known ? { status: "duplicate" } : this.quarantine(raw, "delivery_conflict", webhookId, now);
      }
      this.db.prepare("INSERT INTO deliveries VALUES (?, ?, ?, ?, ?)").run(route.teamId, email.messageId, fingerprint, webhookId ?? null, now);

      const ticket = this.db.prepare("SELECT * FROM tickets WHERE team_id = ? AND thread_id = ?").get(route.teamId, email.threadId);
      if (ticket) {
        this.db.prepare(`
          UPDATE tickets SET emails = emails + 1, last_email_at = max(last_email_at, ?) WHERE team_id = ? AND thread_id = ?
        `).run(email.receivedAt, route.teamId, email.threadId);
      } else {
        // The Linear issue's ID is chosen now, so retries in the worker can never create a second issue
        this.db.prepare(`
          INSERT INTO tickets (team_id, thread_id, subject, customer, linear_issue_uuid, last_email_at) VALUES (?, ?, ?, ?, ?, ?)
        `).run(route.teamId, email.threadId, email.subject, email.from, randomUUID(), email.receivedAt);
      }
      this.db.prepare(`
        INSERT INTO outbox (team_id, message_id, thread_id, kind, stage, status, available_at, comment_uuid, title, body, sender)
        VALUES (?, ?, ?, ?, 'linear', 'pending', ?, ?, ?, ?, ?)
      `).run(route.teamId, email.messageId, email.threadId, ticket ? "comment" : "issue", now,
        ticket ? randomUUID() : null, email.subject, email.body, email.from);
      return { status: "accepted" };
    });
  }

  // Take the next ready job and lease it, so no other worker runs it.
  // A reply waits until its thread's Linear issue exists.
  claim(now = Date.now(), leaseMs = 120_000): Job | null {
    return this.transaction(() => {
      // A worker whose lease ran out may have finished the step already
      this.db.prepare(`
        UPDATE outbox SET status = 'uncertain', last_error = 'lease_expired' WHERE status = 'in_flight' AND lease_until <= ?
      `).run(now);
      const row = this.db.prepare(`
        SELECT o.*, t.linear_issue_uuid, t.linear_identifier, t.linear_url, r.linear_team_id, r.slack_channel_id
        FROM outbox o
        JOIN tickets t ON t.team_id = o.team_id AND t.thread_id = o.thread_id
        JOIN routes r ON r.team_id = o.team_id
        WHERE o.status = 'pending' AND o.available_at <= ?
          AND (o.kind = 'issue' OR t.linear_identifier IS NOT NULL)
        ORDER BY o.id LIMIT 1
      `).get(now);
      if (!row) return null;
      const leaseToken = randomUUID();
      this.db.prepare(`
        UPDATE outbox SET status = 'in_flight', attempts = attempts + 1, lease_token = ?, lease_until = ? WHERE id = ?
      `).run(leaseToken, now + leaseMs, row.id);
      return {
        id: Number(row.id), teamId: String(row.team_id), kind: row.kind as Job["kind"], stage: row.stage as Job["stage"],
        attempts: Number(row.attempts) + 1, leaseToken, linearTeamId: String(row.linear_team_id),
        channel: String(row.slack_channel_id), issueUuid: String(row.linear_issue_uuid),
        issue: row.linear_identifier ? { identifier: String(row.linear_identifier), url: String(row.linear_url) } : null,
        commentUuid: row.comment_uuid ? String(row.comment_uuid) : null,
        title: String(row.title), body: String(row.body), from: String(row.sender),
      };
    });
  }

  // Record what happened to the job's current stage. Only the worker holding the lease can do this.
  finish(job: Job, outcome: Outcome, now = Date.now()) {
    return this.transaction(() => {
      const owned = this.db.prepare(`
        SELECT 1 FROM outbox WHERE id = ? AND lease_token = ? AND status IN ('in_flight', 'uncertain')
      `).get(job.id, job.leaseToken);
      if (!owned) return 0;

      if (outcome.status === "done" && outcome.issue) {
        this.db.prepare("UPDATE tickets SET linear_identifier = ?, linear_url = ? WHERE linear_issue_uuid = ?")
          .run(outcome.issue.identifier, outcome.issue.url, job.issueUuid);
      }
      // A new issue moves on to its Slack stage. Everything else is finished, retried later or left for a person.
      const nextStage = outcome.status === "done" && job.kind === "issue" && job.stage === "linear";
      const outOfAttempts = outcome.status === "retry" && job.attempts >= MAX_ATTEMPTS;
      const status = nextStage ? "pending" : outcome.status === "retry" ? (outOfAttempts ? "rejected" : "pending") : outcome.status;
      const error = outcome.status === "done" ? null : outOfAttempts ? `gave up after ${MAX_ATTEMPTS} attempts: ${outcome.error}` : outcome.error;
      this.db.prepare(`
        UPDATE outbox SET stage = ?, status = ?, attempts = ?, available_at = ?, lease_token = NULL, lease_until = NULL,
          slack_ts = coalesce(?, slack_ts), last_error = ?
        WHERE id = ?
      `).run(
        nextStage ? "slack" : job.stage, status, nextStage ? 0 : job.attempts,
        now + (outcome.status === "retry" ? outcome.retryAfterSeconds * 1000 : 0),
        outcome.status === "done" ? outcome.ts ?? null : null, error, job.id,
      );
      return 1;
    });
  }

  // Everything the dashboard and `npm run inspect` show
  inspect() {
    const all = (sql: string) => this.db.prepare(sql).all();
    return {
      routes: all("SELECT * FROM routes"),
      triggers: all("SELECT * FROM triggers"),
      tickets: all("SELECT * FROM tickets ORDER BY last_email_at DESC"),
      outbox: all("SELECT id, team_id, message_id, thread_id, kind, stage, status, attempts, slack_ts, last_error, source FROM outbox ORDER BY id DESC"),
      deliveries: all("SELECT * FROM deliveries ORDER BY received_at DESC"),
      quarantine: all("SELECT * FROM quarantine ORDER BY id DESC"),
    };
  }

  close() {
    this.db.close();
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// The Slack message for a new support email. Square brackets would break the Markdown link.
export function slackMessageFor(job: Pick<Job, "from" | "title">, issue: { identifier: string; url: string }) {
  return `New support email from **${job.from}**: [${issue.identifier} ${job.title.replace(/[[\]]/g, "")}](${issue.url})`;
}
