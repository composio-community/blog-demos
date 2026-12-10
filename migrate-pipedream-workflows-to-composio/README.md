# Migrate a Pipedream workflow to Composio

This demo rebuilds a customer-facing GitHub-to-Slack workflow on Composio. When an issue in a customer's GitHub repo is opened, closed or reopened, the app updates a support record, and a worker posts the change to that customer's Slack channel. It includes the original Pipedream workflow steps, the Composio version, tests and a local dashboard, and it goes with the guide *Migrating from Pipedream Workflows to Composio*.

## Try the demo without accounts

Use Node.js 24 or newer. From this folder, run:

```bash
npm ci
npm run demo
```

The demo sends signed webhooks in Composio's format, built from real captured payloads, through the real receiver, and a fake Slack stands in for the Slack tool, so you don't need any accounts or keys. It prints what happens at each step and saves its database under `data/demo/`.

Expected results: a resent webhook is caught as a duplicate, an unknown trigger and a bad signature are turned away, an alert Pipedream already sent isn't sent again, a Slack reply that comes back after the timeout stays `uncertain` and isn't resent, and a rate-limited message waits and then goes out.

To run the tests and the type check:

```bash
npm test
npm run typecheck
```

See [test coverage and live validation](VALIDATION.md) for what these checks cover.

## How it works

![Two Composio triggers send GitHub issue events to the app, which records them and queues Slack messages that a worker posts through Composio](architecture.png)

| Component | Responsibility |
| --- | --- |
| [`pipedream/`](pipedream/README.md) | The original workflow steps and how each part maps to this app |
| `src/composio.ts` | Every call to Composio: sessions, connect links, the two GitHub triggers and the Slack message |
| `src/receiver.ts` | Check the webhook signature, find the customer and repo, and record the event |
| `src/store.ts` | Record events, skip duplicates, keep each issue's newest state and queue Slack messages, all in one transaction |
| `src/worker.ts` | Lease queued messages, post them and record what happened, including rate limits and uncertain outcomes |
| `src/checkpoint.ts` | Import Pipedream's confirmed messages without sending them again |
| `src/dashboard.ts` | Show support records and message status locally |

Each customer gets two Composio triggers on their repo. `GITHUB_ISSUE_ADDED_EVENT` sends new issues as a webhook within seconds. `GITHUB_ISSUE_EVENT_OCCURRED_TRIGGER` reads GitHub's issue events every minute and sends closed and reopened ones, with GitHub's event ID and the time of the change, which the app uses to skip duplicates and keep events in order. The new-issue trigger also fires on a reopen, so the receiver ignores that copy and takes the reopen from the issue events trigger.

The receiver never posts to Slack itself. Composio counts a webhook as delivered when your endpoint answers with a 2xx within 3 seconds and resends it otherwise, so the receiver only writes to the database and replies, and the worker posts afterwards.

## Run with GitHub and Slack

You need a Composio project, a test GitHub repo, a Slack workspace with a test channel, and a way to reach your laptop over HTTPS. We used `cloudflared tunnel --url http://localhost:3000`.

### 1. Set up Composio once

Create a Composio project and copy its API key. Then add an auth config for GitHub and one for Slack. Composio's managed apps work for testing, and with your own OAuth app customers see your name on the consent screen.

```bash
cp .env.example .env
```

Fill in `COMPOSIO_API_KEY`, `GITHUB_AUTH_CONFIG_ID` and `SLACK_AUTH_CONFIG_ID`. Start your tunnel to port 3000, then tell Composio where to send events:

```bash
npm run register-webhook -- https://<your-tunnel>
```

Copy the `COMPOSIO_WEBHOOK_SECRET=` line it prints into `.env`. A Composio project has one webhook URL, so this replaces any URL set before. Free tunnel names stop working when the tunnel stops, and Composio then refuses the URL with an "SSRF protection" error, so start a new tunnel and run this again.

### 2. Connect a test customer

```bash
npm run connect -- customer_123
```

Open both links and sign in to GitHub and Slack. Use the same customer ID you passed to Pipedream Connect as `external_user_id`. In a product these links sit behind the "Connect GitHub" and "Connect Slack" buttons on your settings page.

### 3. Pick the repo and channel

```bash
cp fixtures/routes.example.json routes.local.json
```

Set `repo` to `owner/name` and `slackChannelId` to the channel's ID, which Slack shows under channel details > **About**. Then run:

```bash
npm run routes -- routes.local.json
```

This turns on both GitHub triggers for each customer and saves their trigger IDs, which is how the receiver matches an incoming event to a customer and repo. Running it again reuses the same triggers and turns them back on if they were off. Keep `.env` and `routes.local.json` out of git. In a product, these routes come from your settings page.

### 4. Start the app

In three terminals:

```bash
npm start            # receiver at http://localhost:3000/webhooks/composio
npm run worker       # posts queued Slack messages
npm run dashboard    # http://localhost:3001
```

### 5. Open, close and reopen an issue

Open an issue in the test repo, then close it and reopen it. A new issue shows up in Slack within a few seconds, and closes and reopens within a minute or two, since that trigger checks GitHub every minute. The dashboard shows the issue's state and each message. `npm run inspect` prints the whole database, and `npm run worker -- --once` sends one message and stops.

