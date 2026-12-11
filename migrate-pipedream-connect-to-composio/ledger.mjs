// Records which GitHub issues already have a Linear issue, whichever path created it:
// the Pipedream receiver, the Composio receiver, or the reconciliation job.
// Both receivers and the job claim an issue here before creating anything, so an issue
// delivered twice, by both platforms, or found again by the job is handled once.
// A real app uses a database table with a unique key instead of this file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = new URL('./processed.local.json', import.meta.url);
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {});
const save = (ledger) => writeFileSync(FILE, JSON.stringify(ledger, null, 2));

// Two customers can watch the same repository and each needs its own Linear issue, so the key includes the user.
export const issueKey = (user, repo, number) => `${user}:${repo}#${number}`;

export const has = (key) => key in load();

// Returns false if the issue is already claimed or done.
export function claim(key, via) {
    const ledger = load();
    if (ledger[key]) return false;
    ledger[key] = { status: 'claimed', via, at: new Date().toISOString() };
    save(ledger);
    return true;
}

export function complete(key, linearUrl) {
    const ledger = load();
    ledger[key] = { ...ledger[key], status: 'done', linearUrl };
    save(ledger);
}

// Give the claim back after a failure, so a retry or the reconciliation job can try again.
export function release(key) {
    const ledger = load();
    delete ledger[key];
    save(ledger);
}
