# Tests and validation

## Automated checks

From this folder, run:

```bash
npm ci
npm test
npm run typecheck
npm run demo
```

Last run on December 10, 2026 with Node.js 26.9.0, `@composio/core` 0.34.0 and TypeScript 7.0.2: **25 tests passed**, the type check was clean and the demo passed. The tests build webhooks from payloads captured from real Composio triggers, sign them the way Composio does and pass them through the real `composio.triggers.parse`. Slack is replaced by a fake, so nothing calls GitHub, Slack or the Composio API.

| Area | Coverage |
| --- | --- |
| Webhook receiver | Signatures over the raw body, wrong secrets, old timestamps and missing headers, matching events to customers by trigger ID, wrong customers and repos, bad fields, ignored events, body size limit |
| Persistence | Resends and repeated events, conflicting content, out-of-order events, conflicting snapshots with the same timestamp, rollback when queueing fails, two customers on one repo, two connections sharing one database |
| Worker | One send across competing workers, a timeout after Slack accepted the message, Composio and Slack rate limits with a cap on attempts, Slack rejections, unknown failures and mismatched replies, expired leases |
| Checkpoint import | Carrying over a receipt without a resend, closed state, refusing bad or mismatched receipts, repeats, older state and a busy queue, and rolling back a failed import |

## Connected-account testing

On December 10, 2026 the app ran with one test customer, one private GitHub repo and one Slack channel, through a Cloudflare quick tunnel:

- `register-webhook`, `connect` and `routes` worked as written. `routes` turned on both triggers, running it again returned the same two trigger IDs, and after `alerts-off` it turned them back on.
- Opening, closing and reopening one issue produced three Slack messages, one per change, and left the support record `open`. The new issue arrived within 5 seconds, and the close and the reopen arrived 45 and 62 seconds after they happened.
- The new-issue trigger also sent a copy of the reopen, which the receiver ignored.
- Replaying the issue's opened webhook with a fresh signature returned `duplicate` and sent nothing. The receiver's replies through the tunnel took between 34 and 500 ms.
- The fixtures come from webhooks captured during this run, with names and IDs replaced.

The live run also found a bug: the worker couldn't open the database while the receiver was creating it. Creating the tables in one transaction that waits for the lock fixed it, and 60 processes opening new database files at the same time now all succeed.

## Scope of the results

Rate limits, timeouts, expired leases, out-of-order and conflicting events, and a second customer were simulated locally. The checkpoint import was tested locally with synthetic receipts.

We didn't run the Pipedream steps in [`pipedream/`](pipedream/README.md), so there's no live switch from Pipedream to Composio and back in these results. The connected-account run doesn't establish behavior under concurrent production cutover, automatic backfill or exactly-once delivery to Slack.
