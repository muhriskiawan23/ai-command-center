import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const sandbox = {};
vm.runInNewContext(readFileSync(new URL("../public/markdown-renderer.js", import.meta.url), "utf8"), sandbox);
const render = sandbox.BORMarkdown.render;
test("escaped emphasis markers render literally without a stray backslash",()=>{
  assert.equal(render("\\*Catatan"), "<p>*Catatan</p>");
  assert.equal(render("\\*literal\\* dan **tebal**"), "<p>*literal* dan <strong>tebal</strong></p>");
});
test("math commands, code and HTML escaping remain intact",()=>{
  assert.equal(render("\\frac{a}{b}"), "<p>\\frac{a}{b}</p>");
  assert.equal(render("`\\*code`"), "<p><code>\\*code</code></p>");
  assert.equal(render("<script>"), "<p>&lt;script&gt;</p>");
});
