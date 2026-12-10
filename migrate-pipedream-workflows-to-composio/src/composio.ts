// Every call this app makes to Composio: per-customer sessions, connect links,
// the GitHub triggers and the Slack message.
import { Composio } from "@composio/core";

export const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });

// customerId = the same ID you passed to Pipedream Connect as external_user_id
export const sessionFor = (customerId: string) =>
  composio.create(customerId, {
    toolkits: ["github", "slack"],
    authConfigs: { github: process.env.GITHUB_AUTH_CONFIG_ID!, slack: process.env.SLACK_AUTH_CONFIG_ID! },
  });

// The "Connect GitHub" and "Connect Slack" buttons on your settings page
export async function connectLink(customerId: string, app: "github" | "slack") {
  const session = await sessionFor(customerId);
  const request = await session.authorize(app);
  return request.redirectUrl; // send the customer to this URL
}

// Start watching a customer's repo. Returns the trigger IDs, which are how incoming
// events are matched back to this customer and repo. Running it again reuses the triggers.
export async function turnOnAlerts(customerId: string, repo: string) {
  const [owner, name] = repo.split("/");
  // New issues arrive as a webhook within seconds
  const opened = await composio.triggers.create(customerId, "GITHUB_ISSUE_ADDED_EVENT", {
    triggerConfig: { owner, repo: name },
  });
  // Closed and reopened issues come from GitHub's issue events, which Composio checks every minute
  const changes = await composio.triggers.create(customerId, "GITHUB_ISSUE_EVENT_OCCURRED_TRIGGER", {
    triggerConfig: { owner, repo: name, event_types: "closed,reopened" },
    pollingInterval: 1,
  });
  return [opened.triggerId, changes.triggerId];
}

// Stop watching, for a rollback or when you're done testing. The triggers can be turned on again later.
export async function turnOffAlerts(triggerIds: string[]) {
  for (const triggerId of triggerIds) await composio.triggers.disable(triggerId);
}

// Post through the customer's own Slack account
export async function postToSlack(customerId: string, channel: string, text: string) {
  const session = await sessionFor(customerId);
  return session.execute("SLACK_SEND_MESSAGE", { channel, markdown_text: text });
}
