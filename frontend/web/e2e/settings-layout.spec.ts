import { expect, test } from "@playwright/test";

import { gotoApp } from "./session";

/**
 * 仓库设置页版面回归。
 *
 * 设置页曾经把整页收进 max-w-[860px] 的居中列，切到这个 tab 时页头、tab 栏和
 * 所有卡片一起变窄，和代码 / 提交页的位置对不上。这里用两个 tab 的容器宽度
 * 与左边界做对齐断言：只改宽度断言不够，居中会同时挪走左边界。
 */

const WIDE = { width: 1440, height: 1000 };

test.use({ viewport: WIDE });

async function containerBox(page: import("@playwright/test").Page) {
  const main = page.locator("main").first();
  const box = await main.boundingBox();
  if (!box) throw new Error("main 未渲染");
  return box;
}

test("设置页与代码页同宽同起点", async ({ page }) => {
  await gotoApp(page, "/code");
  const codeMain = await containerBox(page);

  await page
    .getByRole("link", { name: /设置|Settings/ })
    .last()
    .click();
  await page.waitForURL(/\/settings$/);
  const heading = page.getByRole("heading", { level: 1, name: /仓库设置|Repository settings/ });
  await expect(heading).toBeVisible();
  const settingsMain = await containerBox(page);

  expect(Math.abs(settingsMain.width - codeMain.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(settingsMain.x - codeMain.x)).toBeLessThanOrEqual(1);
  expect(settingsMain.width).toBeGreaterThan(1100);
});

test("宽屏下设置卡片排成两列", async ({ page }) => {
  await gotoApp(page, "/settings");
  const heading = page.getByRole("heading", { level: 1, name: /仓库设置|Repository settings/ });
  await expect(heading).toBeVisible();

  // 两列靠左边界区分：卡片全在左列时会只有一个 x，排成两列才会出现第二个
  const sections = page.locator("main section");
  await expect(sections.first()).toBeVisible();
  const count = await sections.count();
  const xs = new Set<number>();
  for (let i = 0; i < count; i += 1) {
    const box = await sections.nth(i).boundingBox();
    if (box) xs.add(Math.round(box.x));
  }
  expect(count).toBeGreaterThan(2);
  expect(xs.size).toBe(2);

  // 常规卡片应各自接近容器一半；危险操作区独占整行是刻意的，排除它
  const main = await containerBox(page);
  const boxes = await Promise.all(
    Array.from({ length: count }, (_, i) => sections.nth(i).boundingBox()),
  );
  const columnWidths = boxes
    .filter((box) => box !== null)
    .map((box) => (box as { width: number }).width)
    .filter((width) => width < main.width * 0.9);
  expect(columnWidths.length).toBeGreaterThan(2);
  expect(Math.max(...columnWidths)).toBeLessThan(main.width * 0.62);

  await page.screenshot({ path: "e2e/artifacts/settings-wide.png", fullPage: true });
});
