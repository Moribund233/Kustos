import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DiffFile, DiffPayload } from "@/components/editor/diff-viewer";

import { DiffDetailDialog } from "./diff-detail-dialog";

function file(path: string, content: string): DiffFile {
  return {
    old_path: "",
    new_path: path,
    status: "M",
    additions: 1,
    deletions: 0,
    hunks: [
      {
        old_start: 1,
        old_lines: 1,
        new_start: 1,
        new_lines: 1,
        lines: [{ origin: "+", content }],
      },
    ],
  };
}

const payload: DiffPayload = {
  files: [file("src/a.ts", "alpha line"), file("src/b.ts", "beta line")],
  stats: { files_changed: 2, additions: 2, deletions: 0 },
};

describe("DiffDetailDialog", () => {
  it("左栏切文件时右栏只显示所选文件的改动", () => {
    render(<DiffDetailDialog title="改动" payload={payload} onClose={() => undefined} />);

    expect(screen.getByText("alpha line")).toBeInTheDocument();
    expect(screen.queryByText("beta line")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /src\/b\.ts/ }));

    expect(screen.getByText("beta line")).toBeInTheDocument();
    expect(screen.queryByText("alpha line")).not.toBeInTheDocument();
  });

  it("左栏可收起，右栏文件头不带折叠按钮", () => {
    render(<DiffDetailDialog title="改动" payload={payload} onClose={() => undefined} />);

    expect(screen.getByRole("dialog").querySelector("[aria-expanded]")).toBeNull();
    const collapse = screen.getByRole("button", { name: /收起文件列表|Collapse file list/ });
    fireEvent.click(collapse);

    expect(screen.queryByRole("button", { name: /src\/a\.ts/ })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /展开文件列表|Expand file list/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("alpha line")).toBeInTheDocument();
  });

  it("标题右侧可展开完整提交信息，右栏仍不带折叠按钮", () => {
    render(
      <DiffDetailDialog
        title="改动标题"
        message={"改动标题\n\n正文第一行\n正文第二行"}
        payload={payload}
        onClose={() => undefined}
      />,
    );

    expect(screen.queryByText("正文第一行")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /展开提交信息|Expand commit message/ }));

    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("pre")?.textContent).toBe("正文第一行\n正文第二行");
    expect(dialog.querySelectorAll("[aria-expanded]")).toHaveLength(1);
  });

  it("长路径在居中栏截断，完整路径保留在 title 上", () => {
    const longPath = "frontend/desktop/web/src/surfaces/a-very-long-file-name-for-truncation.tsx";
    render(
      <DiffDetailDialog
        title="改动"
        payload={{
          ...payload,
          files: [file(longPath, "changed line")],
        }}
        onClose={() => undefined}
      />,
    );

    const label = screen.getByTitle(longPath);
    expect(label.className).toContain("truncate");
    expect(label.textContent).toBe(longPath);
  });

  it("窄屏留边而不占满视口宽度", () => {
    render(<DiffDetailDialog title="改动" payload={payload} onClose={() => undefined} />);

    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("w-[calc(100%-2rem)]");
    expect(dialog.className).toContain("max-w-[1100px]");
  });
});