With Composio's managed Slack app, messages are posted as the person who connected Slack. Use your own Slack app in the auth config if you want them to come from a bot.

When you're done, `npm run alerts-off -- customer_123` turns off that customer's triggers, and you can stop the worker and the tunnel.

## Delivery behavior

The receiver records each accepted event, updates the issue and queues its message in one transaction. The worker then sends the message and stores the result.

| Situation | Outcome |
| --- | --- |
| Composio resends a webhook, or the same GitHub event arrives in another webhook | `duplicate`, no new message |
| Same event with different content | Set aside for review |
| An older event arrives after a newer one | The issue keeps the newer state, and the older event's message is still sent |
| Two different versions of an issue with the same timestamp | Flagged for reconciliation |
| The new-issue trigger's copy of a reopen | Ignored, since the reopen comes from the issue events trigger |
| Wrong signature, or a timestamp older than 5 minutes | `401`, nothing saved |
| Unknown trigger, or the customer or repo doesn't match | Set aside, with a `200` so Composio stops resending |
| The database write fails | `503`, so Composio sends it again, up to 3 more times |
| Slack confirms the post | `sent`, with Slack's message timestamp |
| Composio or Slack rate limit | Sent again after the wait (Composio's `Retry-After`, or 30 seconds for Slack), up to 5 attempts in all |
| Known auth or permission rejection from Slack | `rejected`, kept for someone to fix |
| Timeout, unknown error, a reply that doesn't match, or a worker whose lease ran out | `uncertain`, never resent on its own |

For an `uncertain` message, check the channel before sending it again, since it may already be there. Composio's logs show the tool call too. To resend a message, set its `status` back to `pending` in `data/app.sqlite` and the worker picks it up.

## Import confirmed source state and cut over

Pause the customer's Pipedream workflow, let any running execution finish and stop this app's worker. Then send or reconcile anything still pending, in flight or uncertain before importing.

The Pipedream workflow's `record_receipt` step saves one receipt for every message it confirmed. Copy the ones you need into `checkpoint.local.json`, using your real values:

```json
[
  {
    "customerId": "customer_123",
    "repo": "your-org/your-test-repo",
    "deliveryId": "5f0c2d10-b6e1-11f1-8a4c-6f3e2a1b9c00",
    "action": "opened",
    "issueId": "3456789044",
    "number": 44,
    "title": "Password reset email never arrives",
    "url": "https://github.com/your-org/your-test-repo/issues/44",
    "state": "open",
    "updatedAt": "2026-12-09T16:20:00Z",
    "receipt": { "channel": "C0123456789", "ts": "1796833200.000100" }
  }
]
```

Check the receipts in Slack, then import them:

```bash
npm run import-checkpoint -- checkpoint.local.json
```

The importer saves each issue's state, the delivery and the confirmed receipt without calling Slack. It refuses receipts with a bad field, a channel that doesn't match the customer's route, an event that's already recorded, an older or conflicting issue state, and a queue that still has work in it. An imported `opened` receipt uses the same key as Composio's new-issue event, so if Composio delivers that issue too, it's a duplicate. Closed and reopened events can't be matched across the two systems, so keep only one of them posting for a customer at a time.

When switching a customer over:

1. Note when the switch starts, and keep only one notification sender active. Pipedream and Composio watch GitHub separately, so the same change reaches each of them as a different event.
2. Turn on the Composio route with `npm run routes` and start the worker. Then check GitHub for changes during the pause, using a time window that overlaps it.
3. Update records for changes from that window without sending notifications again, and compare receipts before sending a missing one.

The importer handles confirmed events one by one. For a full migration you'd add a backfill job, since an issue's current state can't rebuild every change in between.

To roll back, run `npm run alerts-off -- <customerId>`, stop and drain the worker, reconcile state in Pipedream and turn the Pipedream workflow back on. After March 31, 2027 there's no Pipedream to roll back to, so keep an earlier deployment of this app instead.

## Customize the integration

Edit `messageFor()` in `src/store.ts` to change the message, and `postToSlack()` in `src/composio.ts` to call a different tool. Look up tool names and inputs in the [toolkits catalog](https://docs.composio.dev/toolkits), and keep the worker's `sent`, `rate_limited`, `rejected` and `uncertain` outcomes if you change how results are read.

To watch other issue events, such as labels or assignments, add them to `event_types` in `turnOnAlerts()` and to the receiver's list of handled events.

## Adapting this example for production

The demo uses SQLite on one machine and routes loaded from a file. Add your own customer onboarding, hosting, monitoring, data retention and recovery before serving customers. The example doesn't promise exactly-once Slack posts or backfill missed changes.

- Swap SQLite for your own database. The tables in `src/store.ts` show what to keep.
- Replace `routes.local.json` with your settings page: `connectLink()` behind the connect buttons, and `turnOnAlerts()` when the customer picks a repo.
- `receive()` only needs the raw body and headers, so it fits in a Next.js route handler or any other web framework.
- Run the worker from your job runner, and give someone a way to look at `rejected` and `uncertain` messages.
- The dashboard has no login, so keep it on your own machine.

See Composio's docs on [triggers](https://docs.composio.dev/docs/triggers.md), [receiving events](https://docs.composio.dev/docs/setting-up-triggers/subscribing-to-events.md) and [sessions](https://docs.composio.dev/docs/sessions.md).
