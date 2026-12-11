// Finds the user's connected accounts, lists their Linear teams through the API proxy,
// and deploys the GitHub issue trigger for one repository.
// Usage: node --env-file=.env before-pipedream/setup.mjs --user demo-user-1 \
//            --repo owner/name --webhook-url https://<tunnel>/webhooks/pipedream [--team KEY]
import { parseArgs } from 'node:util';
import { pd, loadState, saveState } from './client.mjs';

const { values } = parseArgs({ options: {
    user: { type: 'string' }, repo: { type: 'string' }, 'webhook-url': { type: 'string' }, team: { type: 'string' }
} });
if (!values.user || !values.repo || !values['webhook-url']) throw new Error('--user, --repo and --webhook-url are required');
const externalUserId = values.user;

// 1. The user's connected accounts (apn_...), one per app.
const accounts = {};
for await (const account of await pd.accounts.list({ externalUserId })) {
    if (account.healthy) accounts[account.app.nameSlug] = account.id;
}
if (!accounts.github || !accounts.linear) throw new Error('Connect GitHub and Linear first (see connect.mjs)');

// 2. API proxy: Linear has no REST API, so the team picker is a GraphQL query sent with the user's credentials.
const teams = await pd.proxy.post({
    url: 'https://api.linear.app/graphql',
    externalUserId,
    accountId: accounts.linear,
    body: { query: '{ teams { nodes { id key name } } }' }
});
const team = values.team ? teams.data.teams.nodes.find((t) => t.key === values.team) : teams.data.teams.nodes[0];
if (!team) throw new Error('No matching Linear team');

// 3. Deploy the trigger. This source builds its remaining props from the repository,
//    so reload the props first and pass the dynamic props ID to deploy. Without it, deploy fails with a 422.
const id = 'github-new-or-updated-issue';
const configuredProps = { github: { authProvisionId: accounts.github }, repoFullname: values.repo };
const { dynamicProps } = await pd.triggers.reloadProps({ externalUserId, id, configuredProps });
const { data: trigger } = await pd.triggers.deploy({
    externalUserId, id, configuredProps,
    dynamicPropsId: dynamicProps.id,
    webhookUrl: values['webhook-url'],
    emitOnDeploy: false // a sample "octocat" issue can still arrive after deploy, so the receiver filters by repository
});

// 4. Remember the route. The signing key is returned once, on deploy.
const state = loadState();
state[trigger.id] = {
    externalUserId, repo: values.repo,
    githubAccountId: accounts.github, linearAccountId: accounts.linear,
    linearTeamId: team.id, signingKey: trigger.webhookSigningKey
};
saveState(state);
console.log(JSON.stringify({ trigger: trigger.id, repo: values.repo, linearTeam: `${team.key} (${team.name})`, accounts }, null, 2));
