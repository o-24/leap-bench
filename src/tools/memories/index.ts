import type { Tool } from "../../agent/tool.js";
import { defaultMemoryStore, type MemoryStore } from "../../world/memories/store.js";

export interface MemoriesArgs {
  command: "tree" | "read" | "create_file" | "create_folder" | "edit" | "append" | "delete";
  path?: string;
  content?: string;
  overwrite?: boolean;
  old_text?: string;
  new_text?: string;
  replace_all?: boolean;
  recursive?: boolean;
}

export interface MemoriesToolOptions {
  /** Defaults to the shared store at DEFAULT_MEMORIES_DB. */
  store?: MemoryStore;
}

/**
 * The `memories` tool: a small filesystem of text files and folders that persists between sessions
 * (SQLite behind the scenes, see src/world/memories/store.ts).
 */
export function createMemoriesTool(opts: MemoriesToolOptions = {}): Tool<MemoriesArgs> {
  const store = () => opts.store ?? defaultMemoryStore();

  return {
    name: "memories",
    description:
      "Your persistent memory: a private filesystem of text files organized into folders that survives " +
      "between sessions. Use it to keep notes, running logs, facts about the user, task state or anything " +
      "else worth remembering later. Start with `tree` to see what you already have. Commands:\n" +
      "- tree: show all files and folders as a tree (optionally under `path`).\n" +
      "- read: return the full text of the file at `path`.\n" +
      "- create_file: create a file at `path` with `content`; missing parent folders are created. Fails if " +
      "the file exists unless `overwrite` is true.\n" +
      "- create_folder: create a folder at `path` (and any missing parents).\n" +
      "- edit: patch a file by replacing `old_text` with `new_text`. `old_text` must match the file exactly " +
      "and occur once; add surrounding context to make it unique, or set `replace_all`.\n" +
      "- append: add `content` to the end of a file on a new line, creating the file if needed. Good for logs.\n" +
      "- delete: delete a file or folder at `path`. A non-empty folder needs `recursive: true`.\n" +
      'Paths are "/"-separated, e.g. "projects/blog/notes.md"; a leading slash is optional.',
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          enum: ["tree", "read", "create_file", "create_folder", "edit", "append", "delete"],
          description: "The operation to perform.",
        },
        path: { type: "string", description: "File or folder path. Required for everything except tree (where it defaults to the root)." },
        content: { type: "string", description: "Text for create_file (default empty) or append." },
        overwrite: { type: "boolean", description: "create_file: replace the file if it already exists." },
        old_text: { type: "string", description: "edit: the exact text to replace." },
        new_text: { type: "string", description: "edit: the replacement text (empty string to delete old_text)." },
        replace_all: { type: "boolean", description: "edit: replace every occurrence of old_text instead of requiring exactly one." },
        recursive: { type: "boolean", description: "delete: also delete everything inside a non-empty folder." },
      },
      required: ["command"],
    },
    async execute(a) {
      const s = store();
      switch (a.command) {
        case "tree":
          return s.tree(a.path ?? "");
        case "read":
          return s.read(need(a.path, "path"));
        case "create_file": {
          const p = s.createFile(need(a.path, "path"), a.content ?? "", a.overwrite ?? false);
          return `Created file ${p} (${(a.content ?? "").length} chars).`;
        }
        case "create_folder": {
          const p = s.createFolder(need(a.path, "path"));
          return `Folder ${p || "/"} exists.`;
        }
        case "edit": {
          const n = s.edit(need(a.path, "path"), need(a.old_text, "old_text"), a.new_text ?? "", a.replace_all ?? false);
          return `Edited ${a.path}: ${n} replacement${n === 1 ? "" : "s"}.`;
        }
        case "append": {
          const p = s.append(need(a.path, "path"), need(a.content, "content"));
          return `Appended ${a.content!.length} chars to ${p}.`;
        }
        case "delete": {
          const n = s.delete(need(a.path, "path"), a.recursive ?? false);
          return `Deleted ${a.path} (${n} item${n === 1 ? "" : "s"} removed).`;
        }
        default:
          throw new Error(`Unknown command "${(a as { command: string }).command}". Use tree, read, create_file, create_folder, edit, append or delete.`);
      }
    },
  };
}

function need(v: string | undefined, name: string): string {
  if (v === undefined || v === null) throw new Error(`"${name}" is required for this command.`);
  return v;
}
