# Migrate a Gmail to Linear and Slack workflow to Composio

This example rebuilds a support team's Pipedream workflow on Composio. When a customer emails the team's support inbox, the app opens a Linear issue and posts it to the team's Slack channel. When the customer replies in the same thread, the reply is added to that Linear issue as a comment. It includes the original Pipedream workflow steps, the Composio version and a local dashboard, and it goes with the guide *Migrating from Pipedream Workflows to Composio*.

## How it works

![The Gmail trigger sends new emails to the app, which records them and queues jobs that a worker sends to Linear and Slack through Composio](architecture.png)

| Component | Responsibility |
| --- | --- |
| [`pipedream/`](pipedream/README.md) | The original workflow steps and how each part maps to this app |
| `src/composio.ts` | Every call to Composio: the team's session, connect links, the Gmail trigger, Linear and Slack |
| `src/receiver.ts` | Check the webhook signature, find the team and record the email |
| `src/store.ts` | Record emails, skip duplicates, keep one ticket per Gmail thread and queue jobs, all in one transaction |
| `src/worker.ts` | Send each job to Linear and then Slack, and record what happened |
| `src/checkpoint.ts` | Import the emails Pipedream already handled, and their Linear issues, without writing anything |
| `src/dashboard.ts` | Show tickets and job status locally |

Each Gmail thread is one ticket and one Linear issue. The first email in a thread becomes an issue and a Slack message, and later emails become comments on that issue, without the quoted earlier email.

The app picks each Linear issue's ID before it calls Linear, and Linear refuses a second issue with the same ID. So when a call times out or its answer is lost, the worker can try again, and if the issue already exists it looks it up instead of making another. Slack has no such ID, so an unclear Slack result is left for a person to check.

The receiver never calls Linear or Slack itself. Composio counts a webhook as delivered when your endpoint answers with a 2xx within 3 seconds and resends it otherwise, so the receiver only writes to the database and replies, and the worker does the rest.

## Run with Gmail, Linear and Slack

You need Node.js 24 or newer, a Composio project, a support inbox in Gmail, a Linear workspace, a Slack workspace with a channel for the team, and a way to reach your laptop over HTTPS. We used `cloudflared tunnel --url http://localhost:3000`.

### 1. Set up Composio once

Create a Composio project and copy its API key. Then add auth configs for Gmail, Linear and Slack. Composio's managed apps work for testing.

```bash
npm ci
cp .env.example .env
```

Fill in `COMPOSIO_API_KEY` and the three auth config IDs. Start your tunnel to port 3000, then tell Composio where to send events:

```bash
npm run register-webhook -- https://<your-tunnel>
```

Copy the `COMPOSIO_WEBHOOK_SECRET=` line it prints into `.env`. A Composio project has one webhook URL, so this replaces any URL set before.

### 2. Connect the team's accounts

```bash
npm run connect -- acme-support-team
```

Open the three links and sign in to the support inbox's Gmail, the team's Linear and Slack. The team ID is the Composio user ID that owns these connections. On Pipedream Connect it was your `external_user_id`.

### 3. Pick the inbox, Linear team and Slack channel

```bash
cp fixtures/routes.example.json routes.local.json
npm run linear-teams -- acme-support-team
```

In `routes.local.json`, set `gmailQuery` to the Gmail search that matches the support inbox, such as `to:support@yourco.com`, `linearTeamId` to a team ID from the list above and `slackChannelId` to the channel's ID, which Slack shows under channel details > **About**. Then run:

```bash
npm run routes -- routes.local.json
```

This turns on the Gmail trigger and saves its ID, which is how the receiver matches an incoming email to the team. Running it again reuses the trigger.

### 4. Start the app

In three terminals:

```bash
npm start            # receiver at http://localhost:3000/webhooks/composio
npm run worker       # sends jobs to Linear and Slack
npm run dashboard    # http://localhost:3001
```

