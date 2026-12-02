import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RepoRedirect } from "./repo-layout";

/**
 * 旧扁平地址（/code、/issues…）的落点回归：
 *
 * 曾有仓库列表中一个都没有时，点侧栏 Repository 分类入口被重定向到概览，
 * 且没有任何提示，显得很突兀。修复后无仓库时应原地渲染目标页空态，
 * 有仓库时才按当前仓库补全 /:owner/:repo 前缀跳转。
 */
const mocks = vi.hoisted(() => ({
  loaded: true,
  current: null as { path: string } | null,
}));

vi.mock("@/stores/repo-store", () => ({
  useRepoStore: (selector: (s: { loaded: boolean; current: { path: string } | null }) => unknown) =>
    selector({ loaded: mocks.loaded, current: mocks.current }),
}));

/** 暴露当前地址，便于断言是否正确跳转到带仓库前缀的路径。 */
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderRedirect(search = "") {
  return render(
    <MemoryRouter initialEntries={[`/code${search}`]}>
      <LocationProbe />
      <Routes>
        <Route
          path="/code"
          element={
            <RepoRedirect segment="code" fallback={<div>EMPTY STATE</div>} />
          }
        />
        <Route path="/" element={<div>OVERVIEW PAGE</div>} />
        <Route path="/:owner/:repo/code" element={<div>REPO CODE PAGE</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("RepoRedirect 无仓库落点", () => {
  beforeEach(() => {
    mocks.loaded = true;
    mocks.current = null;
  });

  it("仓库列表未加载完成时显示骨架，不做跳转", () => {
    mocks.loaded = false;
    renderRedirect();
    expect(screen.queryByText("EMPTY STATE")).toBeNull();
    expect(screen.queryByText("REPO CODE PAGE")).toBeNull();
  });

  it("已加载但无仓库时渲染目标页空态，不重定向到概览", () => {
    renderRedirect();
    expect(screen.getByText("EMPTY STATE")).toBeTruthy();
    expect(screen.queryByText("OVERVIEW PAGE")).toBeNull();
  });

  it("有当前仓库时按仓库前缀跳转到同名子页并保留查询串", () => {
    mocks.current = { path: "alice/demo" };
    renderRedirect("?tab=files");
    expect(screen.getByText("REPO CODE PAGE")).toBeTruthy();
    expect(screen.queryByText("EMPTY STATE")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("/alice/demo/code?tab=files");
  });
});
