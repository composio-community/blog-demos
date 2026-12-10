// Saves the team's Linear team and Slack channel, and turns on the Gmail trigger for its support inbox.
// Safe to run again. Usage: npm run routes -- routes.local.json
import { readFileSync } from "node:fs";
import { turnOnInbox } from "../src/composio.ts";
import { Store, type Route } from "../src/store.ts";

type TeamRoute = Route & { gmailQuery: string };

const file = process.argv[2];
if (!file) throw new Error("Usage: npm run routes -- routes.local.json");
const routes: TeamRoute[] = JSON.parse(readFileSync(file, "utf8"));
if (!Array.isArray(routes) || routes.length === 0) throw new Error("Expected a JSON array of routes");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  for (const { teamId, gmailQuery, linearTeamId, slackChannelId } of routes) {
    if (!teamId) throw new Error("Each route needs a teamId");
    if (!gmailQuery?.trim()) throw new Error(`Set gmailQuery for ${teamId}, for example "to:support@yourco.com"`);
    if (!/^[0-9a-f-]{36}$/.test(linearTeamId)) throw new Error(`Expected a Linear team UUID, got "${linearTeamId}". Run npm run linear-teams -- ${teamId}`);
    if (!/^[CG][A-Z0-9]+$/.test(slackChannelId)) throw new Error(`Expected a Slack channel ID like C0123ABC, got "${slackChannelId}"`);

    const triggerIds = await turnOnInbox(teamId, gmailQuery);
    store.addRoute({ teamId, linearTeamId, slackChannelId }, triggerIds);
    console.log(`${teamId}: emails matching "${gmailQuery}" go to Linear team ${linearTeamId} and Slack ${slackChannelId} (trigger ${triggerIds.join(", ")})`);
  }
} finally {
  store.close();
}
