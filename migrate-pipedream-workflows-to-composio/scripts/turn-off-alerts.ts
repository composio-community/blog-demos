// Turns off a customer's GitHub triggers, for a rollback or when you're done testing.
// Running `npm run routes` again turns them back on. Usage: npm run alerts-off -- <customerId>
import { turnOffAlerts } from "../src/composio.ts";
import { Store } from "../src/store.ts";

const customerId = process.argv[2];
if (!customerId) throw new Error("Usage: npm run alerts-off -- <customerId>");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  const triggerIds = store.db.prepare("SELECT trigger_id FROM triggers WHERE customer_id = ?").all(customerId).map((row) => String(row.trigger_id));
  if (triggerIds.length === 0) throw new Error(`No triggers saved for ${customerId}`);
  await turnOffAlerts(triggerIds);
  console.log(`${customerId}: turned off ${triggerIds.join(", ")}`);
} finally {
  store.close();
}
