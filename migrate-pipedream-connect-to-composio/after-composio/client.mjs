// Shared Composio client and local state for the "after" app.
import { Composio } from '@composio/core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const composio = new Composio({ apiKey: process.env.COMPOSIO_API_KEY, allowTracking: false });

// One entry per trigger instance: which user it belongs to, which connected accounts to use,
// and which Linear team receives the issues. A real app keeps this in its database.
const STATE_FILE = new URL('./state.local.json', import.meta.url);
export const loadState = () => (existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {});
export const saveState = (state) => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
