import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Chip, UserAvatar } from "./kit";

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

/**
 * 用户头像有两个分支：上传过头像就显示图片，没上传就回落到首字母。
 * 侧栏曾只认首字母，用户换完头像仍看到「SA」，这条用例盯的就是那个回归。
 */
describe("UserAvatar", () => {
  it("没有上传头像时回落到显示名首字母", () => {
    render(<UserAvatar user={{ full_name: "System Administrator", avatar_url: null }} />);

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("SA")).toBeInTheDocument();
  });

  it("上传过头像后渲染图片而不是首字母", () => {
    const { container } = render(
      <UserAvatar user={{ full_name: "System Administrator", avatar_url: "/api/v1/users/u1/avatar" }} />,
    );

    expect(screen.queryByText("SA")).toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/v1/users/u1/avatar");
  });

  it("原样使用后端给的带指纹地址，重传后各URL不同即可绕开缓存", () => {
    const { container } = render(
      <UserAvatar
        user={{ username: "admin", avatar_url: "/api/v1/users/u1/avatar?v=abc123abc123" }}
      />,
    );

    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/api/v1/users/u1/avatar?v=abc123abc123",
    );
  });
});
