// Prints a hosted connect link the user opens to connect one app.
// Usage: node --env-file=.env after-composio/connect.mjs --user demo-user-1 --app github [--wait]
import { parseArgs } from 'node:util';
import { composio } from './client.mjs';

const { values } = parseArgs({ options: { user: { type: 'string' }, app: { type: 'string' }, wait: { type: 'boolean' } } });
if (!values.user || !values.app) throw new Error('--user and --app are required (app: github or linear)');

// The session uses Composio's OAuth app for the toolkit. Pass authConfigs to use your own.
const session = await composio.sessions.create(values.user, { toolkits: [values.app] });
const request = await session.authorize(values.app);
console.log(`Open this link to connect ${values.app}:`);
console.log(request.redirectUrl);

if (values.wait) {
    const account = await request.waitForConnection(10 * 60 * 1000); // milliseconds
    console.log(JSON.stringify({ connectedAccount: account.id, status: account.status }));
}
