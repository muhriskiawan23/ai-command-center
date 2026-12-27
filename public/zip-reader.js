// Reads a ZIP on the device: every file is listed, text files are extracted.
import {blockedName, readPlainText, fileSizeLabel} from "./file-kinds.js";

export const ZIP_MAX_CHARS = 1_200_000;
export const ZIP_MAX_ENTRIES = 3000;
const ZIP_MAX_ENTRY_BYTES = 2_000_000;
const ZIP_MAX_EXPANDED_BYTES = 60_000_000;
// Generated or third-party folders are read last.
const LOW = /(^|\/)(node_modules|vendor|dist|build|\.git)\/|(\.min\.(js|css)|-lock\.json|\.map)$/i;

export async function readZip(file, {jszip} = {}) {
  if (!jszip?.loadAsync) throw Error("Pustaka ZIP belum siap.");
  const zip = await jszip.loadAsync(new Uint8Array(await file.arrayBuffer()), {checkCRC32: false, createFolders: false});
  const all = Object.values(zip.files).filter(entry => !entry.dir);
  if (!all.length || all.length > ZIP_MAX_ENTRIES) throw Error("Isi ZIP kosong atau terlalu banyak.");
  const entries = all.sort((a, b) => LOW.test(a.name) - LOW.test(b.name) || a.name.localeCompare(b.name));
  const list = [], parts = [];
  let chars = 0, expanded = 0, unread = 0;
  for (const entry of entries) {
    const path = entry.name.replace(/[\x00-\x1f\x7f]/g, "_").slice(0, 200);
    const size = entry._data?.uncompressedSize;
    let status = "", text = null;
    if (blockedName(path)) status = "tidak dibuka (APK/EXE)";
    else if (!Number.isSafeInteger(size) || size > ZIP_MAX_ENTRY_BYTES || expanded + size > ZIP_MAX_EXPANDED_BYTES) status = "tidak dibaca (terlalu besar)";
    else if (size) {
      expanded += size;
      const bytes = await entry.async("uint8array");
      text = await readPlainText(new Blob([bytes]), ZIP_MAX_CHARS);
      if (!text) status = "tidak dibaca (bukan teks)";
      else if (chars + text.content.length > ZIP_MAX_CHARS) { status = "tidak dibaca (batas total)"; text = null; }
    }
    if (text) { chars += text.content.length; parts.push("=== FILE: " + path + " ===\n" + text.content); }
    if (status) unread++;
    list.push("- " + path + " (" + fileSizeLabel(size || 0) + ")" + (status ? " " + status : ""));
  }
  const manifest = ("Daftar isi ZIP (" + all.length + " file):\n" + list.join("\n")).slice(0, 100_000);
  return {kind: "zip", size: file.size, content: [manifest, ...parts].join("\n\n").slice(0, ZIP_MAX_CHARS + 100_000),
    truncated: unread > 0, unread};
}
