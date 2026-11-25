import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { queryClient } from "@/lib/query-client";

import { MarkdownComposer } from "./markdown-composer";

/** 受控外壳：让格式化按钮改写的正文真的回写进 textarea。 */
function Fixture({
  initial = "",
  onSubmit = () => undefined,
  enterToSend,
  repoId,
  defaultExpanded = true,
}: {
  initial?: string;
  onSubmit?: () => void;
  enterToSend?: boolean;
  repoId?: string;
  defaultExpanded?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <QueryClientProvider client={queryClient}>
      <MarkdownComposer
        value={value}
        onChange={setValue}
        onSubmit={onSubmit}
        placeholder="写点什么"
        sendLabel="发送"
        enterToSend={enterToSend}
        repoId={repoId}
        defaultExpanded={defaultExpanded}
        emoji={false}
      />
    </QueryClientProvider>
  );
}

/** 把光标放在一段文本上，模拟用户选中后点工具栏按钮。 */
function select(textarea: HTMLTextAreaElement, start: number, end: number) {
  textarea.focus();
  textarea.setSelectionRange(start, end);
}

describe("MarkdownComposer", () => {
  it("粗体按钮包裹选区并选中里面的文字", async () => {
    render(<Fixture initial="hello world" />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    select(textarea, 6, 11);

    fireEvent.click(screen.getByRole("button", { name: /粗体|Bold/ }));

    expect(textarea.value).toBe("hello **world**");
    await waitFor(() => expect(textarea.selectionStart).toBe(8));
    expect(textarea.selectionEnd).toBe(13);
  });

  it("编号按钮只给选区覆盖的整行编号", () => {
    render(<Fixture initial={"alpha\nbeta\ngamma\n"} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    select(textarea, 6, 10);

    fireEvent.click(screen.getByRole("button", { name: /编号|Number/ }));

    expect(textarea.value).toBe("alpha\n1. beta\ngamma\n");
  });

  it("预览按钮把 Markdown 渲染成结构而不是字面星号", () => {
    render(<Fixture initial="**重点**" />);

    fireEvent.click(screen.getByRole("button", { name: /预览|Preview/ }));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.querySelector("strong")?.textContent).toBe("重点");
  });

  it("空正文时禁止发送，有正文时点击触发提交", () => {
    const onSubmit = vi.fn();
    const { unmount } = render(<Fixture onSubmit={onSubmit} />);
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    unmount();

    render(<Fixture initial="内容" onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("默认 Enter 换行，开启 enterToSend 后 Enter 发送", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(<Fixture initial="内容" onSubmit={onSubmit} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(<Fixture initial="内容" onSubmit={onSubmit} enterToSend />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("收起态 Enter 发送，展开后 Enter 换行", () => {
    const onSubmit = vi.fn();
    render(<Fixture initial="内容" onSubmit={onSubmit} defaultExpanded={false} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /展开编辑框|Expand editor/ }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("展开态才出现工具栏，传了仓库才出现代码行/文件链接", () => {
    render(<Fixture repoId="admin/kustos" defaultExpanded={false} />);
    expect(screen.queryByRole("button", { name: /粗体|Bold/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /展开编辑框|Expand editor/ }));
    expect(screen.getByRole("button", { name: /粗体|Bold/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /代码行链接|Code line/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /文件链接|File link/ })).toBeInTheDocument();
  });
});
