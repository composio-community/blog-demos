// Finds GitHub issues that never became a Linear issue and creates them.
// Composio retries a failed webhook delivery for about 15 seconds. An event that arrives while
// the receiver is down for longer is not sent again, so run this on a schedule and after every outage.
// Usage: node --env-file=.env after-composio/reconcile.mjs [--since 2026-12-11T11:00:00Z] [--dry-run]
import { parseArgs } from 'node:util';
import { loadState, sessionFor } from './client.mjs';
import { createLinearIssue } from './linear.mjs';
import { activeProvider } from '../provider.mjs';
import { claim, complete, has, release, issueKey } from '../ledger.mjs';

const { values } = parseArgs({ options: { since: { type: 'string' }, 'dry-run': { type: 'boolean' } } });

async function issuesCreatedSince(route, since) {
    const session = await sessionFor(route);
    const found = [];
    for (let page = 1; ; page++) {
        // GitHub's `since` filters on the update time, so filter on created_at below as well.
        const response = await session.proxyExecute({
            toolkit: 'github',
            endpoint: `/repos/${route.repo}/issues`,
            method: 'GET',
            parameters: [
                { in: 'query', name: 'state', value: 'all' },
                { in: 'query', name: 'since', value: since },
                { in: 'query', name: 'sort', value: 'created' },
                { in: 'query', name: 'direction', value: 'asc' },
                { in: 'query', name: 'per_page', value: 100 },
                { in: 'query', name: 'page', value: page }
            ]
        });
        if (response.status !== 200) throw new Error(`GitHub returned ${response.status} for ${route.repo}`);
        // The issues endpoint also returns pull requests.
        found.push(...response.data.filter((issue) => !issue.pull_request && issue.created_at >= since));
        if (response.data.length < 100) return found;
    }
}

for (const [triggerId, route] of Object.entries(loadState())) {
    // Users still on Pipedream are that receiver's job.
    if (activeProvider(route.userId) !== 'composio') continue;
    // Never look further back than the moment this trigger was created, unless told to.
    const start = values.since ?? route.createdAt;
    if (!start) throw new Error(`Route ${triggerId} has no createdAt. Run after:setup again, or pass --since.`);
    const since = new Date(start).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const summary = { trigger: triggerId, repo: route.repo, since, checked: 0, alreadyDone: 0, created: [] };

    for (const issue of await issuesCreatedSince(route, since)) {
        summary.checked++;
        const key = issueKey(route.userId, route.repo, issue.number);
        if (has(key)) { summary.alreadyDone++; continue; }
        if (values['dry-run']) { summary.created.push(`#${issue.number} (dry run, nothing created)`); continue; }
        if (!claim(key, 'reconcile')) { summary.alreadyDone++; continue; } // a receiver claimed it in the meantime
        try {
            const linear = await createLinearIssue(route, { number: issue.number, title: issue.title, body: issue.body, url: issue.html_url });
            complete(key, linear.ticket_url);
            summary.created.push(`#${issue.number} -> ${linear.ticket_url}`);
        } catch (error) {
            release(key);
            throw error;
        }
    }
    console.log(JSON.stringify(summary, null, 2));
}
