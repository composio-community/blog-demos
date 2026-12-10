// Tells Composio where to send trigger events. A project has one webhook URL, so run this once
// per project. Usage: npm run register-webhook -- https://your-public-url
import { composio } from "../src/composio.ts";

const base = process.argv[2];
if (!base?.startsWith("https://")) throw new Error("Usage: npm run register-webhook -- https://your-public-url");

const subscription = await composio.webhooks.subscriptions.set({
  webhookUrl: new URL("/webhooks/composio", base).toString(),
  version: "V3",
});
console.log(`Composio will send events to ${subscription.webhookUrl}`);
console.log("Add this line to .env:");
console.log(`COMPOSIO_WEBHOOK_SECRET=${subscription.secret}`);
