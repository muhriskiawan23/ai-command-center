import test from "node:test";
import assert from "node:assert/strict";
import { attachmentOnlyLanguage, requestLanguageHint, responseLanguageInstruction, userRequestText } from "../src/chat-language.js";

test("attachment-only language is based on the automatic request, not the ZIP name", () => {
  const message = "Please analyze all attached files.\n\n[BORAI_FILES:%5B%22kode-bahasa-indonesia.zip%22%5D]";
  assert.equal(userRequestText(message), "Please analyze all attached files.");
  assert.equal(attachmentOnlyLanguage(message, true), "en");
  assert.equal(attachmentOnlyLanguage(message, false), null);
  assert.match(responseLanguageInstruction("en", {attachmentOnly:"en",fileChat:true}), /entire user-facing answer in English/);
  assert.equal(attachmentOnlyLanguage("Tolong analisis seluruh file terlampir.", true), "id");
  assert.equal(attachmentOnlyLanguage("Analyse tous les fichiers joints.", true), "fr");
});

test("Indonesian follow-up hints are based on the user request only", () => {
  for (const message of ["Tambahkan komentar di baris pertama hitung.js", "Apa isi catatan.txt?"]) {
    assert.equal(requestLanguageHint(message), "id");
    const instruction = responseLanguageInstruction("en", {hint:requestLanguageHint(message),fileChat:true});
    assert.match(instruction, /latest request is written in Bahasa Indonesia/);
    assert.match(instruction, /unless the user explicitly requests otherwise/);
    assert.match(instruction, /not from filenames, ZIP manifests/);
    assert.match(instruction, /comments should describe what the code actually does/);
  }
  assert.equal(requestLanguageHint("What does catatan.txt say?"), null);
  assert.equal(requestLanguageHint("hitung.js"), null);
  assert.match(responseLanguageInstruction("en"), /explicitly requested language or translation target/);
});
