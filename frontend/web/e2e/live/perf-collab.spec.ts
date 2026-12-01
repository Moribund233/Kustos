import { expect, test } from "@playwright/test";

import {
  closeSession,
  loadState,
  openFile,
  selectRepo,
  signInAs,
  startCollab,
} from "./session";

/**
 * 实时协作性能采样：远端可见延迟 + 并发插入后的收敛时间。
 * 输出 CSV 行到 stdout，供 docs/experiments/collab-latency 收集。
 */
const state = loadState();

test("协作传播延迟与收敛时间采样", async ({ browser }) => {
  const owner = await signInAs(browser, state.users.a);
  const guest = await signInAs(browser, state.users.b);
  try {
    for (const session of [owner, guest]) {
      await selectRepo(session.page, state.repoName);
      await openFile(session.page, state.seedPath);
      await startCollab(session.page, true);
    }
    await expect(guest.page.getByText("2 人在线")).toBeVisible();

    const samples: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const marker = `lat-${Date.now()}-${i}`;
      await owner.page.locator(".cm-content").first().click();
      await owner.page.keyboard.press("Control+End");
      const typingStart = performance.now();
      await owner.page.keyboard.type(`\n${marker}\n`);
      const typingDone = performance.now();
      await guest.page.waitForFunction(
        (text) => (document.querySelector(".cm-content")?.textContent ?? "").includes(text),
        marker,
        { timeout: 20_000 },
      );
      const arrived = performance.now();
      samples.push(
        `${marker},${(arrived - typingDone).toFixed(1)},${(typingDone - typingStart).toFixed(1)}`,
      );
    }

    const left = `left-${Date.now()}`;
    const right = `right-${Date.now()}`;
    const convergeStart = performance.now();
    await Promise.all([
      (async () => {
        await owner.page.locator(".cm-content").first().click();
        await owner.page.keyboard.press("Control+End");
        await owner.page.keyboard.type(`\n${left}\n`);
      })(),
      (async () => {
        await guest.page.locator(".cm-content").first().click();
        await guest.page.keyboard.press("Control+End");
        await guest.page.keyboard.type(`\n${right}\n`);
      })(),
    ]);

    const normalize = (text: string) =>
      text
        .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && line !== state.users.a.username && line !== state.users.b.username)
        .join("\n");

    await expect
      .poll(async () => {
        const a = normalize(await owner.page.locator(".cm-content").first().innerText());
        const b = normalize(await guest.page.locator(".cm-content").first().innerText());
        return a === b;
      }, { timeout: 20_000 })
      .toBe(true);
    const convergenceMs = performance.now() - convergeStart;

    console.log("CSV marker,remote_visible_ms,typing_ms");
    for (const line of samples) console.log(line);
    console.log(`CSV convergence_ms,${convergenceMs.toFixed(1)}`);
  } finally {
    await closeSession(owner);
    await closeSession(guest);
  }
});
