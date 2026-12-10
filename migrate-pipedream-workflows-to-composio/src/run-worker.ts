// Keeps sending queued Slack messages. Pass --once to send a single message and stop.
import { setTimeout as wait } from "node:timers/promises";
import { postToSlack } from "./composio.ts";
import { Store } from "./store.ts";
import { runOnce } from "./worker.ts";

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
const send = (job: { customerId: string; channel: string; text: string }) => postToSlack(job.customerId, job.channel, job.text);
const once = process.argv.includes("--once");
let running = true;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (running = false));

console.log("Worker: waiting for queued Slack messages");
try {
  while (running) {
    const result = await runOnce({ store, send });
    if (result) console.log(new Date().toISOString(), JSON.stringify(result));
    if (once) break;
    if (!result) await wait(1000);
  }
} finally {
  store.close();
}
