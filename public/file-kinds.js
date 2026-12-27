// Shared by the browser and the Worker: blocked programs and plain-text reading.
export const ANY_FILE_MAX_BYTES = 20_000_000;
export const TEXT_FILE_MAX_CHARS = 400_000;
export const BLOCKED_MESSAGE = "File APK dan EXE tidak bisa diunggah";

export const blockedName = name => /\.(?:apk|apks|xapk|exe)[\s.]*$/i.test(String(name || ""));

// Catches renamed programs: Windows (MZ header) and Android packages (ZIP entries).
export function blockedBytes(head, tail = head) {
  if (head[0] === 0x4d && head[1] === 0x5a && head.subarray(2, 64).includes(0)) return true;
  if (head[0] !== 0x50 || head[1] !== 0x4b) return false;
  const names = new TextDecoder("latin1").decode(tail);
  return names.includes("AndroidManifest.xml") && (names.includes("classes.dex") || names.includes("resources.arsc"));
}

export async function blockedFile(file) {
  if (blockedName(file.name)) return true;
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const zip = head[0] === 0x50 && head[1] === 0x4b;
  return blockedBytes(head, zip ? new Uint8Array(await file.slice(-1_000_000).arrayBuffer()) : head);
}

// Returns null for binary files, so callers keep only the name and size.
export async function readPlainText(file, maxChars = TEXT_FILE_MAX_CHARS) {
  const bytes = new Uint8Array(await file.slice(0, maxChars * 4).arrayBuffer());
  const partial = file.size > bytes.length;
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  let text;
  if (utf16) text = new TextDecoder(utf16).decode(bytes);
  else {
    let control = 0;
    for (const byte of bytes) {
      if (byte === 0) return null;
      if (byte < 32 && ![9, 10, 12, 13, 27].includes(byte)) control++;
    }
    if (control > bytes.length / 100) return null;
    try { text = new TextDecoder("utf-8", {fatal: true}).decode(bytes, {stream: partial}); }
    catch { text = new TextDecoder("windows-1252").decode(bytes); }
  }
  if (!text.trim()) return null;
  return {content: text.slice(0, maxChars), truncated: partial || text.length > maxChars};
}

export function fileSizeLabel(size) {
  return size < 1e6 ? Math.max(1, Math.round(size / 1e3)) + " KB" : (size / 1e6).toFixed(1) + " MB";
}
