// Creates the Linear issue for one GitHub issue. Used by the receiver and the reconciliation job.
import { sessionFor } from './client.mjs';

export async function createLinearIssue(route, { number, title, body, url }) {
    const session = await sessionFor(route);
    const result = await session.execute('LINEAR_CREATE_LINEAR_ISSUE', {
        team_id: route.linearTeamId,
        title: `[GitHub #${number}] ${title}`,
        description: `${body ?? ''}\n\nFrom ${url}`
    });
    // A failed tool call does not throw. Check the result.
    if (result.resultType !== 'completed') throw new Error(`LINEAR_CREATE_LINEAR_ISSUE ${result.resultType}: ${result.error}`);
    return result.data; // { id, issue_title, issue_description, ticket_url }
}
