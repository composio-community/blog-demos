# Pipedream source workflow

This workflow receives a GitHub issue event, updates a support record, sends a Slack notification and stores the receipt. Each customer had their own copy, run through Pipedream Connect with their `external_user_id`. Recreate it with the files below to compare its behavior with the Composio version.

These files are individual workflow steps. They aren't an importable Pipedream export.

## Build the workflow

1. Add the GitHub **New or Updated Issue** trigger in webhook mode, on the customer's repo, and filter its event types to `opened`, `closed` and `reopened`. Pipedream registers the GitHub webhook and checks GitHub's signature, and each event carries GitHub's payload plus its delivery ID under `github_headers`.
2. Add a Node.js step named `update_support_record` using [`update-support-record.mjs`](update-support-record.mjs). Select a new Data Store, and set the customer ID and the destination Slack channel ID.
3. Create a Slack app from [`slack-app-manifest.json`](slack-app-manifest.json), install it in the workspace and invite it to the channel. Its only bot scope is `chat:write`. Save the bot token through Pipedream's **Bot for Slack** connector.
4. Add `post_to_slack` using [`post-to-slack.mjs`](post-to-slack.mjs) and select that connection.
5. Add `record_receipt` using [`record-receipt.mjs`](record-receipt.mjs) and select the same Data Store. It saves Slack's receipt in the shape the Composio app's checkpoint import reads.
6. Deploy, then open, close and reopen a test issue. Check the workflow's executions, the Data Store and the Slack channel.

Keep automatic workflow retries off. A timeout can happen after Slack has accepted a message, so check the channel before replaying a failed `post_to_slack` step.

## Stored state

| Key | Value |
| --- | --- |
| `issue:<customer>:<owner/repo>:<issue id>` | The newest snapshot of the issue |
| `delivery:<GitHub delivery ID>` | `pending` while the step runs, then the confirmed receipt |

This baseline is meant for testing one event at a time. Pipedream [Data Stores aren't transactional](https://pipedream.com/docs/workflows/data-management/data-stores), so the delivery record alone can't stop two runs that happen at the same moment from both posting. Running a single step on its own also skips the earlier duplicate check.

Use the [checkpoint and cutover steps](../README.md#import-confirmed-source-state-and-cut-over) to carry confirmed messages into the Composio version, and keep only one of the two posting for a customer while you switch.

## Where each part went

| On Pipedream | In the Composio app |
| --- | --- |
| GitHub New or Updated Issue trigger | Two triggers per customer from `turnOnAlerts()`: new issues, and closed or reopened ones |
| GitHub's signature check | `composio.triggers.parse()` checking Composio's signature |
| `update_support_record` and the Data Store | `src/receiver.ts` and `src/store.ts`, in one SQLite transaction |
| Bot for Slack connection | The customer's Slack connection, from `connectLink()` |
| `post_to_slack` | The worker, calling `SLACK_SEND_MESSAGE` |
| `record_receipt` | The outbox row, with Slack's message timestamp |
| `external_user_id` | The same ID, used as the Composio user ID |

We wrote these steps against Pipedream's component API and the GitHub trigger's documented event, and we didn't run them on Pipedream.
