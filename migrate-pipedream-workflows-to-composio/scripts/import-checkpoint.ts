// Carries over issue state and the alerts Pipedream already sent, so Composio doesn't send them again.
// Pause the Pipedream workflow and stop the worker first. Usage: npm run import-checkpoint -- checkpoint.local.json
import { readFileSync } from "node:fs";
import { importCheckpoint } from "../src/checkpoint.ts";
import { Store } from "../src/store.ts";

const file = process.argv[2];
if (!file) throw new Error("Usage: npm run import-checkpoint -- checkpoint.local.json");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  for (const row of importCheckpoint(store, JSON.parse(readFileSync(file, "utf8")))) {
    console.log(`${row.issue} ${row.action}: ${row.result}, no Slack message sent`);
  }
} finally {
  store.close();
}