### 5. Send an email and a reply

Email the support inbox, then reply in the same thread. Within about half a minute the email shows up as a Linear issue with a Slack message linking to it, and the reply shows up as a comment on that issue. `npm run inspect` prints the whole database.

When you're done, `npm run inbox-off -- acme-support-team` turns off the Gmail trigger.

## Delivery behavior

| Situation | Outcome |
| --- | --- |
| Composio resends a webhook, or the same email arrives in another webhook | `duplicate`, nothing new queued |
| Same email ID with different content | Set aside for review |
| Wrong signature, or a timestamp older than 5 minutes | `401`, nothing saved |
| Unknown trigger, or the team doesn't match | Set aside, with a `200` so Composio stops resending |
| The database write fails | `503`, so Composio sends it again, up to 3 more times |
| A reply arrives before its thread's issue exists | Waits until the issue is created |
| Linear doesn't answer, times out or rate limits | Tried again in 30 seconds (or after Composio's `Retry-After`), up to 5 attempts in all |
| Linear refuses the request, for example a wrong team | `rejected`, kept for someone to fix |
| Slack confirms the post | `done`, with Slack's message timestamp |
| Slack rate limit | Tried again in 30 seconds, up to 5 attempts in all |
| Slack says the channel or token is gone | `rejected`, kept for someone to fix |
| Slack timeout or unknown error, or a worker whose lease ran out | `uncertain`, never sent again on its own |

To run a job again, set its `status` back to `pending` in `data/app.sqlite` and the worker picks it up. For a Linear step this is always safe, since the worker finds the issue if it was already made.

## Import confirmed source state and cut over

Pause the team's Pipedream workflow, let any running execution finish and stop this app's worker. Then finish or reconcile anything still pending, in flight or uncertain before importing.

The Pipedream workflow's `record_receipt` step saves one receipt for every email it handled. Copy them into `checkpoint.local.json`, using [`fixtures/checkpoint.example.json`](fixtures/checkpoint.example.json) as the shape, and import them:

```bash
npm run import-checkpoint -- checkpoint.local.json
```

The importer saves each email and the Linear issue its thread belongs to, without writing to Linear or Slack. It refuses receipts with a bad field, a Slack channel that doesn't match the route, an email that's already recorded, a thread that's already tied to a different issue and a queue that still has work in it.

Pipedream and Composio both see the same Gmail message ID, so if Composio delivers an email Pipedream already handled, it's a duplicate. After the import, a customer's reply in an older thread becomes a comment on the issue Pipedream made.

To switch, run `npm run routes` and start the worker, then turn off the Pipedream workflow. To roll back, run `npm run inbox-off -- <teamId>`, stop the worker and turn the Pipedream workflow back on.

## Customize the integration

Edit `slackMessageFor()` in `src/store.ts` to change the Slack message, and the `tools` in `src/run-worker.ts` to change what goes into the Linear issue and comments. The Linear calls in `src/composio.ts` use Composio's `LINEAR_RUN_QUERY_OR_MUTATION` tool so they can pass the ID the app chose. Look up other tools in the [toolkits catalog](https://docs.composio.dev/toolkits).

## Adapting this example for production

- Swap SQLite for your own database. The tables in `src/store.ts` show what to keep.
- `receive()` only needs the raw body and headers, so it fits in a Next.js route handler or any other web framework.
- Run the worker from your job runner, and give someone a way to look at `rejected` and `uncertain` jobs.
- Composio masks values in tool results that look like secrets. Linear's issue URL includes the title, so an issue about a "password" comes back masked, which is why the app builds the link from the workspace key and the issue's identifier.
- The dashboard has no login, so keep it on your own machine.

See Composio's docs on [triggers](https://docs.composio.dev/docs/triggers.md), [receiving events](https://docs.composio.dev/docs/setting-up-triggers/subscribing-to-events.md) and [sessions](https://docs.composio.dev/docs/sessions.md).
