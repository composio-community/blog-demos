// Step 2 of the Pipedream workflow: skip GitHub deliveries already handled, update the
// customer's support record, and build the Slack message.
// Pipedream Data Stores aren't transactional, so this only protects runs that happen one after another.
export default defineComponent({
  props: {
    records: { type: "data_store", label: "Support records" },
    customerId: { type: "string", label: "Customer ID (the external_user_id you use with Connect)" },
    slackChannelId: { type: "string", label: "Slack channel ID" },
  },
  async run({ steps, $ }) {
    // The GitHub trigger in webhook mode passes GitHub's own payload, plus its delivery headers
    const { action, issue, repository, github_headers } = steps.trigger.event;
    if (!["opened", "closed", "reopened"].includes(action)) return $.flow.exit(`Ignoring ${action}`);

    const deliveryId = github_headers["x-github-delivery"];
    const deliveryKey = `delivery:${deliveryId}`;
    if (await this.records.has(deliveryKey)) return $.flow.exit("Duplicate delivery");

    // Keep the newest state of the issue, even when deliveries arrive out of order
    const repo = repository.full_name;
    const issueKey = `issue:${this.customerId}:${repo}:${issue.id}`;
    const previous = await this.records.get(issueKey);
    if (!previous || Date.parse(issue.updated_at) > Date.parse(previous.updatedAt)) {
      await this.records.set(issueKey, {
        number: issue.number, title: issue.title, url: issue.html_url, state: issue.state, updatedAt: issue.updated_at,
      });
    }
    await this.records.set(deliveryKey, { status: "pending" });

    // Slack needs &, < and > escaped in message text
    const title = issue.title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const link = `<${issue.html_url}|${title}>`;
    const text = action === "opened" ? `New issue *#${issue.number}*: ${link}` : `Issue *#${issue.number}* ${action}: ${link}`;

    return {
      customerId: this.customerId, repo, deliveryId, action, issueId: String(issue.id), number: issue.number,
      title: issue.title, url: issue.html_url, state: issue.state, updatedAt: issue.updated_at,
      channel: this.slackChannelId, text, deliveryKey,
    };
  },
});
