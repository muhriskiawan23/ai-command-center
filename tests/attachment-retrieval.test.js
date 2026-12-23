import test from "node:test";
import assert from "node:assert/strict";
import { buildAttachmentRetrievalContext } from "../src/core/attachment-retrieval.js";

test("attachment retrieval includes every source and prioritizes query-relevant chunks", () => {
  const result = buildAttachmentRetrievalContext([
    { name: "alpha.pdf", content: "Opening material.\n" + "unrelated material ".repeat(220) + "\nThe unique catalyst finding is 42 percent." },
    { name: "beta.pdf", content: "Beta opening.\n" + "background ".repeat(220) + "\nThe catalyst finding is 57 percent." }
  ], "What is the catalyst finding?", { maxChars: 2400, chunkChars: 600 });
  assert.match(result, /ATTACHMENT SOURCE: alpha\.pdf/);
  assert.match(result, /ATTACHMENT SOURCE: beta\.pdf/);
  assert.match(result, /57 percent/);
  assert.match(result, /42 percent/);
  assert.match(result, /Coverage notice:/);
});

test("attachment retrieval is bounded and reports omitted chunks rather than implying full coverage", () => {
  const result = buildAttachmentRetrievalContext([
    { name: "large.docx", content: "start\n" + "long text ".repeat(1500) + "\nend" }
  ], "summarize the document", { maxChars: 1200, chunkChars: 400 });
  assert.ok(result.length < 2200);
  assert.match(result, /Coverage notice:/);
  assert.match(result, /do not claim complete review/i);
});

test("attachment retrieval safely ignores malformed sources and caps source count", () => {
  const sources = Array.from({ length: 22 }, (_, i) => ({ name: "file-" + i, content: "content " + i }));
  sources.push({ name: "bad", content: null });
  const result = buildAttachmentRetrievalContext(sources, "content", { maxChars: 1000, chunkChars: 300 });
  assert.match(result, /file-19/);
  assert.doesNotMatch(result, /file-20/);
  assert.doesNotMatch(result, /file-21/);
  assert.doesNotMatch(result, /SOURCE bad/);
});

test("attachment retrieval rejects unsafe context limits", () => {
  assert.throws(() => buildAttachmentRetrievalContext([], "", { maxChars: 100001 }), /invalid_attachment_retrieval_limits/);
});

test("partial final chunk reports incomplete coverage even without fully omitted chunks", () => {
  const result = buildAttachmentRetrievalContext([{ name: "single", content: "x".repeat(300) }], "", { maxChars: 100, chunkChars: 400 });
  assert.match(result, /Coverage notice: 200 extracted character\(s\)/);
});

test("tight context budgets distribute evidence across sources", () => {
  const result = buildAttachmentRetrievalContext([
    { name: "first", content: "A".repeat(400) },
    { name: "second", content: "B".repeat(400) }
  ], "", { maxChars: 100, chunkChars: 256 });
  assert.match(result, /A{50}/);
  assert.match(result, /B{50}/);
  assert.doesNotMatch(result, /A{51}|B{51}/);
  assert.equal((result.match(/Coverage notice:/g) || []).length, 2);
});

test("Unicode query terms prioritize relevant non-ASCII excerpts", () => {
  const result = buildAttachmentRetrievalContext([{
    name: "multi-language", content: "a".repeat(512) + "важный результат " + "b".repeat(300)
  }], "результат", { maxChars: 512, chunkChars: 256 });
  assert.match(result, /важный результат/);
  assert.doesNotMatch(result, /a{257}/);
});

test("retrieval reports valid sources excluded by the source cap", () => {
  const result = buildAttachmentRetrievalContext(Array.from({ length: 21 }, (_, i) => ({
    name: "file-" + i, content: "text"
  })), "");
  assert.match(result, /1 additional source file\(s\) excluded/);
});
