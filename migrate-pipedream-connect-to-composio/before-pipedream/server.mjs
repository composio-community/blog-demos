// Receives Pipedream trigger events and creates a Linear issue for each newly opened GitHub issue.
// Usage: node --env-file=.env before-pipedream/server.mjs
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { pd, loadState } from './client.mjs';
import { activeProvider } from '../provider.mjs';
import { claim, complete, release, issueKey } from '../ledger.mjs';

const PORT = Number(process.env.PORT ?? 3407);
const TOLERANCE_SECONDS = 300;

// Pipedream signs each delivery: x-pd-signature is "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>".
function verify(rawBody, header, signingKey) {
    const parts = Object.fromEntries(String(header ?? '').split(',').map((part) => part.split('=')));
    if (!parts.t || !parts.v1 || Math.abs(Date.now() / 1000 - Number(parts.t)) > TOLERANCE_SECONDS) return false;
    const expected = createHmac('sha256', signingKey).update(`${parts.t}.${rawBody}`).digest();
    const given = Buffer.from(parts.v1, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
}

async function handle(route, event) {
    // The payload is GitHub's own webhook body, plus a github_headers object.
    // After a deploy, Pipedream also delivers a signed sample event (octocat's "Found a bug", with no
    // repository field), even with emitOnDeploy set to false. Only accept events for the route's repository.
    if (event.repository?.full_name !== route.repo) return { status: 'ignored', reason: 'not_this_repository' };
    if (event.action !== 'opened') return { status: 'ignored', action: event.action };
    // Claim the issue first, so a redelivery or the other platform cannot create it twice.
    const key = issueKey(route.externalUserId, route.repo, event.issue.number);
    if (!claim(key, 'pipedream')) return { status: 'already_processed' };

    try {
        const result = await pd.actions.run({
            externalUserId: route.externalUserId,
            id: 'linear-create-issue',
            configuredProps: {
                linearApp: { authProvisionId: route.linearAccountId },
                teamId: route.linearTeamId,
                title: `[GitHub #${event.issue.number}] ${event.issue.title}`,
                description: `${event.issue.body ?? ''}\n\nFrom ${event.issue.html_url}`
            }
        });
        complete(key, result.ret?.issue?.url);
        return { status: 'created', linear: result.ret?.issue?.url };
    } catch (error) {
        release(key);
        throw error;
    }
}

createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
        const send = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (req.method !== 'POST' || req.url !== '/webhooks/pipedream') return send(404, { error: 'not_found' });
        const rawBody = Buffer.concat(chunks).toString('utf8');

        // Each deployed trigger has its own signing key, so find the route by trigger ID first.
        const route = loadState()[req.headers['x-pd-emitter-id']];
        if (!route || !verify(rawBody, req.headers['x-pd-signature'], route.signingKey)) return send(401, { error: 'invalid_signature' });

        const event = JSON.parse(rawBody);
        // One log line per delivery: who it was for, which issue, and what the receiver did.
        const reply = (outcome) => {
            console.log(JSON.stringify({ user: route.externalUserId, issue: event.issue?.number, ...outcome }));
            send(200, outcome);
        };

        // During a migration both platforms deliver this event. Act only if this user is still on Pipedream.
        if (activeProvider(route.externalUserId) !== 'pipedream') return reply({ status: 'ignored', reason: 'user_moved_to_composio' });

        try {
            reply(await handle(route, event));
        } catch (error) {
            console.error(error);
            send(500, { error: 'failed' });
        }
    });
}).listen(PORT, '127.0.0.1', () => console.log(`Pipedream receiver on http://127.0.0.1:${PORT}/webhooks/pipedream`));
