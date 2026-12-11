// Prints a hosted connect link the user opens to connect one app.
// Usage: node --env-file=.env after-composio/connect.mjs --user demo-user-1 --app github [--wait]
import { parseArgs } from 'node:util';
import { composio } from './client.mjs';

const { values } = parseArgs({ options: { user: { type: 'string' }, app: { type: 'string' }, wait: { type: 'boolean' } } });
if (!values.user || !values.app) throw new Error('--user and --app are required (app: github or linear)');

// An auth config is created once per toolkit and reused for every user.
// This one uses Composio's OAuth app. Use type "use_custom_auth" to bring your own.
const existing = await composio.authConfigs.list({ toolkit: values.app });
const authConfig = existing.items.find((config) => config.toolkit.slug === values.app && config.isComposioManaged)
    ?? await composio.authConfigs.create(values.app, { type: 'use_composio_managed_auth', name: `${values.app} (managed)` });

const request = await composio.connectedAccounts.link(values.user, authConfig.id);
console.log(`Open this link to connect ${values.app}:`);
console.log(request.redirectUrl);

if (values.wait) {
    const account = await request.waitForConnection(10 * 60 * 1000); // milliseconds
    console.log(JSON.stringify({ connectedAccount: account.id, status: account.status }));
}
