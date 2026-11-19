import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Chip } from "./kit";

/* 卸载由 src/test/setup.ts 的全局 afterEach 负责（vitest 没开 globals，
   RTL 的自动清理不生效，故在 setup 里统一注册），这里不再单独 cleanup。 */

/**
 * Chip 是一个开关式筛选胶囊，激活与否原先只体现在配色上。
 * `aria-pressed` 是它唯一的语义出口，删掉就等于把状态藏起来了。
 */
describe("Chip", () => {
  it("激活时向读屏播报已按下", () => {
    render(<Chip active>只看草稿</Chip>);

    expect(screen.getByRole("button", { name: "只看草稿" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("未激活时播报未按下", () => {
    render(<Chip>只看草稿</Chip>);

    expect(screen.getByRole("button", { name: "只看草稿" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});
