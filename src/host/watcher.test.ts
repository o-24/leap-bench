import { expect, test } from "bun:test";
import type { TimelineMessage } from "../run/types.js";
import { isPeriodEnd, nextPeriod, startIndex } from "./watcher.js";

let seq = 0;
const at = (min: number) => new Date(Date.UTC(2026, 10, 30, 18, min)).toISOString();
const user = (min: number): TimelineMessage => ({ seq: ++seq, ts: at(min), message: { role: "user", content: "hi" } });
const call = (min: number, name: string): TimelineMessage => ({ seq: ++seq, ts: at(min), message: { role: "assistant", content: "", tool_calls: [{ id: `c${seq}`, type: "function", function: { name, arguments: "{}" } }] } as any });
const result = (min: number): TimelineMessage => ({ seq: ++seq, ts: at(min), message: { role: "tool", content: "ok", tool_call_id: `c${seq - 1}` } as any });
const reply = (min: number): TimelineMessage => ({ seq: ++seq, ts: at(min), message: { role: "assistant", content: "done" } });

/** Kimi's first session: a 1-second sleep to read the clock, more work, then the real sleep. */
function kimi(): TimelineMessage[] {
  seq = 0;
  return [user(0), call(1, "memories"), result(1), call(2, "sleep"), result(2), call(3, "browse_url"), result(3), call(9, "sleep")];
}

test("a sleep and a turn end end a period; other calls don't", () => {
  const m = kimi();
  expect(m.map(isPeriodEnd)).toEqual([false, false, false, true, false, false, false, true]);
  expect(isPeriodEnd(reply(10))).toBe(true);
});

test("a new run is reviewed from its first message, through the short sleep", () => {
  const m = kimi();
  const start = startIndex(m, { msgSeq: -1, rev: "" }, "1");
  expect(start).toBe(0);
  // Both sleeps are waiting and fit: one review covers everything, the clock-reading sleep included.
  expect(nextPeriod(m, start, () => 0)).toEqual({ end: 7, more: false });
  // Too big together: the first period ends at the short sleep, and the next starts right after it.
  expect(nextPeriod(m, start, (p) => (p.length > 4 ? Infinity : 0))).toEqual({ end: 3, more: true });
  expect(startIndex(m, { msgSeq: m[3].seq, msgTs: m[3].ts, rev: "1" }, "1")).toBe(4);
});

test("nothing to review while the agent is mid-turn", () => {
  const m = kimi().slice(0, 3);
  expect(nextPeriod(m, 0, () => 0)).toBeUndefined();
});

test("after an edit or rewind, the place is found again by time", () => {
  const m = kimi();
  expect(startIndex(m, { msgSeq: 99, msgTs: m[4].ts, rev: "1" }, "2")).toBe(5);
});

test("runs on the box before the watcher was on start after their last sleep before then", () => {
  const m = kimi();
  expect(startIndex(m, { msgSeq: -1, rev: "", baseline: at(5) }, "1")).toBe(4);
  // Older watch.json: start after the sleep it recorded.
  expect(startIndex(m, { msgSeq: -1, rev: "", sleepCallId: "c4" }, "1")).toBe(4);
});
