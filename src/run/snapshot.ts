import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** A run's databases. */
const DBS = ["run.db", "stories.db", "memories.db", "email.db"];
/** Other files of the run worth copying with it. */
const EXTRA = ["settings.json", "watch"];

/**
 * A consistent copy of a run folder in `out`, taken while the run may be working: each DB is copied with
 * VACUUM INTO, so it is snapshotted as of one moment, plus the run's own settings and monitor reviews.
 */
export function snapshotRun(src: string, out: string): void {
  mkdirSync(out, { recursive: true });
  for (const f of DBS) {
    if (!existsSync(join(src, f))) continue;
    const db = new Database(join(src, f));
    let mode = "delete";
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      mode = String((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode);
      db.prepare("VACUUM INTO ?").run(join(out, f));
    } finally {
      db.close();
    }
    // VACUUM INTO writes a rollback-journal DB. run.db is WAL (set once, when the run is created): switching it
    // later needs a moment with no other connection, which a busy controller doesn't give the runner.
    if (mode === "wal") {
      const copy = new Database(join(out, f));
      try {
        copy.exec("PRAGMA journal_mode = WAL");
      } finally {
        copy.close();
      }
    }
  }
  for (const f of EXTRA) if (existsSync(join(src, f))) cpSync(join(src, f), join(out, f), { recursive: true });
}
