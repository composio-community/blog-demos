// Lists the Linear teams the team's connection can see, to fill in linearTeamId.
// Usage: npm run linear-teams -- <teamId>
import { sessionFor } from "../src/composio.ts";

const teamId = process.argv[2];
if (!teamId) throw new Error("Usage: npm run linear-teams -- <teamId>");

const session = await sessionFor(teamId);
const result = await session.execute("LINEAR_RUN_QUERY_OR_MUTATION", { query_or_mutation: "query { teams { nodes { id key name } } }" });
if (result.resultType !== "completed") throw new Error(`Linear said no: ${result.error}`);
const data = result.data as { data?: { teams?: { nodes?: { id: string; key: string; name: string }[] } } };
for (const team of data.data?.teams?.nodes ?? []) console.log(`${team.id}  ${team.key}  ${team.name}`);
