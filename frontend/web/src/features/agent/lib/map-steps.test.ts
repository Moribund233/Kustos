import { describe, expect, it } from "vitest";

import { mapSteps } from "./trace";

describe("mapSteps", () => {
  it("keeps reasoning and skips tool-call-only assistant rows", () => {
    const steps = mapSteps(
      [
        { seq: 1, type: "reasoning", name: null, content: "先看文件", data: null },
        { seq: 2, type: "assistant", name: null, content: "", data: '{"tool_calls":[]}' },
        { seq: 3, type: "tool_call", name: "read_file", content: null, data: '{"path":"a"}' },
        { seq: 4, type: "assistant", name: null, content: "答案", data: null },
      ],
      "succeeded",
    );

    expect(steps.map((step) => step.type)).toEqual(["reasoning", "tool", "assistant"]);
    expect(steps[0]).toMatchObject({ type: "reasoning", content: "先看文件" });
    expect(steps[2]).toMatchObject({ type: "assistant", content: "答案" });
  });
});
