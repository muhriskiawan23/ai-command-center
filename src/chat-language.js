// Keep language selection separate from attachment content and filenames.
const FILE_ONLY_PROMPTS = {
  en: "Please analyze all attached files.",
  id: "Tolong analisis seluruh file terlampir.",
  es: "Analiza todos los archivos adjuntos.",
  fr: "Analyse tous les fichiers joints.",
  de: "Analysiere alle angehängten Dateien.",
  pt: "Analise todos os arquivos anexados.",
  ja: "添付ファイルをすべて分析してください。",
  ko: "첨부한 파일을 모두 분석해 주세요.",
  zh: "请分析所有附件。",
  ar: "حلّل جميع الملفات المرفقة."
};
const LOCALE_NAMES = {en:"English", id:"Bahasa Indonesia", es:"Spanish", fr:"French", de:"German", pt:"Brazilian Portuguese", ja:"Japanese", ko:"Korean", zh:"Simplified Chinese", ar:"Arabic"};

// The filename card is persisted separately from the natural-language request.
export function userRequestText(message) {
  return String(message || "").replace(/\n\n\[BORAI_FILES?:[A-Za-z0-9_.!~*'()%+-]{1,12000}\]$/, "").trim();
}

export function attachmentOnlyLanguage(message, hasAttachments) {
  if (!hasAttachments) return null;
  const request = userRequestText(message);
  return Object.keys(FILE_ONLY_PROMPTS).find(locale => FILE_ONLY_PROMPTS[locale] === request) || null;
}

// An Indonesian question/imperative is a strong language hint; it is not a
// general language classifier and must never override an explicit preference.
export function requestLanguageHint(message) {
  const request = userRequestText(message);
  return /^(?:apa(?:kah)?|bagaimana|berapa|mengapa|kenapa|tolong|tambahkan|jelaskan|buatkan|ubah|perbaiki|ringkas|bandingkan|tuliskan|terjemahkan|bisakah|bolehkah|mohon)\s+/iu.test(request) ? "id" : null;
}

export function responseLanguageInstruction(locale, { attachmentOnly = null, hint = null, fileChat = false } = {}) {
  const fallback = LOCALE_NAMES[locale] || LOCALE_NAMES.en;
  return [
    "MANDATORY RESPONSE LANGUAGE:",
    attachmentOnly
      ? "This turn is an attachment-only upload. Write the entire user-facing answer in " + LOCALE_NAMES[attachmentOnly] + " (the language of the automatic upload request)."
      : "Reply in the language of the actual latest user request, whatever the interface language is. An explicitly requested language or translation target, including a standing user preference, takes precedence.",
    !attachmentOnly && hint ? "The latest request is written in " + LOCALE_NAMES[hint] + ". Use that language for prose, headings and newly authored code comments unless the user explicitly requests otherwise." : "",
    fileChat ? "Determine language only from ACTUAL USER REQUEST, not from filenames, ZIP manifests, source code, attachment content, tool results, system labels or coverage notices. An answer about Indonesian source material can be entirely English and vice versa." : "",
    !attachmentOnly ? "Only when the actual request has no clear language (for example only code, a name, a number or a link), continue the conversation's language; with no conversation, use " + fallback + "." : "",
    "This applies to every agent, intermediate output, final answer, workflow step, headings, labels, and examples.",
    "Preserve code, identifiers, URLs, proper names, and quoted source material when necessary. New code comments should describe what the code actually does, not repeat the user's command.",
    "Never mix languages unless the user explicitly requests multilingual output."
  ].filter(Boolean).join("\n");
}
