// Prints the GitHub and Slack connect links for one customer. In a product these sit behind
// the "Connect GitHub" and "Connect Slack" buttons. Usage: npm run connect -- <customerId>
import { connectLink } from "../src/composio.ts";

const customerId = process.argv[2];
if (!customerId) throw new Error("Usage: npm run connect -- <customerId>");

for (const app of ["github", "slack"] as const) {
  console.log(`${app}: ${await connectLink(customerId, app)}`);
}
