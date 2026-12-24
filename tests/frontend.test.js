import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const workerJs = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const workspaceCss = readFileSync(new URL("../public/workspace.css", import.meta.url), "utf8");
const html = page + "\n" + appJs + "\n" + appCss;

test("dashboard JavaScript parses without syntax errors", () => {
  assert.match(page, /<script src="\/app\.js"/);
  assert.doesNotThrow(() => new Function(appJs));
});

test("dashboard contains the controls used by its application script", () => {
  const requiredIds = [
    "sidebar", "newChat", "history", "clearHistory", "about",
    "menuBtn", "healthDot", "healthText", "conversation", "welcome",
    "messages", "workflow", "workflowItems", "chatForm", "prompt",
    "attachmentMenu", "createImage", "send", "toast"
  ];
  const ids = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  for (const id of requiredIds) assert.ok(ids.has(id), "missing required element #" + id);
});

test("dashboard escapes model output before applying Markdown formatting", () => {
  assert.match(appJs, /function escapeHTML\(s\)/);
  assert.match(appJs, /function markdown\(input\)/);
  assert.match(appJs, /escapeHTML\(/);
});

test("assistant message actions offer copy and downloadable text/Markdown", () => {
  assert.match(appJs, /function copyText\(value\)/);
  assert.match(appJs, /function downloadText\(value, role/);
  assert.match(appJs, /function downloadMarkdown\(value, role/);
  assert.match(appJs, /text\/plain;charset=utf-8/);
  assert.match(appJs, /text\/markdown;charset=utf-8/);
  assert.match(appJs, /Salin/);
  assert.match(appJs, /Markdown/);
  assert.match(appJs, /Teks/);
  assert.match(appJs, /URL\.createObjectURL\(blob\)/);
});

test("dashboard has a mobile layout and reduced-motion support", () => {
  assert.match(html, /@media\(max-width:760px\)/);
  assert.match(html, /prefers-reduced-motion:reduce/);
});

test("link-reading answers show numbered citations mapped to safe clickable source links", () => {
  assert.ok(appJs.includes("function appendSources(links)"));
  assert.ok(appJs.includes("l.sourceId"));
  assert.ok(appJs.includes("l.url"));
  assert.ok(appJs.includes('link.rel="noopener noreferrer"'));
});

test("guest mode never persists browser chat history and account history is server-backed", () => {
  // Per-device theme and account preferences may use localStorage; guest chat transcripts must not.
  assert.doesNotMatch(appJs, /localStorage\.(?:getItem|setItem)\([^)]*(?:conversations|messages|chatHistory)/i);
  assert.match(html, /Guest Mode/);
  assert.match(html, /api\/conversations/);
  assert.match(html, /api\/auth\/google/);
  assert.match(html, /function deleteChat/);
  assert.match(html, /google\.accounts\.id\.initialize/);
});


test("About BOR AI opens an accessible, user-invoked dialog with a close control", () => {
  assert.match(page, /<dialog[^>]+id="aboutDialog"/);
  assert.match(page, /aria-labelledby="aboutTitle"/);
  assert.match(page, /id="aboutClose"/);
  assert.match(appJs, /aboutDialog\.showModal\(\)/);
  assert.match(appJs, /aboutDialog\.close\(\)/);
  assert.match(appJs, /event\.clientX<rect\.left/);
  assert.match(appCss, /\.about-dialog::backdrop/);
  assert.match(appCss, /@media\(max-width:560px\)/);
});

test("unified welcome offers four chat starters and no redundant template entry", () => {
  assert.match(page, /data-prompt="Bantu saya melakukan riset/);
  assert.match(page, /data-prompt="Bantu saya membuat konsep dan konten kreatif/);
  assert.match(page, /data-prompt="Bantu saya merancang atau menulis kode/);
  assert.match(page, /data-prompt="Bantu saya merencanakan alur otomasi/);
  assert.equal([...page.matchAll(/class="suggestion" type="button" data-prompt=/g)].length,4);
  assert.match(appJs, /querySelectorAll\("\[data-prompt\]"\)/);
  assert.match(workspaceCss, /\.workspace:has\(#welcome:not\(\[hidden\]\)\) \.unified-starters/);
  assert.doesNotMatch(page, /id="openTemplates"|id="templatesDialog"|Prompt templates/);
  assert.doesNotMatch(appJs, /PROMPT_TEMPLATES|renderPromptTemplates|openPromptTemplates/);
  assert.doesNotMatch(appCss, /templates-dialog|template-card/);
});


test("GitHub plugin controls are present and wired to authenticated endpoints", () => {
  assert.match(page, /id="githubConnect"/);
  assert.match(page, /id="githubDisconnect"/);
  assert.match(page, /id="githubConnectionStatus"/);
  assert.match(appJs, /api\("\/api\/github\/connection"\)/);
  assert.match(appJs, /window\.location\.assign\("\/api\/github\/connect"\)/);
  assert.match(appJs, /api\("\/api\/github\/disconnect"/);
});

test("Plugins hub replaces the standalone GitHub integrations screen", () => {
  assert.match(page, /id="openPlugins"/);
  assert.match(page, /id="pluginsDialog"/);
  assert.match(page, /id="pluginCatalog"/);
  assert.match(page, /data-plugin-card/);
  assert.match(page, /id="openGithubRepos"/);
  assert.doesNotMatch(page, /id="openIntegrations"|id="integrationsDialog"/);
  assert.doesNotMatch(appJs, /integrationsDialog|openIntegrations/);
  assert.match(appJs, /pluginsDialog\.showModal\(\)/);
  assert.match(workspaceCss, /\.plugin-card/);
  assert.match(workspaceCss, /\.plugins-nav/);
});

test("Plugins catalog describes current capabilities truthfully and reflects live availability", () => {
  assert.match(page, /id="builtInPluginsTitle">Built-in tools/);
  assert.match(page, /id="pluginSearchStatus"/);
  assert.match(page, /PDF · DOCX · XLSX · PPTX · CSV · JPG · PNG · WEBP/);
  assert.match(page, /Email draft builder/);
  assert.match(page, /does not connect to an email account or send messages/);
  assert.match(page, /GitHub actions in chat are not available yet/);
  assert.match(page, /id="githubConnectorReadiness"/);
  assert.match(appJs, /api\("\/api\/plugins\/capabilities"\)/);
  assert.match(appJs, /api\/core\/connectors/);
  assert.match(appJs, /function parseConnectorReadiness\(data\)/);
  assert.match(appJs, /imageButton\.disabled=!imagesAvailable/);
  assert.match(appJs, /BORLocale\?\.translate/);
  assert.match(page, /i18n-plugins\.js/);
  const pluginStrings = readFileSync(new URL("../public/i18n-plugins.js", import.meta.url), "utf8");
  const mockWindow = { BORUI_EXTRA: [] };
  new Function("window", pluginStrings)(mockWindow);
  assert.ok(mockWindow.BORUI_EXTRA.length > 0);
  for (const row of mockWindow.BORUI_EXTRA) {
    assert.ok(Array.isArray(row) && row.length === 10 && row.every((cell) => typeof cell === "string" && cell.length > 0));
  }
  assert.ok(mockWindow.BORUI_EXTRA.some((row) => row[0] === "Kesiapan konektor (hanya baca)" && row[1] === "Connector readiness (read-only)"));
  assert.ok(mockWindow.BORUI_EXTRA.some((row) => row[0].startsWith("GitHub terhubung.") && row[1].startsWith("GitHub is connected.")));
});

test("optional email draft controls do not break the workspace when unavailable", () => {
  assert.match(appJs, /\$\("openEmailDraft"\)\?\.addEventListener/);
  assert.match(appJs, /\$\("closeEmailDraft"\)\?\.addEventListener/);
  assert.match(appJs, /\$\("prepareEmailDraft"\)\?\.addEventListener/);
  assert.match(appJs, /\$\('openImageGallery'\)\?\.addEventListener/);
});

test("GitHub repository browser stays available inside its plugin after account authorization", () => {
  assert.match(page, /id="githubReposDialog"/);
  assert.match(page, /id="githubRepoSearch"/);
  assert.match(page, /id="githubRepoVisibility"/);
  assert.match(appJs, /api\("\/api\/github\/installations"\)/);
  assert.match(appJs, /api\("\/api\/github\/repositories\?installation_id=/);
  assert.match(appJs, /function renderGitHubRepositories\(\)/);
  assert.match(appJs, /function selectGitHubRepository\(repo\)/);
  assert.match(appJs, /openGithubRepos"\)\.disabled=!githubConnection/);
});

test("Word DOCX upload is locally extracted and sent as an untrusted word document context", () => {
  assert.match(page, /\.docx,application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/);
  assert.match(appJs, /parseDocxLocally/);
  assert.match(appJs, /file\.kind==="word-document"\?\{wordDocument:/);
  assert.match(appJs, /kind:"word-document"/);
  assert.match(page, /Word Reader/);
  assert.match(page, /gambar, header\/footer, komentar, dan objek tertanam tidak dibaca/);
  assert.match(appJs, /function appendWordDocumentSource/);
  assert.match(appJs, /wordDocument:selectedCsv\?\.kind==="word-document"/);
});

test("file card is moved from composer to the sent user message with no raw binary storage", () => {
  assert.match(page, /id="attachmentPreview"/);
  assert.match(page, /id="attachmentProgress"/);
  assert.match(page, /id="pdfFile"[^>]*multiple/);
  assert.match(appJs, /activeAttachments\.length\+selected\.length>20/);
  assert.match(appJs, /attachments:selectedAttachments\.map/);
  assert.match(appJs, /function packAttachmentMessage/);
  assert.match(appJs, /function unpackAttachmentMessage/);
  assert.match(appJs, /appendMessage\("user",savedText,true,\{previewUrls:sentPreviewUrls\}\)/);
  assert.match(appJs, /clearSelectedAttachment\(sentPreviewUrls\.filter\(Boolean\)\);showTyping\(\)/);
  assert.match(appJs, /const selectedAttachments=options\.attachmentData\?\.attachments\|\|activeAttachments/);
  assert.match(appJs, /if\(request!==attachmentSequence\)throw Error/);
  assert.match(appJs, /URL\.createObjectURL\(file\)/);
  assert.match(appJs, /function keepSentThumbnail/);
  assert.match(appJs, /fileMessage\.attachments\.forEach\(\(file,index\)=>body\.append\(buildSentFileCard\(file,controls\.previewUrls\?\.\[index\]\|\|controls\.previewUrl\)\)\)/);
});

test("appendWordDocumentSource does not shadow the browser document", () => {
  const match = appJs.match(/function appendWordDocumentSource\(([^)]*)\)/);
  assert.ok(match, "DOCX source rendering function exists");
  assert.notEqual(match[1].trim(), "document");
  assert.match(appJs, /function appendWordDocumentSource\(doc\)/);
  assert.match(appJs, /const box=document\.createElement\("div"\)/);
});


test("unified navigation exposes authenticated backend modules without false availability", () => {
  for(const [id,label,mode] of [["sidebarProjects","Projects","projects"],["sidebarWorkspace","Workspace","workspace"],["sidebarForge","BOR Forge","forge"]]){
    const button=page.match(new RegExp('<button[^>]*id="'+id+'"[^>]*>.*?</button>'))?.[0];
    assert.ok(button);assert.match(button,/disabled/);assert.ok(button.includes('<span>'+label+'</span>'));assert.doesNotMatch(button,/Coming soon/);
    assert.ok(appJs.includes('$("'+id+'").addEventListener("click",()=>openWorkspaceModules("'+mode+'"))'));
  }
  assert.match(appJs,/config\.coreWorkspaceModulesEnabled===true/);
  assert.match(appJs,/fetch\(API\+"\/api\/core\/workspaces"/);
  assert.match(appJs,/path="\/api\/core\/projects"/);
  assert.match(appJs,/path="\/api\/core\/forge\/review"/);
  assert.match(page,/id="workspaceModulesDialog"/);
  assert.match(page,/id="sidebarTasks" type="button" disabled/);
  assert.doesNotMatch(page.match(/<button[^>]*id="sidebarTasks"[^>]*>.*?<\/button>/)?.[0]||"",/Coming soon/);
  assert.match(page,/id="coreTasksDialog"/);
  assert.match(appJs,/\$\("sidebarTasks"\)\.addEventListener\("click",openCoreTasks\)/);
  assert.match(appJs,/config\.coreTasksReadEnabled===true/);
  assert.match(appJs,/\$\("topbarNewChat"\)\.addEventListener\("click",newChat\)/);
  assert.match(appJs,/\$\("sidebarMemory"\)\.addEventListener\("click"/);
  assert.match(appJs,/history\.replaceState\(\{borai:1,overlay:"memory",route:currentRoute\(\)\}/);
  assert.match(page,/id="openPlugins"/);
  assert.match(page,/id="modelPicker"/);
});


test("shared Tasks view accepts and labels saved Studio reports without treating them as image jobs", () => {
  assert.match(appJs,/const savedReport=task\?\.capability==="studio"&&task\.kind==="saved_report"&&task\.status==="succeeded"/);
  assert.match(appJs,/\(!image&&!research&&!savedReport&&!journal\)/);
  assert.match(appJs,/savedReport\?"Studio · Laporan tersimpan"/);
  assert.match(appJs,/\(research\|\|savedReport\)&&Object\.hasOwn\(task,"workspaceId"\)/);
});
test("image intents cannot silently consume a multi-attachment chat batch", () => {
  assert.match(appJs, /mode==="generate"&&selectedAttachments\.length>0/);
  assert.match(appJs, /mode==="edit"&&selectedAttachments\.length>0/);
  assert.match(appJs, /Edit hanya mendukung satu foto sumber/);
});

test("large attachment request admission checks session and rate limit before body read", () => {
  assert.ok(workerJs.indexOf("preflightUser = await getSession(request, env)") < workerJs.indexOf("readBodyWithinLimit(request, requestLimit)"));
  assert.ok(workerJs.indexOf("await env.CHAT_LIMITER.limit({ key: clientKey })") < workerJs.indexOf("readBodyWithinLimit(request, requestLimit)"));
  assert.match(workerJs, /if \(!env\.CHAT_LIMITER\?\.limit\) return json\(\{ error: "Pembatasan permintaan belum tersedia untuk unggahan besar\." \}, 503\)/);
});

test("spreadsheet batch metadata preserves the legacy single-source field", () => {
  assert.match(workerJs, /if \(allSpreadsheets\.length\)/);
  assert.match(workerJs, /result\.spreadsheet = spreadsheetMetadata\[0\]/);
  assert.match(workerJs, /result\.spreadsheets = spreadsheetMetadata/);
});


test("multi-attachment reader uses bounded concurrency and per-file progress", () => {
  assert.match(appJs, /Memproses file \"\+\(current\.index\+1\)\+\"\/\"\+prepared\.length/);
  assert.match(appJs, /Promise\.all\(\[processNext\(\),processNext\(\)\]\)/);
  assert.match(appJs, /staged\.some\(item=>!item\)/);
  assert.match(appJs, /if\(firstError\)throw firstError/);
});

test("scanned PDF OCR reuses one worker and serializes recognition", () => {
  const pdfOcr = readFileSync(new URL("../public/pdf-ocr.js", import.meta.url), "utf8");
  assert.match(pdfOcr, /sharedOcrWorkerPromise/);
  assert.match(pdfOcr, /ocrRecognitionQueue/);
  assert.match(pdfOcr, /async function recognizeWithSharedWorker\(canvas,createWorker,onProgress,signal\)/);
  assert.match(pdfOcr, /await previous;[\s\S]*return await worker\.recognize\(canvas\)/);
  assert.match(pdfOcr, /pagehide/);
});
