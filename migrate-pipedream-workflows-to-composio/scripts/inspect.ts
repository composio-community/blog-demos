// Prints every table: routes, triggers, support records, the outbox, deliveries and anything set aside.
import { Store } from "../src/store.ts";

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
try {
  console.log(JSON.stringify(store.inspect(), null, 2));
} finally {
  store.close();
}
