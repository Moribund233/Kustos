import { expect, test } from "@playwright/test";

import { gotoApp } from "./session";

test("文件树过滤匹配深层路径而不是当前层", async ({ page }) => {
  await gotoApp(page, "/code?path=README.md");

  const filter = page.getByPlaceholder("过滤文件…");
  await filter.fill("search");

  // 旧实现只过滤已加载的这一层，根层没有名字含 search 的条目 → 列表全空
  await expect(page.getByText("backend/app/services/search/dto.py")).toBeVisible();
  await expect(page.getByText("backend/app/main.py")).toHaveCount(0);

  await filter.fill("app");
  await expect(page.getByText("backend/app/main.py")).toBeVisible();
  await expect(page.getByText("backend/app/services/search/dto.py")).toBeVisible();
  await expect(page.getByText("frontend/web/src/app.tsx")).toBeVisible();

  await filter.fill("zzz");
  await expect(page.getByText("没有匹配的文件。")).toBeVisible();

  // 清空后回到常规逐层文件树
  await filter.fill("");
  await expect(page.getByText("backend", { exact: true })).toBeVisible();
});

test("工具条不再有第二个过滤文件入口", async ({ page }) => {
  await gotoApp(page, "/code?path=README.md");

  await expect(page.getByRole("button", { name: /过滤文件/ })).toHaveCount(0);
  // 文件树顶部输入框仍在
  await expect(page.getByPlaceholder("过滤文件…")).toBeVisible();
});
