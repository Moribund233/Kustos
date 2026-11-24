import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Theme = "night" | "light";

interface UiState {
  theme: Theme;
  sidebarCollapsed: boolean;
  /** 命令面板开关：顶栏搜索按钮与快捷键共用一个状态源。 */
  paletteOpen: boolean;
  setTheme: (theme: Theme) => void;
  toggleSidebar: () => void;
  setPaletteOpen: (open: boolean) => void;
  /** 快捷键用的开关切换。 */
  togglePalette: () => void;
}

/** 纯客户端偏好：主题、侧栏折叠、面板开关。服务端数据一律走 React Query。 */
export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: "night",
      sidebarCollapsed: false,
      paletteOpen: false,
      setTheme: (theme) => set({ theme }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
      togglePalette: () => set((state) => ({ paletteOpen: !state.paletteOpen })),
    }),
    { name: "kustos.ui" },
  ),
);

/**
 * 右缘 Stage 是否可见。
 *
 * 与侧栏折叠**互斥**：侧栏展开时让出宽度给画布，收起后才让 dock 浮出来。
 * 不另设开关——同一个按钮翻转侧栏，两者的可见性随之互换，用户不必记两个
 * 入口。派生成 select 而不是存进 state：多一份可写状态就多一条可能与侧栏
 * 不一致的路径（也省掉持久化时的迁移）。
 */
export const useDockVisible = (): boolean => useUiStore((state) => state.sidebarCollapsed);
