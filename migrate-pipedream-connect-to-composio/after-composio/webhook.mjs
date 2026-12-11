// Registers the project's webhook subscription. Composio delivers every trigger in the project to
// this one URL, so run it once per project, not once per user or trigger.
// Usage: node --env-file=.env after-composio/webhook.mjs --url https://<your-host>/webhooks/composio
//
// A project has one subscription: this replaces any URL that is already registered.
import { parseArgs } from 'node:util';
import { composio } from './client.mjs';

const { values } = parseArgs({ options: { url: { type: 'string' } } });
if (!/^https:\/\//.test(values.url ?? '')) throw new Error('--url must be an HTTPS URL');

const subscription = await composio.triggers.setWebhookSubscription({
    webhookUrl: values.url,
    version: 'V3',
    enabledEvents: ['composio.trigger.message', 'composio.connected_account.expired']
});

console.log(JSON.stringify({ subscription: subscription.id, webhookUrl: subscription.webhookUrl }, null, 2));
if (subscription.secret) console.log(`\nAdd to .env:\nCOMPOSIO_WEBHOOK_SECRET=${subscription.secret}`);
