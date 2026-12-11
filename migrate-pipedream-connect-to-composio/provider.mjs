// Which platform currently serves each user. During a migration both platforms deliver the same
// events, so each receiver acts only on users assigned to it. A real app keeps this flag in its
// database, per user and app.
// Switch a user:  node provider.mjs --user demo-user-1 --to composio
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const FILE = new URL('./provider.local.json', import.meta.url);
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {});

// Users stay on Pipedream until they are switched.
export const activeProvider = (userId) => load()[userId] ?? 'pipedream';

if (import.meta.url === `file://${process.argv[1]}`) {
    const { values } = parseArgs({ options: { user: { type: 'string' }, to: { type: 'string' } } });
    if (!values.user || !['pipedream', 'composio'].includes(values.to)) throw new Error('--user and --to pipedream|composio are required');
    writeFileSync(FILE, JSON.stringify({ ...load(), [values.user]: values.to }, null, 2));
    console.log(`${values.user} is now served by ${values.to}`);
}
