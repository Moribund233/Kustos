import { expect, test, type APIRequestContext } from "@playwright/test";

import { closeSession, loadState, signInAs } from "./session";

/**
 * 后端能力接线验证：这些流程只有真实实例才能测，桩后端覆盖不到。
 * 夹具账号/仓库来自 bootstrap.py，临时资源用 uniquely 命名并在结束后清理。
 */
const state = loadState();
const repoBase = `/${state.repoPath}`;
const suffix = Date.now().toString(36);

/** 用独立登录会话拿令牌，避免碰页面会话的 refresh 家族。 */
async function authHeaders(request: APIRequestContext): Promise<Record<string, string>> {
  const res = await request.post("/api/v1/auth/login", {
    data: { username: state.users.a.username, password: state.users.a.password },
  });
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { token: string };
  return { Authorization: `Bearer ${body.token}` };
}

test("账号页列出登录设备", async ({ browser }) => {
  const session = await signInAs(browser, state.users.a);
  try {
    await session.page.goto("/account");
    await expect(session.page.getByRole("heading", { name: "登录设备" })).toBeVisible();
    await expect(session.page.getByRole("button", { name: "吊销" }).first()).toBeVisible();
  } finally {
    await closeSession(session);
  }
});

test("OAuth 按钮打到真实授权入口而非仅弹提示", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto("/login");
    const started = page.waitForRequest((request) =>
      request.url().includes("/api/v1/auth/github/login"),
    );
    await page.getByRole("button", { name: "GitHub" }).click();
    const request = await started;
    expect(request.method()).toBe("GET");
  } finally {
    await context.close();
  }
});

test("Release 详情可进入、编辑并删除", async ({ browser, request }) => {
  const headers = await authHeaders(request);
  const tag = `e2e-wiring-${suffix}`;
  const created = await request.post(
    `/api/v1/repositories/${state.repoId}/releases`,
    {
      headers,
      data: {
        tag_name: tag,
        name: `E2E ${suffix}`,
        description: "接线验证",
        is_draft: false,
        is_prerelease: false,
        create_git_tag: false,
      },
    },
  );
  expect(created.ok()).toBeTruthy();
  const release = (await created.json()) as { release_number: number };

  const session = await signInAs(browser, state.users.a);
  try {
    const page = session.page;
    await page.goto(`${repoBase}/releases`);
    await page.getByRole("link", { name: new RegExp(tag) }).click();
    await expect(page.getByText(`E2E ${suffix}`)).toBeVisible();

    await page.getByRole("button", { name: "编辑发布" }).click();
    await page.getByRole("textbox", { name: "标题" }).fill(`E2E ${suffix} updated`);
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.getByText(`E2E ${suffix} updated`)).toBeVisible();

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "删除", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${repoBase}/releases$`));
  } finally {
    await closeSession(session);
    await request.delete(
      `/api/v1/repositories/${state.repoId}/releases/${release.release_number}`,
      { headers },
    );
  }
});

test("Issue 批量模式可关闭选中项", async ({ browser, request }) => {
  const headers = await authHeaders(request);
  const numbers: string[] = [];
  for (const n of [1, 2]) {
    const res = await request.post(`/api/v1/repositories/${state.repoId}/issues`, {
      headers,
      data: { title: `E2E batch ${suffix}-${n}`, priority: "medium" },
    });
    expect(res.ok()).toBeTruthy();
    numbers.push(((await res.json()) as { issue_number: string }).issue_number);
  }

  const session = await signInAs(browser, state.users.a);
  try {
    const page = session.page;
    await page.goto(`${repoBase}/issues`);
    await page.getByRole("button", { name: "显示 / 隐藏 Issue 列表" }).click();
    await page.getByRole("button", { name: "批量操作" }).click();
    for (const n of [1, 2]) {
      await page.getByRole("button", { name: new RegExp(`E2E batch ${suffix}-${n}`) }).click();
    }
    await page.getByRole("button", { name: "批量关闭" }).click();
    await expect(page.getByText("批量操作完成。")).toBeVisible();
  } finally {
    await closeSession(session);
    await request.post(`/api/v1/repositories/${state.repoId}/issues/batch/reopen`, {
      headers,
      data: { issue_numbers: numbers },
    });
  }
});

test("代码页可移动并删除文件", async ({ browser, request }) => {
  const headers = await authHeaders(request);
  const from = `docs/e2e-wiring-${suffix}.md`;
  const to = `docs/e2e-wiring-${suffix}-moved.md`;
  const put = await request.put(
    `/api/v1/repositories/${state.repoId}/contents/${from}`,
    { headers, data: { content: "# e2e wiring\n", message: `create ${from}`, branch: state.defaultBranch } },
  );
  expect(put.ok()).toBeTruthy();

  const session = await signInAs(browser, state.users.a);
  try {
    const page = session.page;
    await page.goto(`${repoBase}/code?path=${encodeURIComponent(from)}`);
    await expect(page.locator(".cm-content").first()).toBeVisible();

    await page.getByRole("button", { name: "移动" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "目标路径" }).fill(to);
    await dialog.getByRole("button", { name: "移动" }).click();
    await expect(page).toHaveURL(new RegExp(`path=${encodeURIComponent(to)}`));
    await expect(page.locator(".cm-content").first()).toBeVisible();

    page.once("dialog", (dialogConfirm) => void dialogConfirm.accept());
    await page.getByRole("button", { name: "删除文件" }).click();
    await expect(page.getByRole("button", { name: "删除文件" })).toBeDisabled();
  } finally {
    await closeSession(session);
    await request.delete(
      `/api/v1/repositories/${state.repoId}/contents/${to}`,
      { headers, data: { branch: state.defaultBranch } },
    );
    await request.delete(
      `/api/v1/repositories/${state.repoId}/contents/${from}`,
      { headers, data: { branch: state.defaultBranch } },
    );
  }
});
