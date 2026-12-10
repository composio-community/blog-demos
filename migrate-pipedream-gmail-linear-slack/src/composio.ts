// Every call this app makes to Composio: the team's session, connect links, the Gmail trigger,
// Linear (issues and comments) and the Slack message.
import { Composio } from "@composio/core";

export const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY });

// teamId = the Composio user ID that owns the team's Gmail, Linear and Slack connections.
// On Pipedream Connect this was the external_user_id.
export const sessionFor = (teamId: string) =>
  composio.create(teamId, {
    toolkits: ["gmail", "linear", "slack"],
    authConfigs: {
      gmail: process.env.GMAIL_AUTH_CONFIG_ID!,
      linear: process.env.LINEAR_AUTH_CONFIG_ID!,
      slack: process.env.SLACK_AUTH_CONFIG_ID!,
    },
  });

export async function connectLink(teamId: string, app: "gmail" | "linear" | "slack") {
  const session = await sessionFor(teamId);
  const request = await session.authorize(app);
  return request.redirectUrl; // send whoever owns the account to this URL
}

// Start watching the support inbox. The query uses Gmail's search syntax, for example
// "to:support@yourco.com". Returns the trigger ID, which is how incoming emails are matched to the team.
export async function turnOnInbox(teamId: string, gmailQuery: string) {
  const trigger = await composio.triggers.create(teamId, "GMAIL_NEW_GMAIL_MESSAGE", {
    triggerConfig: { query: gmailQuery },
  });
  return [trigger.triggerId];
}

// Stop watching, for a rollback or when you're done testing. Running `npm run routes` turns it back on.
export async function turnOffInbox(triggerIds: string[]) {
  for (const triggerId of triggerIds) await composio.triggers.disable(triggerId);
}

// Linear lets you choose a new issue's or comment's ID. Sending the same ID twice can't create a
// second one, so the worker can safely retry. Composio's GraphQL tool passes the mutation straight to Linear.
export async function createLinearIssue(teamId: string, issue: { id: string; linearTeamId: string; title: string; description: string }) {
  const session = await sessionFor(teamId);
  return session.execute("LINEAR_RUN_QUERY_OR_MUTATION", {
    query_or_mutation: `mutation ($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id identifier team { organization { urlKey } } } }
    }`,
    variables: { input: { id: issue.id, teamId: issue.linearTeamId, title: issue.title, description: issue.description } },
  });
}

export async function findLinearIssue(teamId: string, id: string) {
  const session = await sessionFor(teamId);
  return session.execute("LINEAR_RUN_QUERY_OR_MUTATION", {
    query_or_mutation: `query ($id: String!) { issue(id: $id) { id identifier team { organization { urlKey } } } }`,
    variables: { id },
  });
}

export async function addLinearComment(teamId: string, comment: { id: string; issueId: string; body: string }) {
  const session = await sessionFor(teamId);
  return session.execute("LINEAR_RUN_QUERY_OR_MUTATION", {
    query_or_mutation: `mutation ($input: CommentCreateInput!) {
      commentCreate(input: $input) { success comment { id } }
    }`,
    variables: { input: { id: comment.id, issueId: comment.issueId, body: comment.body } },
  });
}

export async function findLinearComment(teamId: string, id: string) {
  const session = await sessionFor(teamId);
  return session.execute("LINEAR_RUN_QUERY_OR_MUTATION", {
    query_or_mutation: `query ($id: String!) { comment(id: $id) { id } }`,
    variables: { id },
  });
}

// Post through the team's own Slack account
export async function postToSlack(teamId: string, channel: string, text: string) {
  const session = await sessionFor(teamId);
  return session.execute("SLACK_SEND_MESSAGE", { channel, markdown_text: text });
}
