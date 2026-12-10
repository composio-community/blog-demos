// Keeps running queued jobs. Pass --once to run a single stage and stop.
import { setTimeout as wait } from "node:timers/promises";
import * as composio from "./composio.ts";
import { Store } from "./store.ts";
import { runOnce, type Tools } from "./worker.ts";

const store = new Store(process.env.DATABASE_PATH ?? "data/app.sqlite");
const once = process.argv.includes("--once");
let running = true;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (running = false));

const tools: Tools = {
  createIssue: (job) => composio.createLinearIssue(job.teamId, {
    id: job.issueUuid, linearTeamId: job.linearTeamId, title: job.title,
    description: `**From:** ${job.from}\n\n${job.body}`,
  }),
  findIssue: (job) => composio.findLinearIssue(job.teamId, job.issueUuid),
  addComment: (job) => composio.addLinearComment(job.teamId, {
    id: job.commentUuid!, issueId: job.issueUuid, body: `**Reply from ${job.from}**\n\n${job.body}`,
  }),
  findComment: (job) => composio.findLinearComment(job.teamId, job.commentUuid!),
  postToSlack: (job, text) => composio.postToSlack(job.teamId, job.channel, text),
};

console.log("Worker: waiting for queued emails");
try {
  while (running) {
    const result = await runOnce({ store, tools });
    if (result) console.log(new Date().toISOString(), JSON.stringify(result));
    if (once) break;
    if (!result) await wait(1000);
  }
} finally {
  store.close();
}
