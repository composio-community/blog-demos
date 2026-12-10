// Carries over the emails Pipedream already handled and the Linear issue for each thread, without
// writing to Linear or Slack. Pause the Pipedream workflow and stop the worker first.
// Usage: npm run import-checkpoint -- checkpoint.local.json
import { readFileSync } from "node:fs";
import { importCheckpoint } from "../src/checkpoint.ts";
import { Store } from "../src/store.ts";

const file = process.argv[2];
if (!file) throw new Error("Usage: npm run import-checkpoint -- checkpoint.local.json");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  for (const row of importCheckpoint(store, JSON.parse(readFileSync(file, "utf8")))) {
    console.log(`Email ${row.email} (${row.linear}): ${row.result}, nothing written to Linear or Slack`);
  }
} finally {
  store.close();
}
