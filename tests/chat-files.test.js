import test from "node:test";
import assert from "node:assert/strict";
import {buildChatFileContext, mergeChatFiles, loadChatFiles, saveChatFiles} from "../src/chat-files.js";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {readZip} from "../public/zip-reader.js";

test("small chat files are included whole", () => {
  const context = buildChatFileContext([{name: "a.js", content: "const a = 1;"}], "apa isinya?");
  assert.match(context, /const a = 1;/);
  assert.match(context, /All extracted text/);
});

test("large sets keep the named file and disclose the rest", () => {
  const zip = "Daftar isi ZIP (2 file):\n- big.txt\n- kalkulator.js\n\n=== FILE: big.txt ===\n" + "x".repeat(5000) +
    "\n\n=== FILE: kalkulator.js ===\nfunction tambah(){}";
  const context = buildChatFileContext([{name: "p.zip", content: zip}], "perbaiki kalkulator.js", 1000);
  assert.match(context, /function tambah/);
  assert.match(context, /NOT fully read.*big\.txt/);
});

test("duplicate names stay separate and new copies replace old ones", () => {
  const merged = mergeChatFiles([{name: "a", content: "old"}], [{name: "a", content: "1"}, {name: "a", content: "2"}]);
  assert.deepEqual(merged.map(file => [file.name, file.content]), [["a", "1"], ["2-a", "2"]]);
});

test("zip reader lists every file and never opens programs", async () => {
  const entry = (name, text) => ({name, dir: false, _data: {uncompressedSize: text.length}, async: async () => new TextEncoder().encode(text)});
  const jszip = {loadAsync: async () => ({files: {a: entry("src/app.js", "let ok = true;"), b: entry("setup.exe", "MZrahasia")}})};
  const result = await readZip(new Blob(["PK"]), {jszip});
  assert.match(result.content, /let ok = true;/);
  assert.match(result.content, /setup\.exe .*APK\/EXE/);
  assert.doesNotMatch(result.content, /rahasia/);
  assert.equal(result.unread, 1);
});

test("migration persists extracted chat files and enforces ownership and cascade deletion", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec("PRAGMA foreign_keys=ON");
    for (const file of ["0001_auth_and_chat.sql", "0043_chat_files.sql"]) {
      sqlite.exec(readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8"));
    }
    // The migration remains safe to reapply.
    sqlite.exec(readFileSync(new URL("../migrations/0043_chat_files.sql", import.meta.url), "utf8"));
    sqlite.exec("INSERT INTO users(id,email,created_at,updated_at) VALUES ('u1','u1@example.test',1,1),('u2','u2@example.test',1,1); INSERT INTO conversations(id,user_id,created_at,updated_at) VALUES ('c1','u1',1,1),('c2','u2',1,1)");
    const db = {
      prepare(sql) {
        return {bind(...params) {
          const statement=sqlite.prepare(sql);
          return {all:async()=>({results:statement.all(...params)}),run:()=>statement.run(...params)};
        }};
      },
      async batch(statements) {
        sqlite.exec("BEGIN");
        try { for (const stmt of statements) stmt.run(); sqlite.exec("COMMIT"); }
        catch(error) { sqlite.exec("ROLLBACK"); throw error; }
      }
    };
    const files=[{name:"tes-kecil.zip",content:"Daftar isi ZIP\n\n=== FILE: hitung.js ===\nfunction tambah(a,b){return a+b;}\n\n=== FILE: catatan.txt ===\nCatatan Jumat."}];
    await saveChatFiles(db,"u1","c1",files);
    assert.deepEqual(await loadChatFiles(db,"u1","c1"),files);
    assert.deepEqual(await loadChatFiles(db,"u2","c1"),[]);
    assert.deepEqual(await loadChatFiles(db,"u1","c2"),[]);
    await assert.rejects(saveChatFiles(db,"u2","c1",files),/FOREIGN KEY/);
    sqlite.exec("DELETE FROM conversations WHERE id='c1'");
    assert.deepEqual(await loadChatFiles(db,"u1","c1"),[]);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM chat_files").get().n,0);
  } finally { sqlite.close(); }
});
