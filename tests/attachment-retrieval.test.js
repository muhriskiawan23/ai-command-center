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
