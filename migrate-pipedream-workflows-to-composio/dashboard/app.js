// Fills the page from /api/records. Uses textContent so issue titles can't inject HTML.
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function showIssues(rows) {
  const list = document.querySelector("#issues");
  list.replaceChildren();
  if (!rows.length) list.append(el("p", "No issue events yet. Open an issue in a connected repo.", "empty"));
  for (const row of rows) {
    const card = el("article", "", "card");
    card.append(
      el("span", row.state, `badge ${row.state}`),
      el("h3", `#${row.number} ${row.title}`),
      el("p", `${row.customer_id} · ${row.repo} · updated on GitHub ${new Date(row.source_updated_at).toISOString()}`, "detail"),
    );
    if (row.needs_reconciliation) card.append(el("p", "Two different versions arrived for the same moment. Check the issue on GitHub.", "attention"));
    list.append(card);
  }
}

function showNotifications(rows) {
  const list = document.querySelector("#notifications");
  list.replaceChildren();
  if (!rows.length) list.append(el("p", "No Slack messages queued yet.", "empty"));
  for (const row of rows) {
    const card = el("article", "", "card");
    card.append(
      el("span", row.status.replace("_", " "), `badge ${row.status}`),
      el("h3", row.text),
      el("p", `${row.event_key} · attempts: ${row.attempts}${row.source === "pipedream" ? " · sent earlier by Pipedream" : ""}`, "detail"),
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
      el("span", `${data.counts.deliveries} events accepted`),
      el("span", `${data.counts.quarantine} set aside`),
    );
    showIssues(data.issues);
    showNotifications(data.notifications);
  } catch (error) {
    document.querySelector("#status").textContent = error.message;
  } finally {
    setTimeout(refresh, 5000);
  }
}
refresh();
