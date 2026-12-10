// Step 2 of the Pipedream workflow: skip emails already handled, then write to Linear. A new thread
// gets a new issue, and a reply becomes a comment on its thread's issue. The Data Store maps threads to issues.
export default defineComponent({
  props: {
    linear: { type: "app", app: "linear_app" },
    records: { type: "data_store", label: "Support tickets" },
    teamId: { type: "string", label: "Team ID (the external_user_id you use with Connect)" },
    linearTeamId: { type: "string", label: "Linear team ID" },
  },
  async run({ steps, $ }) {
    // The Gmail trigger passes the Gmail API message
    const message = steps.trigger.event;
    const header = (name) => message.payload.headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
    const email = {
      teamId: this.teamId,
      messageId: message.id,
      threadId: message.threadId,
      from: header("from"),
      subject: header("subject") || "(no subject)",
      receivedAt: new Date(Number(message.internalDate)).toISOString().replace(".000Z", "Z"),
    };
    if (await this.records.has(`email:${email.messageId}`)) return $.flow.exit("Already handled");

    const linear = async (query, variables) => {
      const response = await fetch("https://api.linear.app/graphql", {
        method: "POST",
        headers: { authorization: this.linear.$auth.api_key, "content-type": "application/json" },
        body: JSON.stringify({ query, variables }),
      });
      return response.json();
    };

    const issue = await this.records.get(`thread:${email.threadId}`);
    if (issue) {
      const result = await linear(`mutation ($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, {
        input: { issueId: issue.id, body: `**Reply from ${email.from}**\n\n${message.snippet}` },
      });
      if (!result.data?.commentCreate?.success) throw new Error(`Linear said no: ${JSON.stringify(result.errors)}`);
      return { ...email, kind: "comment", linear: issue };
    }

    const result = await linear(`mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { issue { id identifier url } } }`, {
      input: { teamId: this.linearTeamId, title: email.subject, description: `**From:** ${email.from}\n\n${message.snippet}` },
    });
    const created = result.data?.issueCreate?.issue;
    if (!created) throw new Error(`Linear said no: ${JSON.stringify(result.errors)}`);
    await this.records.set(`thread:${email.threadId}`, created);
    return { ...email, kind: "issue", linear: created };
  },
});
