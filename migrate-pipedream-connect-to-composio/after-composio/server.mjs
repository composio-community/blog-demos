// Receives Composio trigger events and creates a Linear issue for each newly opened GitHub issue.
// Usage: node --env-file=.env after-composio/server.mjs
import { createServer } from 'node:http';
import { composio, loadState } from './client.mjs';
import { createLinearIssue } from './linear.mjs';
import { activeProvider } from '../provider.mjs';
import { claim, complete, release, issueKey } from '../ledger.mjs';

const PORT = Number(process.env.PORT ?? 3407);
const seen = new Set(); // webhook-id values seen by this process, to answer redeliveries quickly

async function handle(route, issue) {
    // The payload is Composio's normalized event, not GitHub's webhook body.
    // Claim the issue first: Pipedream or the reconciliation job may already have handled it.
    const key = issueKey(route.userId, route.repo, issue.number);
    if (!claim(key, 'composio')) return { status: 'already_processed' };
    try {
        const linear = await createLinearIssue(route, { number: issue.number, title: issue.title, body: issue.description, url: issue.url });
        complete(key, linear.ticket_url);
        return { status: 'created', linear: linear.ticket_url };
    } catch (error) {
        release(key); // let a retry or the reconciliation job try again
        throw error;
    }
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
        // Answer 200 even here: Composio retried a 202 as a failed delivery.
        if (!route || route.userId !== event.metadata.user_id) return send(200, { status: 'unknown_trigger' });
        // One log line per delivery: who it was for, which issue, and what the receiver did.
        const log = (outcome) => console.log(JSON.stringify({ user: route.userId, issue: event.data.number, ...outcome }));
        const skip = (outcome) => { log(outcome); return send(200, outcome); };

        // During a migration both platforms deliver this event. Act only once this user has been switched.
        if (activeProvider(route.userId) !== 'composio') return skip({ status: 'ignored', reason: 'user_still_on_pipedream' });
        // This trigger also fires when an issue is reopened (action "reopened"). Only new issues get a Linear issue.
        if (event.data.action !== 'opened') return skip({ status: 'ignored', action: event.data.action });
        if (seen.has(req.headers['webhook-id'])) return skip({ status: 'duplicate' });
        seen.add(req.headers['webhook-id']);

        // Composio expects a 2xx within 3 seconds, so acknowledge first and do the work after.
        send(200, { status: 'accepted' });
        try {
            log(await handle(route, event.data));
        } catch (error) {
            console.error(error);
        }
    });
}).listen(PORT, '127.0.0.1', () => console.log(`Composio receiver on http://127.0.0.1:${PORT}/webhooks/composio`));
