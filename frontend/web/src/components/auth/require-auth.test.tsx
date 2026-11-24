import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RequireAuth } from "./require-auth";

/**
 * 首次引导跳转的核心回归：
 *
 * 之前浮层挂在 AppShell 上，匿名首访不弹、登录后反而弹——时序倒错。
 * 修复后引导前移进 RequireAuth：匿名且没看过引导就送 /preview（4 步预览
 * 末尾的「去登录」正是引导入口），看过才回 /login；登录后绝不弹引导。
 */
const mocks = vi.hoisted(() => ({
  status: "anon" as "boot" | "anon" | "authed",
  seen: false,
}));

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: (selector: (s: { status: string; restore: () => void }) => unknown) =>
    selector({ status: mocks.status, restore: vi.fn() }),
}));

vi.mock("@/stores/repo-store", () => ({
  useRepoStore: (selector: (s: { load: () => void }) => unknown) =>
    selector({ load: vi.fn() }),
}));

vi.mock("@/features/preview/lib/preview-storage", () => ({
  hasSeenPreview: () => mocks.seen,
}));

function renderGuard() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <Routes>
        <Route
          path="/dashboard"
          element={
            <RequireAuth>
              <div>PROTECTED</div>
            </RequireAuth>
          }
        />
        <Route path="/login" element={<div>LOGIN PAGE</div>} />
        <Route path="/preview" element={<div>PREVIEW PAGE</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("RequireAuth 首次引导跳转", () => {
  beforeEach(() => {
    mocks.status = "anon";
    mocks.seen = false;
  });

  it("匿名且没看过引导时跳预览页而不是登录页", () => {
    renderGuard();
    expect(screen.getByText("PREVIEW PAGE")).toBeTruthy();
    expect(screen.queryByText("LOGIN PAGE")).toBeNull();
    expect(screen.queryByText("PROTECTED")).toBeNull();
  });

  it("匿名但看过引导时直接跳登录页", () => {
    mocks.seen = true;
    renderGuard();
    expect(screen.getByText("LOGIN PAGE")).toBeTruthy();
    expect(screen.queryByText("PREVIEW PAGE")).toBeNull();
  });

  it("已登录时正常放行，不再经过引导", () => {
    mocks.status = "authed";
    mocks.seen = false;
    renderGuard();
    expect(screen.getByText("PROTECTED")).toBeTruthy();
    expect(screen.queryByText("PREVIEW PAGE")).toBeNull();
  });
});
