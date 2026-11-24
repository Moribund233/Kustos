import { describe, expect, it } from "vitest";

import {
  buildContributionGrid,
  summarizeContributions,
} from "@/features/overview/lib/contributions";

/**
 * 贡献方格图的整形。
 *
 * 两个最容易出错的地方：稀疏 map 补 0 后的连续性，以及按自然周对齐的起点。
 * 固定在 2026-11-23（周一）做参照，断言才不会随运行时间漂移。
 */
const MONDAY = new Date(2026, 10, 23); // 2026-11-23 是周一

describe("buildContributionGrid", () => {
  it("把稀疏 map 补成连续网格", () => {
    const cells = buildContributionGrid(
      { "2026-11-23": 6, "2026-11-17": 8 },
      7,
      MONDAY,
    );
    // 7 天窗口回退到周一：2026-11-17（周二）到 11-23
    expect(cells.length).toBeGreaterThanOrEqual(7);
    const dates = cells.map((cell) => cell.date);
    // 连续无缺日
    for (let i = 1; i < dates.length; i += 1) {
      const prev = new Date(`${dates[i - 1]}T00:00:00`).getTime();
      const cur = new Date(`${dates[i]}T00:00:00`).getTime();
      expect(cur - prev).toBe(86_400_000);
    }
  });

  it("起点对齐到周一", () => {
    const cells = buildContributionGrid({}, 30, MONDAY);
    // 首格必须是周一（getDay() === 1）
    expect(new Date(`${cells[0]!.date}T00:00:00`).getDay()).toBe(1);
  });

  it("终点是今天", () => {
    const cells = buildContributionGrid({}, 30, MONDAY);
    expect(cells[cells.length - 1]!.date).toBe("2026-11-23");
  });

  it("缺活动的日期补 0", () => {
    const cells = buildContributionGrid({ "2026-11-23": 5 }, 7, MONDAY);
    const last = cells[cells.length - 1]!;
    expect(last.date).toBe("2026-11-23");
    expect(last.count).toBe(5);
    // 其余全是 0
    const zeros = cells.slice(0, -1).every((cell) => cell.count === 0);
    expect(zeros).toBe(true);
  });

  it("按相对最大值分档：≥0.75 为 4 档，≥0.5 为 3 档，≥0.25 为 2 档，其余 1 档", () => {
    const cells = buildContributionGrid(
      { "2026-11-23": 10, "2026-11-22": 5, "2026-11-21": 2, "2026-11-20": 1 },
      7,
      MONDAY,
    );
    const byDate = Object.fromEntries(cells.map((cell) => [cell.date, cell]));
    expect(byDate["2026-11-23"]!.level).toBe(4); // 1.0
    expect(byDate["2026-11-22"]!.level).toBe(3); // 0.5
    expect(byDate["2026-11-21"]!.level).toBe(1); // 0.2 → 未达 0.25
    expect(byDate["2026-11-20"]!.level).toBe(1); // 0.1
  });

  it("脏值（负数/非数字）按 0，不产生负值或空洞", () => {
    const cells = buildContributionGrid(
      { "2026-11-23": -5, "2026-11-22": Number.NaN } as unknown as Record<string, number>,
      7,
      MONDAY,
    );
    expect(cells.every((cell) => cell.count >= 0)).toBe(true);
    expect(cells.every((cell) => Number.isFinite(cell.count))).toBe(true);
  });

  it("全无活动时全为 0 档，不产生 NaN", () => {
    const cells = buildContributionGrid({}, 30, MONDAY);
    expect(cells.every((cell) => cell.level === 0)).toBe(true);
    expect(cells.every((cell) => Number.isFinite(cell.level))).toBe(true);
  });

  it("单个日期最大值 1 时该日记最高档", () => {
    const cells = buildContributionGrid({ "2026-11-23": 1 }, 7, MONDAY);
    const last = cells[cells.length - 1]!;
    expect(last.level).toBe(4);
  });

  it("标记周一为周起点", () => {
    const cells = buildContributionGrid({}, 14, MONDAY);
    const mondays = cells.filter((cell) => cell.weekStart);
    expect(mondays.length).toBeGreaterThan(0);
    expect(mondays.every((cell) => new Date(`${cell.date}T00:00:00`).getDay() === 1)).toBe(true);
  });
});

describe("summarizeContributions", () => {
  it("汇总总数、活跃天数与最长连续", () => {
    const cells = buildContributionGrid(
      {
        "2026-11-17": 1,
        "2026-11-18": 2,
        "2026-11-19": 3,
        "2026-11-21": 1,
        "2026-11-23": 4,
      },
      7,
      MONDAY,
    );
    const stats = summarizeContributions(cells);
    expect(stats.total).toBe(11);
    expect(stats.activeDays).toBe(5);
    // 17–19 连续三天，20 断，21 单日，23 单日
    expect(stats.longestStreak).toBe(3);
  });

  it("空网格返回全零", () => {
    const stats = summarizeContributions([]);
    expect(stats).toEqual({ total: 0, activeDays: 0, longestStreak: 0 });
  });
});
