/** 横向图：列 = 提交（时间从左向右），行 = 泳道（分支）。 */
export const GRAPH_COL_WIDTH = 128;
export const GRAPH_LANE_HEIGHT = 48;
const GRAPH_PAD = 28;

const LANE_COLORS = ["#f2ae5b", "#8fb8d8", "#8fbf9f", "#c9a0dc", "#dc9a9a"];

/** 泳道配色，图例与节点共用。 */
export function laneColor(lane: number): string {
  return LANE_COLORS[lane % LANE_COLORS.length] ?? "#8fb8d8";
}

/** 提交节点的画布坐标。 */
export function graphNodeX(row: number): number {
  return GRAPH_PAD + row * GRAPH_COL_WIDTH;
}

export function graphNodeY(lane: number): number {
  return GRAPH_PAD + lane * GRAPH_LANE_HEIGHT;
}

export function graphCanvasWidth(layout: GraphLayout): number {
  return GRAPH_PAD * 2 + layout.nodes.length * GRAPH_COL_WIDTH;
}

export function graphCanvasHeight(layout: GraphLayout): number {
  return GRAPH_PAD * 2 + layout.laneCount * GRAPH_LANE_HEIGHT;
}

/** 合并节点与分叉节点（多父 / 多子），按提交顺序排列，供快速跳转。 */
export function findBranchPoints(layout: GraphLayout): LaidOutNode[] {
  const childCount = new Map<string, number>();
  for (const node of layout.nodes) {
    for (const parent of node.parents) {
      childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    }
  }
  return layout.nodes.filter(
    (node) => node.is_merge || (childCount.get(node.sha) ?? 0) > 1,
  );
}

/** `/graph` 返回的提交节点（后端响应未标注类型，按实际字段声明）。 */
export interface GraphNode {
  sha: string;
  parents: string[];
  summary: string;
  message: string;
  author: { name: string; email: string; date: string };
  committer: { name: string; email: string; date: string };
  date: string;
  labels: string[];
  is_merge: boolean;
}

export interface LaidOutNode extends GraphNode {
  row: number;
  lane: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  fromRow: number;
  fromLane: number;
  toRow: number;
  toLane: number;
}

export interface GraphLayout {
  nodes: LaidOutNode[];
  edges: GraphEdge[];
  laneCount: number;
}

/**
 * 把拓扑序提交列表分泳道：第一父提交延续当前泳道，其余父提交开新泳道；
 * 多条分支汇聚到同一节点时（merge），其它泳道在此让出。
 *
 * 输入顺序即后端 `repo.walk(..., TOPOLOGICAL)` 的顺序，行号直接对应 UI 行。
 */
export function layoutCommitGraph(commits: GraphNode[]): GraphLayout {
  const laneTips: (string | null)[] = [];

  const nodes = commits.map((commit, row) => {
    let lane = laneTips.indexOf(commit.sha);
    if (lane < 0) {
      const free = laneTips.indexOf(null);
      lane = free < 0 ? laneTips.length : free;
      if (free < 0) laneTips.push(null);
    }
    laneTips.forEach((tip, index) => {
      if (index !== lane && tip === commit.sha) laneTips[index] = null;
    });
    laneTips[lane] = null;

    commit.parents.forEach((parent, index) => {
      if (index === 0) {
        laneTips[lane] = parent;
        return;
      }
      const free = laneTips.indexOf(null);
      const target = free < 0 ? laneTips.length : free;
      if (free < 0) laneTips.push(null);
      laneTips[target] = parent;
    });

    return { ...commit, row, lane };
  });

  const bySha = new Map(nodes.map((node) => [node.sha, node]));
  const edges: GraphEdge[] = [];
  for (const node of nodes) {
    for (const parent of node.parents) {
      const target = bySha.get(parent);
      if (!target) continue; // 父提交被 limit 截断：不画悬空连线
      edges.push({
        from: node.sha,
        to: parent,
        fromRow: node.row,
        fromLane: node.lane,
        toRow: target.row,
        toLane: target.lane,
      });
    }
  }

  return {
    nodes,
    edges,
    laneCount: Math.max(1, ...nodes.map((node) => node.lane + 1)),
  };
}
