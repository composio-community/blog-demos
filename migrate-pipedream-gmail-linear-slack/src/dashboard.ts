// Read-only local page showing support tickets, their Linear issues and the status of each job.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const databasePath = process.env.DATABASE_PATH ?? "data/app.sqlite";
const port = Number(process.env.DASHBOARD_PORT ?? 3001);
const files: Record<string, [string, string]> = {
  "/": ["text/html", "index.html"],
  "/app.js": ["text/javascript", "app.js"],
  "/style.css": ["text/css", "style.css"],
};

const server = createServer((req, res) => {
  const reply = (status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, {
      "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    });
    res.end(body);
  };
  // The page shows customer data, so it only answers on this machine
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? "")) return reply(403, "text/plain", "Local access only");
  if (req.method !== "GET") return reply(405, "text/plain", "Read-only");

  const file = files[req.url ?? ""];
  if (file) return reply(200, file[0], readFileSync(new URL(`../dashboard/${file[1]}`, import.meta.url)));
  if (req.url !== "/api/records") return reply(404, "text/plain", "Not found");

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(databasePath, { readOnly: true });
    const all = (sql: string) => db!.prepare(sql).all();
    const count = (table: string) => Number(db!.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
    reply(200, "application/json", JSON.stringify({
      tickets: all("SELECT * FROM tickets ORDER BY last_email_at DESC LIMIT 20"),
      jobs: all("SELECT id, message_id, kind, stage, status, attempts, title, sender, slack_ts, last_error, source FROM outbox ORDER BY id DESC LIMIT 20"),
      counts: { deliveries: count("deliveries"), quarantine: count("quarantine") },
      readAt: new Date().toISOString(),
    }));
  } catch {
    reply(503, "application/json", JSON.stringify({ error: "No database yet. Start the receiver and load your routes first." }));
  } finally {
    db?.close();
  }
});

server.listen(port, "127.0.0.1", () => console.log(`Dashboard: http://localhost:${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close());
