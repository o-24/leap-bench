"use client";

import React from "react";

type LineType = "same" | "added" | "removed";

type MarkdownLine = {
  text: string;
  type: LineType;
};

type Block =
  | { type: "h1" | "h2" | "h3"; line: MarkdownLine }
  | { type: "ul"; items: MarkdownLine[] }
  | { type: "ol"; items: Array<MarkdownLine & { marker: string }> }
  | { type: "p"; lines: MarkdownLine[] }
  | {
      type: "table";
      headers: { cells: string[]; type: LineType };
      rows: Array<{ cells: string[]; type: LineType }>;
    }
  | { type: "hr" }
  | { type: "code"; lines: string[]; lang?: string };

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*|_[^_]+_)/g;

function normalizeHref(href: string): string {
  return /^https?:\/\//i.test(href) ? href : `https://${href}`;
}

function parseInline(text: string): React.ReactNode[] {
  const result: React.ReactNode[] = [];
  let lastIndex = 0;
  let matchIndex = 0;

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const token = match[0];
    const start = match.index ?? 0;

    if (start > lastIndex) {
      result.push(text.slice(lastIndex, start));
    }

    const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (linkMatch) {
      result.push(
        <a
          key={`link-${matchIndex}`}
          href={normalizeHref(linkMatch[2])}
          target="_blank"
          rel="noreferrer"
          className="text-sky-700 underline decoration-sky-300 underline-offset-2 transition-colors hover:text-sky-800 hover:decoration-sky-500"
        >
          {parseInline(linkMatch[1])}
        </a>
      );
      lastIndex = start + token.length;
      matchIndex += 1;
      continue;
    }

    if (token.startsWith("`") && token.endsWith("`")) {
      result.push(<code key={`code-${matchIndex}`} className="font-mono text-[0.85em] bg-zinc-100 text-zinc-800 rounded px-1 py-0.5">{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      result.push(<strong key={`strong-${matchIndex}`}>{parseInline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      result.push(<s key={`strike-${matchIndex}`}>{parseInline(token.slice(2, -2))}</s>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      result.push(<strong key={`bold-${matchIndex}`}>{parseInline(token.slice(1, -1))}</strong>);
    } else if (token.startsWith("_") && token.endsWith("_")) {
      result.push(<em key={`em-${matchIndex}`}>{parseInline(token.slice(1, -1))}</em>);
    } else {
      result.push(token);
    }

    lastIndex = start + token.length;
    matchIndex += 1;
  }

  if (lastIndex < text.length) {
    result.push(text.slice(lastIndex));
  }

  return result;
}

function parseRow(row: string): string[] {
  return row.split("|").slice(1, -1).map((cell) => cell.trim());
}

function parseMarkdownLines(lines: MarkdownLine[]): Block[] {
  const blocks: Block[] = [];
  let index = 0;
  let paragraphLines: MarkdownLine[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ type: "p", lines: paragraphLines });
      paragraphLines = [];
    }
  };

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.text.trim();

    if (line.text.startsWith("# ")) {
      flushParagraph();
      blocks.push({ type: "h1", line: { ...line, text: line.text.slice(2) } });
      index += 1;
      continue;
    }
    if (line.text.startsWith("## ")) {
      flushParagraph();
      blocks.push({ type: "h2", line: { ...line, text: line.text.slice(3) } });
      index += 1;
      continue;
    }
    if (line.text.startsWith("### ")) {
      flushParagraph();
      blocks.push({ type: "h3", line: { ...line, text: line.text.slice(4) } });
      index += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      blocks.push({ type: "hr" });
      index += 1;
      continue;
    }

    if (line.text.startsWith("- ") || line.text.startsWith("* ")) {
      flushParagraph();
      const items: MarkdownLine[] = [];
      while (
        index < lines.length &&
        (lines[index].text.startsWith("- ") || lines[index].text.startsWith("* "))
      ) {
        items.push({ ...lines[index], text: lines[index].text.slice(2) });
        index += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    if (/^\d+\. /.test(line.text)) {
      flushParagraph();
      const items: Array<MarkdownLine & { marker: string }> = [];
      while (index < lines.length) {
        const current = lines[index];
        const match = current.text.match(/^(\d+)\. (.*)$/);
        if (match) {
          items.push({ type: current.type, marker: match[1], text: match[2] });
          index += 1;
          continue;
        }
        if (
          current.text.trim() === "" &&
          index + 1 < lines.length &&
          /^\d+\. /.test(lines[index + 1].text)
        ) {
          index += 1;
          continue;
        }
        break;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    if (trimmed.startsWith("|")) {
      flushParagraph();
      const tableLines: MarkdownLine[] = [];
      while (index < lines.length && lines[index].text.trim().startsWith("|")) {
        tableLines.push(lines[index]);
        index += 1;
      }
      if (tableLines.length >= 2) {
        blocks.push({
          type: "table",
          headers: { cells: parseRow(tableLines[0].text), type: tableLines[0].type },
          rows: tableLines.slice(2).map((tableLine) => ({
            cells: parseRow(tableLine.text),
            type: tableLine.type,
          })),
        });
      } else {
        paragraphLines.push(...tableLines);
      }
      continue;
    }

    if (trimmed.startsWith("```")) {
      flushParagraph();
      const lang = trimmed.slice(3).trim() || undefined;
      index += 1;
      const codeLines: string[] = [];
      while (index < lines.length && !lines[index].text.trim().startsWith("```")) {
        codeLines.push(lines[index].text);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", lines: codeLines, lang });
      continue;
    }

    if (trimmed === "") {
      flushParagraph();
      index += 1;
      continue;
    }

    if (trimmed.startsWith("**")) {
      flushParagraph();
      blocks.push({ type: "p", lines: [line] });
      index += 1;
      continue;
    }

    paragraphLines.push(line);
    index += 1;
  }

  flushParagraph();
  return blocks;
}

function blocksFromText(text: string): Block[] {
  return parseMarkdownLines(
    (text ?? "").split("\n").map((line) => ({ text: line, type: "same" as const }))
  );
}

function renderInline(text: string) {
  return parseInline(text);
}

function renderParagraphLines(lines: MarkdownLine[]) {
  return lines.map((line, index) => (
    <React.Fragment key={`${line.type}:${index}:${line.text}`}>
      {index > 0 ? " " : null}
      {renderInline(line.text)}
    </React.Fragment>
  ));
}

function renderBlocks(blocks: Block[]) {
  return blocks.map((block, index) => {
    if (block.type === "h1") {
      return <h1 key={index} className="text-xl font-bold text-zinc-900 mt-6 mb-2 first:mt-0">{renderInline(block.line.text)}</h1>;
    }
    if (block.type === "h2") {
      return <h2 key={index} className="text-base font-semibold text-zinc-800 mt-5 mb-1.5 first:mt-0">{renderInline(block.line.text)}</h2>;
    }
    if (block.type === "h3") {
      return <h3 key={index} className="text-sm font-semibold text-zinc-700 mt-4 mb-1 first:mt-0">{renderInline(block.line.text)}</h3>;
    }
    if (block.type === "hr") {
      return <hr key={index} className="border-zinc-200 my-4" />;
    }
    if (block.type === "ul") {
      return (
        <ul key={index} className="list-disc list-outside ml-4 mb-2 space-y-0.5">
          {block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item.text)}</li>)}
        </ul>
      );
    }
    if (block.type === "ol") {
      return (
        <ol key={index} className="mb-2 space-y-0.5">
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex} className="flex gap-1.5">
              <span className="flex-shrink-0 text-zinc-500 select-none tabular-nums">{item.marker ?? `${itemIndex + 1}`}.</span>
              <span>{renderInline(item.text)}</span>
            </li>
          ))}
        </ol>
      );
    }
    if (block.type === "table") {
      return (
        <div key={index} className="overflow-x-auto mb-3">
          <table className="min-w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-zinc-300 bg-zinc-50">
                {block.headers.cells.map((cell, cellIndex) => (
                  <th key={cellIndex} className="py-1.5 px-3 text-left font-semibold text-zinc-700 whitespace-nowrap">
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-zinc-100 even:bg-zinc-50/50">
                  {row.cells.map((cell, cellIndex) => (
                    <td key={cellIndex} className="py-1.5 px-3 text-zinc-600 align-top">
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (block.type === "p") {
      return <p key={index} className="mb-2 last:mb-0">{renderParagraphLines(block.lines)}</p>;
    }
    if (block.type === "code") {
      return (
        <pre key={index} className="bg-zinc-100 rounded-md p-3 mb-2 overflow-x-auto">
          <code className="text-xs font-mono text-zinc-700 whitespace-pre">{block.lines.join("\n")}</code>
        </pre>
      );
    }
    return null;
  });
}

export function MarkdownRenderer({ text }: { text: string }) {
  const blocks = blocksFromText(text);
  return <div className="text-sm text-zinc-700 leading-relaxed">{renderBlocks(blocks)}</div>;
}
