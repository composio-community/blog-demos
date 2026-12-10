# Validation

On December 10, 2026 the app ran with Node.js 26.9.0 and `@composio/core` 0.34.0, one team, one Gmail inbox, one Linear workspace and one Slack channel, through a Cloudflare quick tunnel:

- `connect`, `linear-teams` and `routes` worked as written, and `routes` turned on the Gmail trigger.
- Linear accepted an issue ID chosen by the app, refused a second issue with the same ID ("Entity Issue with id … already exists") and returned the issue when looked up by that ID.
- A new email reached the receiver 7 seconds after it was sent. The reply in the same thread arrived the same way and became a comment holding only the new text, without the quoted earlier email.
- Re-sending a captured webhook with a fresh signature was accepted the first time and returned `duplicate` the second time, in 45 ms. Linear got one issue and Slack one message.

The run found a bug. The first issue's title mentioned a password, Composio masked Linear's URL for it as `***REDACTED***`, and the worker couldn't confirm the issue. It tried five times, Linear refused each repeat because of the chosen ID, and the job stopped. Building the link from the workspace key fixed it. After setting the job back to `pending`, the worker found the existing issue, posted to Slack and added the reply as a comment, and Linear still had exactly one issue for that email.

`npm run typecheck` passes.

## Not covered

- Rate limits, timeouts, expired leases and a reply arriving before its issue didn't come up in the live run.
- The checkpoint import wasn't run against real Pipedream receipts.
- We didn't run the Pipedream steps in [`pipedream/`](pipedream/README.md), so there's no live switch from Pipedream to Composio and back.
- None of this establishes behavior under a concurrent production cutover or exactly-once delivery to Slack.
