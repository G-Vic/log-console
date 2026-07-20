import test from "node:test";
import assert from "node:assert/strict";
import { filterLogEntries, mergeHistoryEntries, normalizeSearchConfig } from "./logs.js";

function entries(...lines) {
  return lines.map((line, index) => ({ number: index + 1, kind: "stdout", line }));
}

test("normalizes keyword and clamps context line counts", () => {
  assert.deepEqual(normalizeSearchConfig({ keyword: "  ERROR  ", before: -2, after: 80, caseSensitive: 1 }), {
    keyword: "ERROR",
    before: 0,
    after: 50,
    caseSensitive: true,
  });
});

test("filters literal keyword case-insensitively with context", () => {
  const result = filterLogEntries(entries("start", "before", "Error happened", "after", "end"), {
    keyword: "error",
    before: 1,
    after: 1,
  });
  const rows = result.items.filter((item) => item.type === "line");
  assert.equal(result.matchCount, 1);
  assert.equal(result.visibleCount, 3);
  assert.deepEqual(rows.map((item) => item.entry.number), [2, 3, 4]);
  assert.equal(rows[1].matched, true);
});

test("case-sensitive search only matches exact casing", () => {
  const result = filterLogEntries(entries("error", "ERROR", "Error"), {
    keyword: "ERROR",
    before: 0,
    after: 0,
    caseSensitive: true,
  });
  assert.equal(result.matchCount, 1);
  assert.equal(result.items.find((item) => item.type === "line").entry.number, 2);
});

test("merges overlapping contexts and reports omitted gaps", () => {
  const result = filterLogEntries(entries("MATCH", "one", "two", "MATCH", "four", "five", "six"), {
    keyword: "MATCH",
    before: 0,
    after: 1,
  });
  assert.deepEqual(
    result.items.map((item) => item.type === "gap" ? `gap:${item.count}` : item.entry.number),
    [1, 2, "gap:1", 4, 5, "gap:2"],
  );
});

test("empty keyword leaves all log entries visible", () => {
  const result = filterLogEntries(entries("one", "two"), { keyword: "" });
  assert.equal(result.filtered, false);
  assert.equal(result.visibleCount, 2);
  assert.equal(result.items.length, 2);
});

test("merges a larger history snapshot with newer live lines", () => {
  const history = entries("one", "two", "three", "four", "five");
  const current = entries("four", "five", "six", "seven");
  const merged = mergeHistoryEntries(history, current);
  assert.deepEqual(merged.map((entry) => entry.line), ["one", "two", "three", "four", "five", "six", "seven"]);
  assert.deepEqual(merged.map((entry) => entry.number), [1, 2, 3, 4, 5, 6, 7]);
});

test("keeps both snapshots when no history overlap can be found", () => {
  const merged = mergeHistoryEntries(entries("old-a", "old-b"), entries("live-a", "live-b"));
  assert.deepEqual(merged.map((entry) => entry.line), ["old-a", "old-b", "live-a", "live-b"]);
});

test("caps merged history at the configured maximum", () => {
  const merged = mergeHistoryEntries(entries("one", "two", "three"), entries("three", "four", "five"), 4);
  assert.deepEqual(merged.map((entry) => entry.line), ["two", "three", "four", "five"]);
});
