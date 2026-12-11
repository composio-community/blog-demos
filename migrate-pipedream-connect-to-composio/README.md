# Migrate from Pipedream Connect to Composio

One small app, built twice: first on [Pipedream Connect](https://pipedream.com/docs/connect), then on [Composio](https://docs.composio.dev). Compare the two folders to see what changes when you move an embedded integration from one to the other.

The app: each customer connects GitHub and Linear, and every new GitHub issue in their repository becomes a Linear issue in the team they picked.

| Part of the app | `before-pipedream/` | `after-composio/` |
| --- | --- | --- |
| Act as a user | `externalUserId` and the account ID on every call | A session per user, with their accounts pinned |
| Connect an account | `tokens.create` + Connect Link | `session.authorize` |
| Team picker | `proxy.post` to Linear's GraphQL API | `session.proxyExecute`, same query |
| New-issue trigger | `triggers.deploy` of `github-new-or-updated-issue`, one webhook URL and signing key per trigger | `triggers.create` of `GITHUB_ISSUE_ADDED_EVENT`, one webhook URL and secret per project |
| Create the Linear issue | `actions.run` of `linear-create-issue` | `session.execute` of `LINEAR_CREATE_LINEAR_ISSUE` |
| Verify a delivery | HMAC check of `x-pd-signature`, by hand | `composio.triggers.parse` |

Three shared pieces make the migration safe:

- `provider.mjs` holds the flag that decides which platform serves each user, so both can run side by side.
- `ledger.mjs` records which GitHub issues already have a Linear issue for each user. Both receivers claim an issue there before creating anything, so no issue is handled twice.
- `after-composio/reconcile.mjs` finds issues that never arrived as a webhook and creates them.

For Pipedream *workflows*, see [migrate-pipedream-workflows-to-composio](../migrate-pipedream-workflows-to-composio).

## What you need

- Node.js 22.13 or newer
- A Pipedream project with a Connect OAuth client, and a Composio project with an API key
- A GitHub repository you administer and a Linear workspace, both safe to test in
- A public HTTPS URL that forwards to your machine, for example from `cloudflared` or `ngrok`

```bash
npm ci
cp .env.example .env   # then fill in the values
```

Every command below takes `--user`, the ID of your own customer. Use the same value on both platforms: Pipedream calls it the external user ID, Composio the user ID.

## Run the Pipedream version

```bash
# 1. Print a Connect Link for each app and open it in a browser
npm run before:connect -- --user demo-user-1 --app github
npm run before:connect -- --user demo-user-1 --app linear

# 2. Pick the Linear team and deploy the GitHub trigger
npm run before:setup -- --user demo-user-1 --repo owner/name \
    --webhook-url https://<your-host>/webhooks/pipedream

# 3. Start the receiver
npm run before:start
```

Open an issue in the repository. The receiver logs the Linear issue it created.

## Run the Composio version

```bash
# 1. Print a connect link for each app and open it in a browser
npm run after:connect -- --user demo-user-1 --app github
npm run after:connect -- --user demo-user-1 --app linear

# 2. Register the project's webhook URL, once. Put the printed secret in .env
npm run after:webhook -- --url https://<your-host>/webhooks/composio

# 3. Pick the Linear team and create the GitHub trigger
npm run after:setup -- --user demo-user-1 --repo owner/name

# 4. Switch the user to Composio and start the receiver
npm run switch -- --user demo-user-1 --to composio
npm run after:start

# 5. Catch anything the webhook missed. Add --dry-run to list without creating
npm run after:reconcile
```

A Composio project has one webhook subscription. Step 2 replaces any URL already registered, so use a test project.

### Why the reconciliation job exists

Composio retries a failed delivery four times over about 15 seconds, then stops. An issue opened while your receiver is down for longer never arrives. Pipedream redelivered in the same situation, so an app that leaned on that needs a replacement.

`after-composio/reconcile.mjs` lists the repository's issues created since the trigger was set up, skips the ones in the ledger, and creates the rest. Run it on a schedule and after every outage. It only handles users who have been switched to Composio.

## Run both during a migration

Users stay on Pipedream until you switch them. While both triggers exist, both platforms deliver every event, and each receiver acts only on the users assigned to it.

```bash
PORT=3408 npm run before:start
PORT=3409 npm run after:start
npm run switch -- --user demo-user-1 --to composio    # or --to pipedream to roll back
```

Route `/webhooks/pipedream` and `/webhooks/composio` on your public URL to the two ports.

## Serve more than one customer

Run the connect and setup steps once per customer, each with its own `--user`. The switch, the Linear team and the ledger are all kept per user, so customers move to Composio one at a time, and two customers who watch the same repository each get their own Linear issue.

```bash
npm run after:setup -- --user customer-a --repo acme/app --team APP
npm run after:setup -- --user customer-b --repo acme/app --team OPS   # the same repository
npm run switch -- --user customer-a --to composio                     # customer-b stays on Pipedream
```

The Composio receiver also checks that each event's user ID matches the user who owns its trigger, and drops the event when they differ.

## What changes in your code

- **Users reconnect.** Pipedream does not return stored credentials, so each user connects each app again through Composio.
- **IDs change.** Accounts go from `apn_...` to `ca_...`, and triggers from `dc_...` to `ti_...`. Keep both until a user is switched.
- **Arguments are renamed.** `teamId` becomes `team_id`, and the account moves out of `configuredProps` into the session.
- **Calls go through a session.** `sessionFor` in `after-composio/client.mjs` opens one for the route's user and pins the accounts picked at setup, so a user with two Linear accounts still gets the right one. The session also picks the toolkit version, so there is nothing to pin.
- **Failures arrive two ways.** A failed tool call returns `resultType: "failed"` with the reason in `error`, and does not throw. Pinning an account that belongs to another user throws when the session is created.
- **The event payload is different.** Pipedream forwards GitHub's webhook body (`issue.title`, `issue.body`). Composio sends its own shape (`data.title`, `data.description`).
- **Keep the action filter.** `GITHUB_ISSUE_ADDED_EVENT` also fires when an issue is reopened, with `data.action` set to `"reopened"`. Without the check, every reopen creates another Linear issue.
- **One webhook URL and secret for the whole project.** Route events by `metadata.trigger_id`, not by URL.
- **No prop reload step.** Pipedream's GitHub trigger fails to deploy with a 422 unless you call `reloadProps` first.

## What was tested

Both versions were run against live GitHub and Linear accounts on December 11, 2026, with `@pipedream/sdk` 3.4.0 and `@composio/core` 0.34.0, in Pipedream's development environment. The multi-customer checks used two customers, each with its own repository and Linear team.

| Check | Result |
| --- | --- |
| New issue creates one Linear issue, on each platform | Passed |
| Unsigned or altered delivery | Rejected with 401 on both |
| Both receivers running, user on Pipedream, then switched | One Linear issue each time, from the assigned platform |
| Same Composio delivery sent twice | Second one answered `duplicate` |
| Receiver answers 500 to Composio | 4 attempts, about 2, 4 and 8 seconds apart, then none |
| Receiver unreachable for 40 seconds | Composio did not redeliver. Pipedream did, about 25 seconds after it came back |
| Reconciliation after those failures | Created the 3 missed issues, and nothing on a second run |
| Reconciliation after a normal delivery | Created nothing |
| Issue closed, then reopened | Composio sent nothing on close and one `reopened` event on reopen. The receiver ignored it |
| Event from another trigger in the project | Answered `202`, Composio retried it 3 more times, like a failure. Answered `200`, it arrived once |
| `include_credentials` on Pipedream accounts | No credentials returned, for OAuth and API-key accounts, in development and production |
| Two customers on Composio, one new issue in each repository | Each Linear issue landed only in its own customer's team |
| One customer on Pipedream and one on Composio, issues opened together | Each issue came once, from that customer's platform |
| Two customers watching the same repository | Each got its own Linear issue |
| Signed event with one customer's trigger ID and the other's user ID | Answered `unknown_trigger`, nothing written |
| Composio receiver down while both customers had new issues | Composio gave up after 4 attempts each. Reconciliation created every missed issue in its own customer's team, and nothing on a second run |

Not tested: custom OAuth apps, and connections that expire or are revoked.

## Limits

This is a demonstration, not a production service.

- Routes, the provider flag and the ledger live in local JSON files. Use your database, with a unique key on the ledger's user, repository and issue number so two processes cannot claim the same issue.
- The reconciliation job is a script you run. Schedule it yourself.
- A claim that is never completed, for example after a crash mid-call, stays in the ledger and blocks that issue. Check for stale claims.
- Pipedream delivers a signed sample event after a deploy. The receiver ignores events from any repository other than the route's, a fix that has not been re-run against a live sample event.

Keep `.env` and the `*.local.json` files out of version control. `state.local.json` holds webhook signing keys.
