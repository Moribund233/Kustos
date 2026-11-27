import { describe, expect, it } from "vitest";

import { findBranchPoints, layoutCommitGraph, type GraphNode } from "./graph-layout";

function node(sha: string, parents: string[] = [], labels: string[] = []): GraphNode {
  return {
    sha,
    parents,
    summary: sha,
    message: sha,
    author: { name: "a", email: "a@b", date: "2026-01-01T00:00:00" },
    committer: { name: "a", email: "a@b", date: "2026-01-01T00:00:00" },
    date: "2026-01-01T00:00:00",
    labels,
    is_merge: parents.length > 1,
  };
}

describe("提交图泳道布局", () => {
  it("merge 汇聚两条分支后再分叉回单一泳道", () => {
    // 拓扑序：merge → side → topic → base
    const layout = layoutCommitGraph([
      node("m", ["a", "b"], ["HEAD", "main"]),
      node("b", ["root"], ["feature"]),
      node("a", ["root"]),
      node("root", [], ["tag: v1"]),
    ]);

    expect(layout.laneCount).toBe(2);
    expect(layout.nodes.map((n) => [n.sha, n.lane])).toEqual([
      ["m", 0],
      ["b", 1],
      ["a", 0],
      ["root", 0],
    ]);
    expect(layout.edges).toEqual([
      { from: "m", to: "a", fromRow: 0, fromLane: 0, toRow: 2, toLane: 0 },
      { from: "m", to: "b", fromRow: 0, fromLane: 0, toRow: 1, toLane: 1 },
      { from: "b", to: "root", fromRow: 1, fromLane: 1, toRow: 3, toLane: 0 },
      { from: "a", to: "root", fromRow: 2, fromLane: 0, toRow: 3, toLane: 0 },
    ]);
  });

  it("识别合并点与分叉点并按顺序返回", () => {
    const layout = layoutCommitGraph([
      node("m", ["a", "b"]),
      node("b", ["root"]),
      node("a", ["root"]),
      node("root", []),
    ]);
    expect(findBranchPoints(layout).map((n) => n.sha)).toEqual(["m", "root"]);
  });

  it("父提交被截断时不画悬空边", () => {
    const layout = layoutCommitGraph([node("new", ["outside"]), node("old", [])]);
    expect(layout.edges).toEqual([]);
  });
});
