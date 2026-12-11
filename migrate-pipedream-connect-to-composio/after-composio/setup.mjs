// Finds the user's connected accounts, lists their Linear teams through proxy execute,
// and creates the GitHub issue trigger for one repository.
// Usage: node --env-file=.env after-composio/setup.mjs --user demo-user-1 --repo owner/name [--team KEY]
//
// The webhook URL is not passed here. Composio delivers every trigger in the project to one
// subscription, registered once with composio.triggers.setWebhookSubscription({ webhookUrl }).
import { parseArgs } from 'node:util';
import { composio, loadState, saveState } from './client.mjs';

const { values } = parseArgs({ options: { user: { type: 'string' }, repo: { type: 'string' }, team: { type: 'string' } } });
if (!values.user || !values.repo) throw new Error('--user and --repo are required');
const userId = values.user;
const [owner, repo] = values.repo.split('/');

// 1. The user's connected accounts (ca_...), one per toolkit.
const accounts = {};
const listed = await composio.connectedAccounts.list({ userIds: [userId], statuses: ['ACTIVE'] });
for (const account of listed.items) accounts[account.toolkit.slug] = account.id;
if (!accounts.github || !accounts.linear) throw new Error('Connect GitHub and Linear first (see connect.mjs)');

// 2. Proxy execute: the same GraphQL query as before, sent with the user's Linear credentials.
const teams = await composio.tools.proxyExecute({
    connectedAccountId: accounts.linear,
    endpoint: 'https://api.linear.app/graphql',
    method: 'POST',
    body: { query: '{ teams { nodes { id key name } } }' }
});
const nodes = teams.data.data.teams.nodes;
const team = values.team ? nodes.find((t) => t.key === values.team) : nodes[0];
if (!team) throw new Error('No matching Linear team');

// 3. Create the trigger on the user's GitHub account. No prop reload step and no per-trigger URL.
const trigger = await composio.triggers.create(userId, 'GITHUB_ISSUE_ADDED_EVENT', {
    connectedAccountId: accounts.github,
    triggerConfig: { owner, repo }
});

// 4. Remember the route, and pin the Linear toolkit version the tool calls will use.
const createIssue = await composio.tools.getRawComposioToolBySlug('LINEAR_CREATE_LINEAR_ISSUE');
const state = loadState();
state[trigger.triggerId] = {
    userId, repo: values.repo,
    githubAccountId: accounts.github, linearAccountId: accounts.linear,
    linearTeamId: team.id, linearVersion: createIssue.version,
    createdAt: new Date().toISOString() // the reconciliation job never looks further back than this
};
saveState(state);
console.log(JSON.stringify({ trigger: trigger.triggerId, repo: values.repo, linearTeam: `${team.key} (${team.name})`,
    linearVersion: createIssue.version, accounts }, null, 2));
