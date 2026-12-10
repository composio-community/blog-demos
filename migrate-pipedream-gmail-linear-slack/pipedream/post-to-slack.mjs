// Step 3 of the Pipedream workflow: post new tickets to the team's Slack channel. Replies stop at Linear.
// Keep automatic retries off for this workflow: a timeout can happen after Slack has already posted.
export default defineComponent({
  props: {
    slack: { type: "app", app: "slack_bot" },
    channel: { type: "string", label: "Slack channel ID" },
  },
  async run({ steps }) {
    const ticket = steps.write_to_linear.$return_value;
    if (ticket.kind !== "issue") return null;

    // Slack needs &, < and > escaped in message text
    const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const response = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { authorization: `Bearer ${this.slack.$auth.bot_token}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        channel: this.channel,
        text: `New support email from *${escape(ticket.from)}*: <${ticket.linear.url}|${ticket.linear.identifier} ${escape(ticket.subject)}>`,
        unfurl_links: false,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    if (!result.ok) throw new Error(`Slack said no: ${result.error}`);
    return { channel: result.channel, ts: result.ts };
  },
});
