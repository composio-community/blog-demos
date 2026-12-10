# Pipedream source workflow

This workflow watches a support inbox, opens a Linear issue for each new email thread, posts it to Slack and stores a receipt. Replies in a thread become comments on its issue. The files here are the workflow's steps, written as code, and they aren't an importable Pipedream export.

## Build the workflow

1. Add the Gmail **New Email Matching Search** trigger and set its search to the support inbox, for example `to:support@yourco.com`. Each event is the Gmail API message.
2. Add a Node.js step named `write_to_linear` using [`write-to-linear.mjs`](write-to-linear.mjs). Connect Linear with an API key, select a new Data Store and set the team ID and the Linear team ID.
3. Create a Slack app from [`slack-app-manifest.json`](slack-app-manifest.json), install it and invite it to the channel. Its only bot scope is `chat:write`. Save the bot token through Pipedream's **Bot for Slack** connector.
4. Add `post_to_slack` using [`post-to-slack.mjs`](post-to-slack.mjs), select that connection and set the channel ID.
5. Add `record_receipt` using [`record-receipt.mjs`](record-receipt.mjs) and select the same Data Store.
6. Deploy, then email the inbox and reply in the same thread. Check the executions, the Data Store, Linear and Slack.

Keep automatic workflow retries off. Linear and Slack calls here have no ID to stop a retry from writing twice.

## Stored state

| Key | Value |
| --- | --- |
| `thread:<Gmail thread ID>` | The thread's Linear issue: `id`, `identifier` and `url` |
| `email:<Gmail message ID>` | The receipt, in the shape the Composio app's checkpoint import reads |

Pipedream [Data Stores aren't transactional](https://pipedream.com/docs/workflows/data-management/data-stores), so two runs at the same moment can both create an issue for one thread.

## Where each part went

| On Pipedream | In the Composio app |
| --- | --- |
| Gmail New Email Matching Search trigger | `GMAIL_NEW_GMAIL_MESSAGE`, turned on by `turnOnInbox()` with the same search |
| `write_to_linear` and the Data Store | `src/store.ts` for the thread and email records, and the worker's Linear step |
| Linear API key | The team's Linear connection, from `connectLink()` |
| `post_to_slack` | The worker's Slack step, calling `SLACK_SEND_MESSAGE` |
| `record_receipt` | The outbox row, with Slack's message timestamp |

We wrote these steps against Pipedream's component API and the Gmail trigger's documented event, and we didn't run them on Pipedream.
