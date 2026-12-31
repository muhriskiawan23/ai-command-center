import { readFileSync } from "node:fs";
import { projectInstructionContext } from "../../src/core/project-instructions.js";
import { test, expect, loginAs, drawerMode } from "./fixtures.js";
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';

test.use({ harnessOptions: { extraEnv: { BOR_CORE_TASKS_READ_ENABLED: "true", BOR_CORE_JOURNAL_READ_ENABLED: "true" } } });

async function openProjects(page) {
  // Inside a project chat on a phone the menu button is Back: project page, then the list.
  if (drawerMode(page) && (await page.locator("#menuBtn").getAttribute("aria-label")) === "Kembali ke proyek") {
    await page.locator("#menuBtn").click();
    await page.locator("#projectsBack").click();
    await expect(page.locator("#workspaceModulesTitle")).toHaveText("Proyek");
    return;
  }
  if (drawerMode(page) && !(await page.locator("#sidebar").isVisible())) await page.locator("#menuBtn").click();
  await page.locator("#sidebarProjects").click();
}

test("one project holds several chats, each named after its first message", async ({ page, context, app }) => {
  await loginAs(context, app, { id: "123456789012", email: "a@example.com", name: "A" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  await page.goto(app.url);
  await openProjects(page);
  await page.locator("#projectTitle").fill("Skripsi");
  await page.locator("#projectCreate").click();
  const project = page.locator(".project-row").filter({ hasText: "Skripsi" });
  for (const message of ["Bab satu", "Bab dua"]) {
    if (!(await page.locator("#workspaceModulesDialog").isVisible())) await openProjects(page);
    await project.click();
    await page.locator("#projectMessage").fill(message);
    await page.locator("#projectSend").click();
    await expect(page.locator("#workspaceModulesDialog")).toBeHidden();
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  }
  await expect(page.locator(".history-row")).toHaveCount(0);
  await openProjects(page);
  await expect(project).toContainText("2 chat");
  await page.screenshot({ path: "/tmp/list-" + page.viewportSize().width + ".png" });
  await project.click();
  await page.screenshot({ path: "/tmp/page-" + page.viewportSize().width + ".png" });
  await page.locator(".project-row").filter({ hasText: "Bab satu" }).click();
  await expect(page.locator(".message.user")).toContainText("Bab satu");

  const act = async (title, label, accept) => {
    page.once("dialog", dialog => dialog.accept(accept));
    await page.getByLabel("Kelola " + title, { exact: true }).click();
    await page.locator(".project-menu[open]").getByRole("button", { name: label }).click();
  };
  await openProjects(page);
  await project.click();
  // Open the lower row first: an open menu covers the row underneath it.
  const menus = [page.getByLabel("Kelola Bab satu", { exact: true }), page.getByLabel("Kelola Bab dua", { exact: true })];
  await expect(menus[1]).toBeVisible();
  if ((await menus[0].boundingBox()).y < (await menus[1].boundingBox()).y) menus.reverse();
  await menus[0].click();
  await menus[1].click();
  await expect(page.locator(".project-menu[open]")).toHaveCount(1);
  await page.locator("#workspaceModulesTitle").click();
  await expect(page.locator(".project-menu[open]")).toHaveCount(0);
  await act("Bab dua", "Ganti nama", "Bab tiga");
  await expect(page.locator(".project-row").filter({ hasText: "Bab tiga" })).toBeVisible();
  await act("Bab tiga", "Hapus");
  await expect(page.locator(".project-row").filter({ hasText: "Bab tiga" })).toHaveCount(0);
  await page.locator("#projectsBack").click();
  await act("Skripsi", "Ganti nama", "Tesis");
  await expect(page.locator(".project-row").filter({ hasText: "Tesis" })).toBeVisible();
  await act("Tesis", "Hapus");
  await expect(page.locator(".project-row")).toHaveCount(0);
  expect(app.db.sqlite.prepare("SELECT count(*) AS n FROM conversations").get().n).toBe(0);
});

test("project instructions are saved and only apply to that project's chats", async ({ page, context, app }) => {
  await loginAs(context, app, { id: "123456789012", email: "a@example.com" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  app.db.sqlite.exec(readFileSync("staging/project-instructions.sql", "utf8"));
  await page.goto(app.url);
  await openProjects(page);
  await page.locator("#projectTitle").fill("Skripsi");
  await page.locator("#projectCreate").click();
  await page.locator(".project-row").filter({ hasText: "Skripsi" }).click();
  await page.getByText("Instruksi proyek", { exact: true }).click();
  await page.getByRole("textbox", { name: "Instruksi proyek" }).fill("Sitasi APA.");
  await page.getByRole("button", { name: "Simpan instruksi" }).click();
  await expect(page.locator(".project-instructions:not(.project-sources)")).toContainText("Tersimpan.");
  const row = app.db.sqlite.prepare("SELECT project_id, content FROM project_instruction").get();
  expect(row.content).toBe("Sitasi APA.");
  const chat = "pc-" + row.project_id.slice(8).replaceAll("-", "") + "-" + "a".repeat(32);
  expect(await projectInstructionContext(app.db, "123456789012", chat)).toContain("Sitasi APA.");
  expect(await projectInstructionContext(app.db, "999999999999", chat)).toBe("");
  expect(await projectInstructionContext(app.db, "123456789012", "chat-biasa-123")).toBe("");
});

test("a project keeps up to five source files that its chats can read", async ({ page, context, app }) => {
  await loginAs(context, app, { id: "123456789012", email: "a@example.com" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  app.db.sqlite.exec(readFileSync("staging/project-sources.sql", "utf8"));
  await page.route("**/api/account/library/files", route => route.fulfill({ status: 201, contentType: "application/json", body: "{}" }));
  await page.goto(app.url);
  await openProjects(page);
  await page.locator("#projectTitle").fill("Skripsi");
  await page.locator("#projectCreate").click();
  await page.locator(".project-row").filter({ hasText: "Skripsi" }).click();
  await page.getByText("Sumber (0/5)").click();
  await page.getByLabel("Tambah file sumber").setInputFiles({ name: "pedoman.txt", mimeType: "text/plain", buffer: Buffer.from("Margin kiri 4 cm.") });
  await expect(page.locator(".project-sources")).toContainText("Sumber (1/5)");
  const row = app.db.sqlite.prepare("SELECT project_id FROM project_source").get();
  const chat = "pc-" + row.project_id.slice(8).replaceAll("-", "") + "-" + "a".repeat(32);
  expect(await projectInstructionContext(app.db, "123456789012", chat)).toContain("Margin kiri 4 cm.");
  expect(await projectInstructionContext(app.db, "999999999999", chat)).toBe("");
  await page.getByLabel("Hapus sumber pedoman.txt").click();
  await expect(page.locator(".project-sources")).toContainText("Sumber (0/5)");
  expect(await projectInstructionContext(app.db, "123456789012", chat)).toBe("");
});

test("Back steps one screen at a time and PNG attachments are accepted", async ({ page, context, app }) => {
  await loginAs(context, app, { id: "123456789012", email: "a@example.com", name: "A" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  await page.route("**/api/account/library/files", route => route.fulfill({ status: 201, contentType: "application/json", body: "{}" }));
  await page.goto(app.url);
  const dialog = page.locator("#workspaceModulesDialog"), title = page.locator("#workspaceModulesTitle");
  await openProjects(page);
  await page.locator("#projectTitle").fill("Skripsi");
  await page.locator("#projectCreate").click();
  await page.locator(".project-row").filter({ hasText: "Skripsi" }).click();
  await expect(page.getByText("Obrolan utama")).toHaveCount(0);

  const png = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d"); g.fillStyle = "#369"; g.fillRect(8, 8, 40, 40); return c.toDataURL("image/png").split(",")[1]; });
  await page.locator("#projectFiles").setInputFiles({ name: "gambar.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await page.locator("#projectMessage").fill("Ini apa?");
  const sent = page.waitForResponse(r => r.url().endsWith("/api/chat"));
  await page.locator("#projectSend").click();
  const response = await sent;
  expect(response.request().postData()).toContain("gambar.jpg");
  expect(response.status()).not.toBe(400);
  await expect(dialog).toBeHidden();

  if (drawerMode(page)) {
    await expect(page.locator("#menuBtn")).toHaveAttribute("aria-label", "Kembali ke proyek");
    await page.locator("#menuBtn").click();
  } else await page.goBack();
  await expect(title).toHaveText("Skripsi");
  await page.goBack();
  await expect(title).toHaveText("Proyek");
  await page.goBack();
  await expect(dialog).toBeHidden();
  expect(page.url()).not.toContain("pc-");
  await expect(page.locator("#menuBtn")).toHaveAttribute("aria-label", "Buka menu");

  // ✕ leaves the panel in one tap, and Back does not bring it back.
  await openProjects(page);
  await page.locator(".project-row").filter({ hasText: "Skripsi" }).click();
  await page.locator("#workspaceModulesClose").click();
  await expect(dialog).toBeHidden();
});

test("Android's Back on a project page returns to the project list, not the chat", async ({ page, context, app }) => {
  await loginAs(context, app, { id: "123456789012", email: "a@example.com", name: "A" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  await page.goto(app.url);
  const dialog = page.locator("#workspaceModulesDialog"), title = page.locator("#workspaceModulesTitle");
  await openProjects(page);
  await page.locator("#projectTitle").fill("Skripsi");
  await page.locator("#projectCreate").click();
  const project = page.locator(".project-row").filter({ hasText: "Skripsi" });
  // closedby="none": Back is a plain history step. The other two are what
  // browsers without it send (a "cancel" event) and the desktop Escape key.
  const ways = [
    () => page.goBack(),
    () => dialog.evaluate(d => d.dispatchEvent(new Event("cancel", { cancelable: true }))),
    () => page.keyboard.press("Escape")
  ];
  await expect(dialog).toHaveAttribute("closedby", "none");
  for (const back of ways) {
    await project.click();
    await expect(title).toHaveText("Skripsi");
    await back();
    await expect(title).toHaveText("Proyek");
    await expect(project).toBeVisible();
  }
  await page.goBack();
  await expect(dialog).toBeHidden();
});

test("a chat cannot be added to another user's project", async ({ context, app }) => {
  app.db.sqlite.prepare("INSERT OR REPLACE INTO users (id,email,name,picture,created_at,updated_at) VALUES ('999999999999','b@example.com','B','',1,1)").run();
  const projectId = "project-11111111-1111-1111-1111-111111111111";
  app.db.sqlite.prepare("INSERT INTO conversations (id,user_id,title,created_at,updated_at) VALUES (?,'999999999999','x',1,1)").run(projectId);
  await loginAs(context, app, { id: "123456789012", email: "a@example.com", name: "A" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  const response = await context.request.post(app.url + "/api/core/projects/chats", {
    headers: { Origin: app.url }, data: { projectId, requestId: "22222222-2222-2222-2222-222222222222" } });
  expect(response.status()).toBe(404);
});

test("projects expand inline, retain separate drafts, and collapse with Back", async ({ page, context, app }) => {
  await loginAs(context, app, { id: "123456789012", email: "a@example.com" });
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  await page.goto(app.url);
  await openProjects(page);
  await page.locator("#projectTitle").fill("Alpha");
  await page.locator("#projectCreate").click();
  const alpha=page.locator(".project-list-item > .project-row").filter({hasText:"Alpha"});
  await expect(alpha).toBeVisible();
  await page.locator("#projectsNew").click();
  await page.locator("#projectTitle").fill("Beta");
  await page.locator("#projectCreate").click();
  const beta=page.locator(".project-list-item > .project-row").filter({hasText:"Beta"});
  await expect(beta).toBeVisible();
  await alpha.click();
  await expect(alpha).toHaveAttribute("aria-expanded","true");
  await expect(beta).toBeVisible();
  await expect(page.locator("#workspaceModulesTitle")).toHaveText("Projects");
  await page.locator("#projectMessage").fill("Alpha draft");
  await beta.click();
  await expect(alpha).toHaveAttribute("aria-expanded","false");
  await expect(page.locator("#projectMessage")).toHaveValue("");
  await page.locator("#projectMessage").fill("Beta draft");
  await alpha.click();
  await expect(page.locator("#projectMessage")).toHaveValue("Alpha draft");
  await page.locator("#projectsBack").click();
  await expect(alpha).toHaveAttribute("aria-expanded","false");
  await expect(page.locator("#projectComposer")).toBeHidden();
  await beta.click();
  await expect(page.locator("#projectMessage")).toHaveValue("Beta draft");
  await page.locator("#projectSearch").fill("no matching title");
  await expect(page.locator("#projectSearchEmpty")).toBeVisible();
  await page.locator("#projectSearch").fill("");
  await expect(page.locator("#projectMessage")).toHaveValue("Beta draft");
});
