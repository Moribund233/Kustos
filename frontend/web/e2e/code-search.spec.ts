import { expect, test } from "@playwright/test";

import { gotoApp } from "./session";

/**
 * 代码搜索的两个入口。
 *
 * 桩数据在 `e2e/session.ts`：跨仓 `/api/v1/search/code` 回一条命中，
 * 单仓 `/{repo_id}/search` 回三条（两个文件）。断言只看「结果出现了、
 * 能跳转」，不校验后端检索质量。
 */
test.describe("代码搜索", () => {
  test("命令面板搜到代码并能跳到对应行", async ({ page }) => {
    await gotoApp(page, "/code?path=README.md");

    await page.keyboard.press("Control+k");
    const input = page.getByPlaceholder(/搜索页面|Search pages/);
    await expect(input).toBeVisible();
    await input.fill("kustos");

    // 「代码」分组出现，条目带 file:line
    await expect(page.getByRole("option", { name: /KUSTOS self-hosted/ })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("README.md:1")).toBeVisible();

    await page.getByRole("option", { name: /KUSTOS self-hosted/ }).click();
    await expect(page).toHaveURL(/path=README\.md.*line=1|line=1.*path=README\.md/);
  });

  test("仓库内搜索按文件分组，点击跳到该行", async ({ page }) => {
    await gotoApp(page, "/code?path=README.md");

    await page.getByRole("button", { name: "在本仓库内搜索代码" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // 少于两个字符时不发请求，只提示
    await expect(dialog.getByText("至少输入 2 个字符。")).toBeVisible();

    await dialog.getByLabel("搜索代码").fill("kustos");
    await expect(dialog.getByText("README.md", { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText("backend/app/main.py")).toBeVisible();
    await expect(dialog.getByText("3 条命中")).toBeVisible();

    await dialog.getByRole("button", { name: /from app import kustos/ }).click();
    await expect(page).toHaveURL(/path=backend%2Fapp%2Fmain\.py.*line=3|line=3.*path=backend%2Fapp%2Fmain\.py/);
  });
});
