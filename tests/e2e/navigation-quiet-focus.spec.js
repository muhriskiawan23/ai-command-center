import {test,expect} from "./fixtures.js";
async function guest(page,app){await page.goto(app.url);await page.locator("#continueGuest").click();await expect(page.locator("#app")).toBeVisible();}
test("desktop collapse keeps real navigation, restores search, and persists only the UI layout",async({page,app})=>{
 await page.setViewportSize({width:1440,height:900});
 await guest(page,app);
 const toggle=page.locator("#sidebarCollapse");
 await toggle.click();await expect(page.locator("#app")).toHaveAttribute("data-sidebar-collapsed","true");
 await expect(toggle).toHaveAttribute("aria-expanded","false");
 await expect(page.locator("#openSettings")).toBeVisible();await expect(page.locator("#newChat")).toBeVisible();
 const rail=await page.locator("#sidebar").boundingBox();expect(rail.width).toBeLessThan(80);
 await page.reload();await expect(page.locator("#app")).toHaveAttribute("data-sidebar-collapsed","true");
 await page.locator("#railSearch").click();await expect(page.locator("#historySearch")).toBeFocused();
 await page.locator("#historySearch").fill("integrations");
 await expect(page.locator("#navigationMatchList button")).toHaveText("Integrations");
 await page.locator("#navigationMatchList button").click();await expect(page.locator("#pluginsDialog")).toBeVisible();
});
test("mobile always uses the drawer and traps keyboard focus, even after desktop collapse",async({page,app})=>{
 await page.setViewportSize({width:1440,height:900});await guest(page,app);await page.locator("#sidebarCollapse").click();
 await page.setViewportSize({width:390,height:844});
 await expect(page.locator("#app")).toHaveAttribute("data-sidebar-collapsed","false");
 await expect(page.locator("#sidebar")).toBeHidden();
 await page.locator("#menuBtn").click();await expect(page.locator("#sidebar")).toHaveAttribute("aria-modal","true");
 await expect(page.locator("#sidebarCollapse")).toBeHidden();
 await page.keyboard.press("Shift+Tab");expect(await page.evaluate(()=>Boolean(document.activeElement.closest("#sidebar")))).toBe(true);
 await page.keyboard.press("Escape");await expect(page.locator("#sidebar")).toBeHidden();await expect(page.locator("#menuBtn")).toBeFocused();
 await page.setViewportSize({width:1440,height:900});await expect(page.locator("#app")).toHaveAttribute("data-sidebar-collapsed","true");
});
