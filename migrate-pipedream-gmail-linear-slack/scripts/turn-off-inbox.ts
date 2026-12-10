// Turns off the team's Gmail trigger, for a rollback or when you're done testing.
// Running `npm run routes` again turns it back on. Usage: npm run inbox-off -- <teamId>
import { turnOffInbox } from "../src/composio.ts";
import { Store } from "../src/store.ts";

const teamId = process.argv[2];
if (!teamId) throw new Error("Usage: npm run inbox-off -- <teamId>");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  const triggerIds = store.db.prepare("SELECT trigger_id FROM triggers WHERE team_id = ?").all(teamId).map((row) => String(row.trigger_id));
  if (triggerIds.length === 0) throw new Error(`No triggers saved for ${teamId}`);
  await turnOffInbox(triggerIds);
  console.log(`${teamId}: turned off ${triggerIds.join(", ")}`);
} finally {
  store.close();
}
