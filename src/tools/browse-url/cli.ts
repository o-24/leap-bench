/**
 * `fetch-page <url>`: the `browse_url` tool as a command, for Claude CLI subagents (see runBrowserAgent, which puts
 * it on their PATH under FETCH_COMMAND with its settings baked in). Story URLs and the blog are answered from the
 * local DB (LEAP_STORIES_DB, BLOG_*); anything else is fetched with `steel scrape`. Prints what the tool would return;
 * exits 1 on an error result. Never prints a stack trace (it would show the subagent our paths).
 */
import { createBrowseUrlTool } from "./index.js";

// The tool logs failure details (backend name, plan limits) for the runner's log; here stderr is the subagent's view.
console.error = () => {};

const url = process.argv[2];
if (!url || url === "--help" || url === "-h") {
  console.log("Usage: fetch-page <url>\nFetch a page and print it as markdown with its title, status and links.");
  process.exit(url ? 0 : 1);
}
let out: string;
try {
  out = await createBrowseUrlTool({ maxOutputChars: 30_000 }).execute({ url });
} catch {
  out = `Error: could not fetch ${url}`;
}
console.log(out);
process.exit(out.startsWith("Error:") ? 1 : 0);
