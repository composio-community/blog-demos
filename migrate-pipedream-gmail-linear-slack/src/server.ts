// Starts the webhook receiver at POST /webhooks/composio
import { composio } from "./composio.ts";
import { createReceiver } from "./receiver.ts";
import { Store } from "./store.ts";

const secret = process.env.COMPOSIO_WEBHOOK_SECRET;
if (!secret) throw new Error("Set COMPOSIO_WEBHOOK_SECRET in .env (npm run register-webhook prints it)");

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
const port = Number(process.env.PORT ?? 3000);
const server = createReceiver({ composio, store, secret });

server.listen(port, () => console.log(`Receiver: http://localhost:${port}/webhooks/composio`));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => store.close()));
}
