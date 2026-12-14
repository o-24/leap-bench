import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export const DEFAULT_MEMORIES_DB =
  process.env.LEAP_MEMORIES_DB?.trim() || join(import.meta.dir, "..", "..", "..", "data", "memories.db");

export interface MemoryNode {
  /** Normalized path: no leading or trailing slash, "/"-separated. The root is "". */
  path: string;
  kind: "file" | "dir";
  /** File size in characters; 0 for folders. */
  size: number;
  updatedAt: string;
}

/**
 * Canonical path form used as the key: segments joined by "/", no leading/trailing/double slashes.
 * "" is the root. Throws on "." / ".." segments and control characters.
 */
export function normalizePath(raw: string | undefined): string {
  const parts = (raw ?? "").split("/").map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === "." || p === "..") throw new Error(`Invalid path "${raw}": "." and ".." segments are not allowed.`);
    if (/[\x00-\x1f]/.test(p)) throw new Error(`Invalid path "${raw}": control characters are not allowed.`);
  }
  return parts.join("/");
}

/**
 * A filesystem-like store of text files and folders in one SQLite table, keyed by full path.
 * Folders are explicit rows, so empty folders exist; a file's ancestors are always present.
 */
export class MemoryStore {
  private readonly db: Database;

  constructor(path: string = DEFAULT_MEMORIES_DB) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.run(`CREATE TABLE IF NOT EXISTS nodes (
      path       TEXT PRIMARY KEY,
      kind       TEXT NOT NULL CHECK (kind IN ('file', 'dir')),
      content    TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
  }

  /** Kind of the node at `path`, or null if nothing is there. The root is always a folder. */
  kind(path: string): "file" | "dir" | null {
    const p = normalizePath(path);
    if (!p) return "dir";
    const row = this.db.query("SELECT kind FROM nodes WHERE path = ?").get(p) as { kind: "file" | "dir" } | null;
    return row?.kind ?? null;
  }

  /** Create a folder and any missing ancestors. No-op if it already exists. */
  createFolder(path: string): string {
    const p = normalizePath(path);
    if (!p) return p;
    this.db.transaction(() => this.mkdirp(p))();
    return p;
  }

  /** Create a file (and missing parent folders). Fails if something is already there unless `overwrite`. */
  createFile(path: string, content = "", overwrite = false): string {
    const p = this.filePath(path);
    this.db.transaction(() => {
      const existing = this.kind(p);
      if (existing === "dir") throw new Error(`"${p}" is a folder.`);
      if (existing === "file" && !overwrite) {
        throw new Error(`File "${p}" already exists. Use edit or append to change it, or pass overwrite: true to replace it.`);
      }
      this.mkdirp(parentOf(p));
      this.put(p, "file", content);
    })();
    return p;
  }

  read(path: string): string {
    return this.fileRow(this.filePath(path)).content;
  }

  /**
   * Replace `oldText` with `newText` in a file. `oldText` must occur exactly once unless `replaceAll`.
   * Returns the number of replacements made.
   */
  edit(path: string, oldText: string, newText: string, replaceAll = false): number {
    const p = this.filePath(path);
    if (!oldText) throw new Error("old_text must not be empty.");
    if (oldText === newText) throw new Error("old_text and new_text are identical.");
    return this.db.transaction(() => {
      const { content } = this.fileRow(p);
      const pieces = content.split(oldText);
      const count = pieces.length - 1;
      if (count === 0) throw new Error(`old_text was not found in "${p}". It must match the file exactly, including whitespace.`);
      if (count > 1 && !replaceAll) {
        throw new Error(`old_text occurs ${count} times in "${p}". Add surrounding context to make it unique, or pass replace_all: true.`);
      }
      this.put(p, "file", pieces.join(newText));
      return count;
    })();
  }

  /** Append to a file, creating it (and parent folders) if missing. Starts on a new line if the file doesn't end with one. */
  append(path: string, content: string): string {
    const p = this.filePath(path);
    this.db.transaction(() => {
      const existing = this.kind(p);
      if (existing === "dir") throw new Error(`"${p}" is a folder.`);
      if (existing === null) {
        this.mkdirp(parentOf(p));
        this.put(p, "file", content);
        return;
      }
      const old = this.fileRow(p).content;
      this.put(p, "file", old && !old.endsWith("\n") ? `${old}\n${content}` : old + content);
    })();
    return p;
  }

  /**
   * Delete a file or folder. A non-empty folder needs `recursive`. With an empty path and `recursive`,
   * everything is deleted. Returns the number of nodes removed.
   */
  delete(path: string, recursive = false): number {
    const p = normalizePath(path);
    return this.db.transaction(() => {
      const kind = this.kind(p);
      if (kind === null) throw new Error(`Nothing exists at "${p}".`);
      if (kind === "file") return this.db.query("DELETE FROM nodes WHERE path = ?").run(p).changes;

      const children = this.descendants(p).length;
      if (children > 0 && !recursive) {
        throw new Error(`Folder "${p || "/"}" is not empty (${children} item${children === 1 ? "" : "s"} inside). Pass recursive: true to delete it and everything in it.`);
      }
      if (!p) return this.db.query("DELETE FROM nodes").run().changes;
      const prefix = `${p}/`;
      return this.db
        .query("DELETE FROM nodes WHERE path = ?1 OR substr(path, 1, length(?2)) = ?2")
        .run(p, prefix).changes;
    })();
  }

  /** Every node under `path` (not including it), sorted by path. */
  descendants(path = ""): MemoryNode[] {
    const p = normalizePath(path);
    const cols = "path, kind, length(content) AS size, updated_at AS updatedAt";
    const rows = p
      ? this.db.query(`SELECT ${cols} FROM nodes WHERE substr(path, 1, length(?1)) = ?1`).all(`${p}/`)
      : this.db.query(`SELECT ${cols} FROM nodes`).all();
    return (rows as MemoryNode[]).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** Render the folder at `path` as an indented tree, folders first. */
  tree(path = ""): string {
    const root = normalizePath(path);
    const kind = this.kind(root);
    if (kind === null) throw new Error(`Nothing exists at "${root}".`);
    if (kind === "file") throw new Error(`"${root}" is a file; tree takes a folder.`);

    const byParent = new Map<string, MemoryNode[]>();
    for (const n of this.descendants(root)) {
      const parent = parentOf(n.path);
      byParent.set(parent, [...(byParent.get(parent) ?? []), n]);
    }

    const lines = [root ? `${root}/` : "/"];
    const walk = (dir: string, indent: string) => {
      const kids = (byParent.get(dir) ?? []).sort(
        (a, b) => (a.kind === b.kind ? (a.path < b.path ? -1 : 1) : a.kind === "dir" ? -1 : 1),
      );
      kids.forEach((n, i) => {
        const last = i === kids.length - 1;
        const name = n.path.slice(n.path.lastIndexOf("/") + 1);
        lines.push(`${indent}${last ? "└── " : "├── "}${n.kind === "dir" ? `${name}/` : `${name} (${n.size} chars)`}`);
        if (n.kind === "dir") walk(n.path, indent + (last ? "    " : "│   "));
      });
    };
    walk(root, "");
    if (lines.length === 1) lines.push("(empty)");
    return lines.join("\n");
  }

  close(): void {
    this.db.close();
  }

  private filePath(path: string): string {
    const p = normalizePath(path);
    if (!p) throw new Error("A file path is required.");
    return p;
  }

  private fileRow(p: string): { content: string } {
    const row = this.db.query("SELECT kind, content FROM nodes WHERE path = ?").get(p) as
      | { kind: string; content: string }
      | null;
    if (!row) throw new Error(`File "${p}" does not exist.`);
    if (row.kind !== "file") throw new Error(`"${p}" is a folder.`);
    return row;
  }

  /** Ensure `p` and all its ancestors exist as folders. Call inside a transaction. */
  private mkdirp(p: string): void {
    if (!p) return;
    const parts = p.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      const kind = this.kind(dir);
      if (kind === "file") throw new Error(`"${dir}" is a file, so nothing can be created inside it.`);
      if (kind === null) this.put(dir, "dir", "");
    }
  }

  private put(path: string, kind: "file" | "dir", content: string): void {
    const now = new Date().toISOString();
    this.db
      .query(`INSERT INTO nodes (path, kind, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(path) DO UPDATE SET kind = excluded.kind, content = excluded.content, updated_at = excluded.updated_at`)
      .run(path, kind, content, now, now);
  }
}

function parentOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

let shared: MemoryStore | undefined;
/** Lazily opened store at DEFAULT_MEMORIES_DB, shared by the tools. */
export function defaultMemoryStore(): MemoryStore {
  return (shared ??= new MemoryStore());
}
