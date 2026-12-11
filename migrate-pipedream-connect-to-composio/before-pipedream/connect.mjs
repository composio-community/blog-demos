// Prints a Connect Link the user opens to connect one app.
// Usage: node --env-file=.env before-pipedream/connect.mjs --user demo-user-1 --app github
import { parseArgs } from 'node:util';
import { pd } from './client.mjs';

const { values } = parseArgs({ options: { user: { type: 'string' }, app: { type: 'string' } } });
if (!values.user || !values.app) throw new Error('--user and --app are required (app: github or linear)');

// A Connect token is short-lived and single-use, so create one per connection attempt.
const { connectLinkUrl, expiresAt } = await pd.tokens.create({ externalUserId: values.user });

console.log(`Open this link to connect ${values.app} (expires ${expiresAt.toISOString()}):`);
console.log(`${connectLinkUrl}&app=${values.app}`);
