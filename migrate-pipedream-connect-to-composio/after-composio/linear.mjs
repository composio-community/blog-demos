// Creates the Linear issue for one GitHub issue. Used by the receiver and the reconciliation job.
import { composio } from './client.mjs';

export async function createLinearIssue(route, { number, title, body, url }) {
    const result = await composio.tools.execute('LINEAR_CREATE_LINEAR_ISSUE', {
        userId: route.userId,
        connectedAccountId: route.linearAccountId,
        version: route.linearVersion,
        arguments: {
            team_id: route.linearTeamId,
            title: `[GitHub #${number}] ${title}`,
            description: `${body ?? ''}\n\nFrom ${url}`
        }
    });
    // A failed tool call does not always throw. Check the flag.
    if (!result.successful) throw new Error(`LINEAR_CREATE_LINEAR_ISSUE failed: ${result.error}`);
    return result.data; // { id, issue_title, issue_description, ticket_url }
}
