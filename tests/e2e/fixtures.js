import { test as base, expect } from "@playwright/test";
import { startHarness, seedSession, seedConversation } from "./harness.js";
export { expect, seedSession, seedConversation };

// Pengganti SDK Google (tidak ada akses jaringan ke Google di test). Hanya untuk UI; verifikasi token tetap dilakukan Worker asli.
const GSI_STUB = `
window.__gsiInits = 0;
window.google = { accounts: { id: {
  initialize(cfg) { window.__gsi = cfg; window.__gsiInits++; },
  renderButton(el) { el.innerHTML = '<button type="button" class="gsi-stub">Sign in with Google</button>'; el.firstChild.onclick = () => window.__gsi.callback({ credential: "bukan.token.valid" }); },
  disableAutoSelect() {}
} } };`;

// Merekam apakah UI chat / judul "Guest Mode" pernah terlihat (mendeteksi "auth flash").
const FLASH_RECORDER = `
window.__seen = { appVisible: false, authTitles: [] };
new MutationObserver(() => {
  const app = document.getElementById("app");
  if (app && !app.hidden) {
    window.__seen.appVisible = true;
    const t = document.getElementById("authTitle")?.textContent;
    if (t && !window.__seen.authTitles.includes(t)) window.__seen.authTitles.push(t);
  }
}).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });`;

export const test = base.extend({
  harnessOptions: [{}, { option: true }],
  // Legacy user-flow assertions are explicitly Indonesian; first-visit tests opt out.
  uiLanguage: ["id", { option: true }],
  app: async ({ harnessOptions }, use) => { const h = await startHarness(harnessOptions); await use(h); await h.close(); },
  page: async ({ page, uiLanguage }, use) => {
    if (uiLanguage) await page.addInitScript((language) => {
      try { if (!localStorage.getItem("borai-language-preference")) localStorage.setItem("borai-language-preference", language); } catch {}
    }, uiLanguage);
    await page.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: GSI_STUB }));
    page.on("pageerror", (error) => console.error("[E2E BROWSER PAGE ERROR]", error?.stack || error));
    page.on("console", (message) => { if (message.type() === "error") console.error("[E2E BROWSER CONSOLE]", message.text()); });
    page.on("requestfailed", (request) => console.error("[E2E BROWSER REQUEST FAILED]", request.method(), request.url(), request.failure()?.errorText || ""));
    await page.addInitScript(FLASH_RECORDER);
    await use(page);
  }
});

export async function loginAs(context, app, user) {
  const token = seedSession(app.db, user);
  const res = await context.request.get(`${app.url}/__test/login?token=${token}`);
  if (res.status() !== 204) throw new Error("gagal menanam cookie sesi uji");
  return token;
}
export const drawerMode = (page) => page.viewportSize().width <= 1024;

// Follow the single Settings entry and the responsive category navigation.
export async function settingsCategory(page, category) {
  const dialog=page.locator("#accountDialog");
  const target=dialog.locator('[data-settings-page="'+category+'"]');
  if(page.viewportSize().width<=760){
    for(let i=0;i<2&&!(await target.isVisible());i++){
      const before=await dialog.getAttribute("data-settings-screen");
      await dialog.locator("#accountBack").click();
      await expect(dialog).not.toHaveAttribute("data-settings-screen",before);
      if(await target.isVisible())break;
    }
    await expect(target).toBeVisible();
  }
  await target.click();
}
export async function openSettings(page,category="general") {
  if(!(await page.locator("#accountDialog").isVisible())){
    if(drawerMode(page)&&!(await page.locator("#sidebar").isVisible()))await page.locator("#menuBtn").click();
    const profile=page.locator("#userProfile");
    await (await profile.isVisible()?profile:page.locator("#openSettings")).click();
    await expect(page.locator("#accountDialog")).toBeVisible();
  }
  if(category)await settingsCategory(page,category);
}
export async function choosePreference(page,id,value){
  const row=page.locator(".qf-"+id);
  if(id==="languagePreference"&&!(await row.locator("details").evaluate(el=>el.open)))await row.locator("summary").click();
  await row.locator('.qf-choice[data-value="'+value+'"]').click();
}
export async function openHistoryOptions(page,title) {
  const row=page.locator(".history-row").filter({hasText:title}).first();
  const menu=row.locator(".history-menu");
  if(await menu.evaluate(el=>!el.open)) await menu.locator("summary").click();
}
