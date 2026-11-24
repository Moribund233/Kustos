/**
 * 贡献方格图的数据整形。
 *
 * 后端 `contributions_by_day` 只给出**有活动的日期**（稀疏 map），而方格图要的
 * 是连续网格：缺的日期必须显式补 0，否则一周里只有两个格子、日期轴错位，
 * 读者会误读成「这些天什么都没做」被压缩掉了。
 *
 * 只做纯计算：日期对齐、等级分档这类事最容易在时区与边界上出错，
 * 放在纯函数里才能被单测钉住。
 */

/** 一个格子的取值与色调等级。 */
export interface ContributionCell {
  /** ISO 日期（YYYY-MM-DD）。 */
  date: string;
  count: number;
  /**
   * 强度等级 0–4：0 = 无活动，4 = 最活跃。
   * 分档按「相对最大值」而不是绝对次数——小团队一天 3 次已经很活跃，
   * 大团队一天 3 次只是背景噪音，绝对阈值会把人调到没有色差。
   */
  level: 0 | 1 | 2 | 3 | 4;
  /** 该格是周一（左缘），渲染时留一点额外间距分隔周次。 */
  weekStart: boolean;
}

/** 把次数映射到 0–4 档。 */
function levelOf(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (max <= 1) return 4;
  const ratio = count / max;
  if (ratio >= 0.75) return 4;
  if (ratio >= 0.5) return 3;
  if (ratio >= 0.25) return 2;
  return 1;
}

/** 本地时区的 ISO 日期（不用 toISOString：那是 UTC，跨零点会错一天）。 */
function isoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * 稀疏 map → 连续方格网格。
 *
 * 网格按**自然周**对齐：起点回退到 `days` 天前的那个周一，终点是今天。
 * 这样列就是周、行就是星期几（与 GitHub 的贡献图同构），读者能一眼看出
 * 「周末没活动」这类规律；若从任意一天开始排，行会逐周错位。
 *
 * @param byDay 后端返回的 { 'YYYY-MM-DD': number }
 * @param days 覆盖的天数（含今天）
 * @param today 参照日，默认现在——传参是为了单测可固定时间
 */
export function buildContributionGrid(
  byDay: Record<string, number>,
  days = 30,
  today: Date = new Date(),
): ContributionCell[] {
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // 回退到起点所在周的周一：getDay() 里周日是 0、周一是 1
  const rawStart = new Date(end.getTime() - (days - 1) * 86_400_000);
  const offsetToMonday = (rawStart.getDay() + 6) % 7;
  const start = new Date(rawStart.getTime() - offsetToMonday * 86_400_000);

  const values: { date: string; count: number }[] = [];
  for (let cursor = start; cursor.getTime() <= end.getTime(); cursor = new Date(cursor.getTime() + 86_400_000)) {
    const date = isoDate(cursor);
    const raw = byDay[date];
    // 脏值防御：非数字/负数按 0，避免整张图出现空洞或负高度
    const count = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
    values.push({ date, count });
  }

  const max = values.reduce((peak, item) => Math.max(peak, item.count), 0);

  return values.map((item) => ({
    date: item.date,
    count: item.count,
    level: levelOf(item.count, max),
    weekStart: new Date(`${item.date}T00:00:00`).getDay() === 1,
  }));
}

/** 汇总：活动总数、有活动的天数、连续最长活跃天数。 */
export function summarizeContributions(cells: readonly ContributionCell[]): {
  total: number;
  activeDays: number;
  longestStreak: number;
} {
  let total = 0;
  let activeDays = 0;
  let streak = 0;
  let longestStreak = 0;
  for (const cell of cells) {
    total += cell.count;
    if (cell.count > 0) {
      activeDays += 1;
      streak += 1;
      longestStreak = Math.max(longestStreak, streak);
    } else {
      streak = 0;
    }
  }
  return { total, activeDays, longestStreak };
}
