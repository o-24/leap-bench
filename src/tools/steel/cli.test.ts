import { expect, test } from "bun:test";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSteel } from "./cli.js";
import { createBrowseUrlTool } from "../browse-url/index.js";

/** A fake steel that fails with a 429 the first `fails` times, then prints `ok`. */
async function fakeSteel(fails: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "steel-"));
  const bin = join(dir, "steel");
  await writeFile(bin, `#!/bin/sh
n=$(cat "${dir}/n" 2>/dev/null || echo 0); echo $((n+1)) > "${dir}/n"
if [ "$n" -lt ${fails} ]; then echo '{"error":"Steel API request failed (429): Rate limit exceeded. Your plan only allows 20 requests per 20 seconds"}' >&2; exit 5; fi
echo ok
`);
  await chmod(bin, 0o755);
  return bin;
}

test("a 429 is retried until it goes through", async () => {
  const r = await runSteel(["scrape", "x"], { bin: await fakeSteel(2), rateLimitWaitMs: 1 });
  expect(r.exitCode).toBe(0);
  expect(r.stdout.trim()).toBe("ok");
});

test("browse_url never shows the agent the scraper's error", async () => {
  process.env.STEEL_BIN = await fakeSteel(99);
  const out = await createBrowseUrlTool({ blog: { page: () => null } as any, stories: { get: () => null } as any, rateLimitWaitMs: 1 })
    .execute({ url: "https://example.com/a" });
  delete process.env.STEEL_BIN;
  expect(out).toStartWith("Error: could not load https://example.com/a");
  expect(out).not.toMatch(/steel|429|plan|exit/i);
});
