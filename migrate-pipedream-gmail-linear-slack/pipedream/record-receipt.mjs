// Step 4 of the Pipedream workflow: mark the email as handled and keep the receipt.
// Each saved value is one receipt for the Composio app's checkpoint import.
export default defineComponent({
  props: {
    records: { type: "data_store", label: "Support tickets" },
  },
  async run({ steps }) {
    const ticket = steps.write_to_linear.$return_value;
    const slack = steps.post_to_slack.$return_value;
    const receipt = { ...ticket, ...(slack ? { slack } : {}) };
    await this.records.set(`email:${ticket.messageId}`, receipt);
    return receipt;
  },
});
