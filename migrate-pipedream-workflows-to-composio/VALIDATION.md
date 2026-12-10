# Validation

On December 10, 2026 the app ran with Node.js 26.9.0 and `@composio/core` 0.34.0, one test customer, one private GitHub repo and one Slack channel, through a Cloudflare quick tunnel:

- `register-webhook`, `connect` and `routes` worked as written. `routes` turned on both triggers, running it again returned the same two trigger IDs, and after `alerts-off` it turned them back on.
- Opening, closing and reopening one issue produced three Slack messages, one per change, and left the support record `open`. The new issue arrived within 5 seconds, and the close and the reopen arrived 45 and 62 seconds after they happened.
- The new-issue trigger also sent a copy of the reopen, which the receiver ignored.
- Replaying the issue's opened webhook with a fresh signature returned `duplicate` and sent nothing. The receiver's replies through the tunnel took between 34 and 500 ms.

The run also found a bug: the worker couldn't open the database while the receiver was creating it. Creating the tables in one transaction that waits for the lock fixed it, and 60 processes opening new database files at the same time now all succeed.

`npm run typecheck` passes.

## Not covered

- Rate limits, timeouts, expired leases, out-of-order and conflicting events, and a second customer didn't come up in the live run.
- The checkpoint import wasn't run against real Pipedream receipts.
- We didn't run the Pipedream steps in [`pipedream/`](pipedream/README.md), so there's no live switch from Pipedream to Composio and back.
- None of this establishes behavior under a concurrent production cutover, automatic backfill or exactly-once delivery to Slack.
