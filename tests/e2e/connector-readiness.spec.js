import { test, expect, loginAs, drawerMode } from "./fixtures.js";

const USER = { id: "connector-readiness-owner", email: "connector-readiness@example.invalid", name: "Connector Tester" };

async function openPlugins(page) {
  if (drawerMode(page)) {
    const menu = page.locator("#menuBtn");
    if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
  }
  await page.locator("#openPlugins").click();
  await expect(page.locator("#pluginsDialog")).toBeVisible();
}

test.describe("connector readiness default off", () => {
  test("authenticated plugins dialog makes no connector readiness request", async ({ page, app, context }) => {
    await loginAs(context, app, USER);
    let connectorRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/core/connectors") connectorRequests++;
    });
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    await openPlugins(page);
    await expect(page.locator("#githubConnectorReadiness")).toBeHidden();
    expect(connectorRequests).toBe(0);
    expect(app.aiCalls).toHaveLength(0);
  });
});

test.describe("connector readiness enabled", () => {
  test.use({ harnessOptions: { extraEnv: { BOR_CORE_CONNECTORS_READ_ENABLED: "true" } } });

  test("shows owner-scoped read-only readiness without identity or write access", async ({ page, app, context }) => {
    await loginAs(context, app, USER);
    const now = Math.floor(Date.now() / 1000);
    app.db.sqlite.prepare(
      "INSERT INTO github_connections(user_id,github_user_id,github_login,encrypted_access_token,access_token_expires_at,connected_at,updated_at) VALUES(?,?,?,?,?,?,?)"
    ).run(USER.id, 4242, "private-fixture-login", "private-fixture-token", now + 3600, now - 200, now - 100);
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    await openPlugins(page);
    const readiness = page.locator("#githubConnectorReadiness");
    await expect(readiness).toBeVisible();
    await expect(readiness).toContainText("Connector readiness (read-only)");
    await expect(readiness).toContainText("Server configuration incomplete");
    await expect(readiness).toContainText("Connection recorded");
    await expect(readiness).toContainText("Chat read access disabled");
    await expect(readiness).toContainText("Live access not verified");
    await expect(readiness).toContainText("Write and scheduled actions disabled");
    await expect(page.locator("#pluginsDialog")).not.toContainText("private-fixture-login");
    await expect(page.locator("#pluginsDialog")).not.toContainText("private-fixture-token");
    expect(app.aiCalls).toHaveLength(0);
  });

  test("fails closed when connector readiness is unavailable or malformed", async ({ page, app, context }) => {
    await loginAs(context, app, USER);
    await page.route("**/api/core/connectors", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ version: 1, connectors: [{ id: "github", configured: "yes", connection: "recorded" }] })
    }));
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    await openPlugins(page);
    const readiness = page.locator("#githubConnectorReadiness");
    await expect(readiness).toBeVisible();
    await expect(readiness).toHaveText("Connector readiness unavailable.");
    await expect(readiness).not.toContainText("Connection recorded");
    expect(app.aiCalls).toHaveLength(0);
  });
});
