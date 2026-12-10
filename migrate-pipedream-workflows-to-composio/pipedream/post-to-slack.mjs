// Step 3 of the Pipedream workflow: post the message with the customer's Slack bot.
// Keep automatic retries off for this workflow: a timeout can happen after Slack has already posted.
export default defineComponent({
  props: {
    slack: { type: "app", app: "slack_bot" },
  },
  async run({ steps }) {
    const { channel, text } = steps.update_support_record.$return_value;
    const response = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.slack.$auth.bot_token}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ channel, text, unfurl_links: false, unfurl_media: false }),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    if (!result.ok) throw new Error(`Slack said no: ${result.error}`);
    return { channel: result.channel, ts: result.ts };
  },
});
