// Step 4 of the Pipedream workflow: mark the delivery as sent and keep Slack's receipt.
// Each saved value is one receipt for the Composio app's checkpoint import.
export default defineComponent({
  props: {
    records: { type: "data_store", label: "Support records" },
  },
  async run({ steps }) {
    const { deliveryKey, channel, text, ...event } = steps.update_support_record.$return_value;
    const sent = steps.post_to_slack.$return_value;
    if (sent?.channel !== channel || !sent?.ts) {
      throw new Error("Slack didn't confirm the post to this channel. Check the channel before replaying.");
    }
    const receipt = { ...event, receipt: { channel: sent.channel, ts: sent.ts } };
    await this.records.set(deliveryKey, { status: "sent", ...receipt });
    return receipt;
  },
});
