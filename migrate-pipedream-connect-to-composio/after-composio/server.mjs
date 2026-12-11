// Receives Composio trigger events and creates a Linear issue for each newly opened GitHub issue.
// Usage: node --env-file=.env after-composio/server.mjs
import { createServer } from 'node:http';
import { composio, loadState } from './client.mjs';
import { activeProvider } from '../provider.mjs';

const PORT = Number(process.env.PORT ?? 3407);
const seen = new Set(); // webhook-id values already handled. A real app stores these in its database.

async function handle(route, issue) {
    // The payload is Composio's normalized event, not GitHub's webhook body.
    const result = await composio.tools.execute('LINEAR_CREATE_LINEAR_ISSUE', {
        userId: route.userId,
        connectedAccountId: route.linearAccountId,
        version: route.linearVersion,
        arguments: {
            team_id: route.linearTeamId,
            title: `[GitHub #${issue.number}] ${issue.title}`,
            description: `${issue.description ?? ''}\n\nFrom ${issue.url}`
        }
    });
    // A failed tool call does not throw. Check the flag.
    if (!result.successful) throw new Error(`LINEAR_CREATE_LINEAR_ISSUE failed: ${result.error}`);
    return { status: 'created', linear: result.data };
}

createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
        const send = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (req.method !== 'POST' || req.url !== '/webhooks/composio') return send(404, { error: 'not_found' });

        // One secret for the whole project. The SDK checks webhook-id, webhook-timestamp and
        // webhook-signature against the raw bytes and rejects deliveries older than five minutes.
        let event;
        try {
            const verified = await composio.triggers.parse(
                { body: new Uint8Array(Buffer.concat(chunks)), headers: req.headers },
                { verifySecret: process.env.COMPOSIO_WEBHOOK_SECRET }
            );
            event = verified.rawPayload;
        } catch {
            return send(401, { error: 'invalid_signature' });
        }

        // Other event types are notices, such as a disabled trigger or an expired connection.
        if (event.type !== 'composio.trigger.message') {
            console.log(JSON.stringify({ notice: event.type }));
            return send(200, { status: 'noted' });
        }

        // Every trigger in the project arrives here, so find the route by trigger ID.
        const route = loadState()[event.metadata.trigger_id];
        if (!route || route.userId !== event.metadata.user_id) return send(202, { status: 'unknown_trigger' });
        // During a migration both platforms deliver this event. Act only once this user has been switched.
        if (activeProvider(route.userId) !== 'composio') return send(200, { status: 'ignored', reason: 'user_still_on_pipedream' });
        if (seen.has(req.headers['webhook-id'])) return send(200, { status: 'duplicate' });
        seen.add(req.headers['webhook-id']);

        // Composio expects a 2xx within 3 seconds, so acknowledge first and do the work after.
        send(200, { status: 'accepted' });
        try {
            const outcome = await handle(route, event.data);
            console.log(JSON.stringify({ trigger: event.metadata.trigger_id, ...outcome }));
        } catch (error) {
            console.error(error);
        }
    });
}).listen(PORT, '127.0.0.1', () => console.log(`Composio receiver on http://127.0.0.1:${PORT}/webhooks/composio`));
