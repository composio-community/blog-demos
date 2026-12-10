// Fills the page from /api/records. Uses textContent so email subjects can't inject HTML.
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function showTickets(rows) {
  const list = document.querySelector("#tickets");
  list.replaceChildren();
  if (!rows.length) list.append(el("p", "No emails yet. Send one to the support inbox.", "empty"));
  for (const row of rows) {
    const card = el("article", "", "card");
    const linear = row.linear_identifier ? el("a", row.linear_identifier) : el("span", "Linear issue not created yet", "detail");
    if (row.linear_url) linear.href = row.linear_url;
    card.append(
      el("h3", row.subject),
      el("p", `${row.customer} · ${row.emails} email${row.emails === 1 ? "" : "s"} · last ${new Date(row.last_email_at).toISOString()}`, "detail"),
      linear,
    );
    list.append(card);
  }
}

function showJobs(rows) {
  const list = document.querySelector("#jobs");
  list.replaceChildren();
  if (!rows.length) list.append(el("p", "No jobs queued yet.", "empty"));
  for (const row of rows) {
    const card = el("article", "", "card");
    const step = row.kind === "issue" ? "New issue" : "Comment";
    card.append(
      el("span", row.status.replace("_", " "), `badge ${row.status}`),
      el("h3", `${step}: ${row.title}`),
      el("p", `${row.sender} · stage: ${row.stage} · attempts: ${row.attempts}${row.source === "pipedream" ? " · handled earlier by Pipedream" : ""}`, "detail"),
    );
    if (row.slack_ts) card.append(el("p", `Slack message ${row.slack_ts}`, "detail"));
    if (row.last_error) card.append(el("p", row.last_error, "attention"));
    list.append(card);
  }
}

async function refresh() {
  try {
    const response = await fetch("/api/records");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    document.querySelector("#status").textContent = `Database read at ${data.readAt}`;
    document.querySelector("#counts").replaceChildren(
      el("span", `${data.counts.deliveries} emails accepted`),
      el("span", `${data.counts.quarantine} set aside`),
    );
    showTickets(data.tickets);
    showJobs(data.jobs);
  } catch (error) {
    document.querySelector("#status").textContent = error.message;
  } finally {
    setTimeout(refresh, 5000);
  }
}
refresh();
