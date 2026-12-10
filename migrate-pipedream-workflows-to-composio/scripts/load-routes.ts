// Saves the repo and Slack channel each customer picked, and turns on their GitHub triggers.
// Safe to run again. Usage: npm run routes -- routes.local.json
import { readFileSync } from "node:fs";
import { turnOnAlerts } from "../src/composio.ts";
import { Store, type Route } from "../src/store.ts";

const file = process.argv[2];
if (!file) throw new Error("Usage: npm run routes -- routes.local.json");
const routes: Route[] = JSON.parse(readFileSync(file, "utf8"));
if (!Array.isArray(routes) || routes.length === 0) throw new Error("Expected a JSON array of routes");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  for (const { customerId, repo, slackChannelId } of routes) {
    if (!customerId) throw new Error("Each route needs a customerId");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`Expected owner/name for repo, got "${repo}"`);
    if (!/^[CG][A-Z0-9]+$/.test(slackChannelId)) throw new Error(`Expected a Slack channel ID like C0123ABC, got "${slackChannelId}"`);

    const triggerIds = await turnOnAlerts(customerId, repo);
    store.addRoute({ customerId, repo, slackChannelId }, triggerIds);
    console.log(`${customerId}: issues in ${repo} go to ${slackChannelId} (triggers ${triggerIds.join(", ")})`);
  }
} finally {
  store.close();
}
