import { expect, test } from "@playwright/test";

import { gotoApp } from "./session";

test("对话框在视口里水平垂直居中", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page, "/code?path=README.md");

  await page.keyboard.press("Control+k");
  const palette = page.locator('[role="dialog"]').first();
  await expect(palette).toBeVisible();

  const viewport = page.viewportSize()!;
  const box = await palette.boundingBox();
  expect(box).not.toBeNull();
  const centerX = box!.x + box!.width / 2;
  const centerY = box!.y + box!.height / 2;
  expect(Math.abs(centerX - viewport.width / 2)).toBeLessThanOrEqual(2);
  expect(Math.abs(centerY - viewport.height / 2)).toBeLessThanOrEqual(2);

  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  await page.getByRole("button", { name: "在本仓库内搜索代码" }).click();
  const search = page.locator('[role="dialog"]').first();
  await expect(search).toBeVisible();
  const searchBox = await search.boundingBox();
  expect(searchBox).not.toBeNull();
  expect(Math.abs(searchBox!.x + searchBox!.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
  expect(Math.abs(searchBox!.y + searchBox!.height / 2 - viewport.height / 2)).toBeLessThanOrEqual(2);
});
