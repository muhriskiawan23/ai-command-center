import { test, expect, loginAs, drawerMode } from "./fixtures.js";
import { makeForgeBridge } from "../../tools/forge/bridge.mjs";

const pilot = { id: "forge-pilot-fixture", email: "forge-pilot@example.com", name: "Forge pilot" };
const id = "11111111-1111-1111-1111-111111111111";
const hmac = "fixture-" + "x".repeat(56);

test("the signed-in pilot can open Forge from chat and explicitly approve the reviewed action", async ({ page, app, context }) => {
  let commits = 0;
  const run = { id, task: "Tambah sapaan Inggris", base: "a".repeat(40), diff: "+Hello", files: [{ path: "greet.mjs" }], tests: { passed: true, count: 5 } };
  const workspace = { show: () => run, receipt: (_, action) => {
    if (action === "commit" && commits) return { commit: "b".repeat(40) };
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  } };
  const handler = await makeForgeBridge({ secret: hmac, pilotUserId: pilot.id, workspace, prepare: async () => run,
    runners: { commit: { plan: () => ({ digest: "fixture", details: { base: run.base } }), execute: () => { commits++; } } } });
  Object.assign(app.env, { BOR_FORGE_PILOT_ENABLED: "true", BOR_FORGE_PILOT_USER_ID: pilot.id, BOR_FORGE_BRIDGE_SECRET: hmac,
    BOR_FORGE_RUNNER: { fetch: (url, init) => handler(new Request(url, init)) } });
  await loginAs(context, app, pilot);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  if (drawerMode(page)) await page.locator("#menuBtn").click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "BOR Forge", exact: true }).click();
  const forge = await popup;
  await forge.getByLabel("Perubahan yang kamu inginkan").fill(run.task);
  await forge.getByLabel("File yang boleh diubah").fill("greet.mjs");
  await forge.getByRole("button", { name: "Buat usulan kode" }).click();
  await expect(forge.getByText("5 tes lulus")).toBeVisible();
  await expect(forge.getByLabel("Diff kode")).toContainText("+Hello");
  const review = forge.getByRole("button", { name: "Tinjau Commit lokal" });
  await review.click();
  const dialog = forge.getByRole("dialog");
  await expect(dialog).toContainText(run.base);
  await dialog.getByRole("button", { name: "Batal" }).click();
  expect(commits).toBe(0);
  await review.click();
  await dialog.getByRole("button", { name: "Setujui dan jalankan" }).click();
  await expect(forge.getByRole("button", { name: "Selesai Commit lokal" })).toBeDisabled();
  expect(commits).toBe(1);
  await forge.reload();
  await expect(forge.getByText("5 tes lulus")).toBeVisible();
});
