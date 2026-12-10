// Prints the Gmail, Linear and Slack connect links for the team.
// Usage: npm run connect -- <teamId>
import { connectLink } from "../src/composio.ts";

const teamId = process.argv[2];
if (!teamId) throw new Error("Usage: npm run connect -- <teamId>");

for (const app of ["gmail", "linear", "slack"] as const) {
  console.log(`${app}: ${await connectLink(teamId, app)}`);
}
