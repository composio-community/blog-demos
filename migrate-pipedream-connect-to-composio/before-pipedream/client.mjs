// Shared Pipedream Connect client and local state for the "before" app.
import { PipedreamClient } from '@pipedream/sdk';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const pd = new PipedreamClient({
    projectEnvironment: process.env.PIPEDREAM_ENVIRONMENT ?? 'development',
    clientId: process.env.PIPEDREAM_CLIENT_ID,
    clientSecret: process.env.PIPEDREAM_CLIENT_SECRET,
    projectId: process.env.PIPEDREAM_PROJECT_ID
});

// One entry per deployed trigger: which user it belongs to, which accounts to use,
// which Linear team receives the issues, and the key that signs its webhooks.
// A real app keeps this in its database. The file holds a signing key, so it is gitignored.
const STATE_FILE = new URL('./state.local.json', import.meta.url);
export const loadState = () => (existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {});
export const saveState = (state) => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
