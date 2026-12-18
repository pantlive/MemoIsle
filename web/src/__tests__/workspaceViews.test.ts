import { afterEach, describe, expect, it } from "vitest";

import { setLanguagePreference } from "../i18n";
import { formatNavCount, navigation } from "../workspaceViews";

afterEach(() => {
  // setup.ts 固定为中文，这里切换英文后要恢复。
  setLanguagePreference("zh");
});

describe("侧栏导航分组", () => {
  it("每组第一项带组名，组名顺序为 收藏 / 生活 / 工具 / 系统", () => {
    const grouped = navigation
      .filter((item) => item.group !== undefined)
      .map((item) => ({ label: item.label, group: item.group }));

    expect(grouped).toEqual([
      { label: "网页资料", group: "收藏" },
      { label: "密码库", group: "生活" },
      { label: "网页巡检", group: "工具" },
      { label: "回收站", group: "系统" },
    ]);
  });

  it("切到英文后组名为 Collections / Life / Tools / System", () => {
    setLanguagePreference("en");
    const groups = navigation
      .filter((item) => item.group !== undefined)
      .map((item) => item.group);

    expect(groups).toEqual(["Collections", "Life", "Tools", "System"]);
  });

  it("每个 view 和 action 只出现一次，共 16 项", () => {
    const views = navigation.flatMap((item) => (item.view ? [item.view] : []));
    const actions = navigation.flatMap((item) => (item.action ? [item.action] : []));

    expect(new Set(views).size).toBe(views.length);
    expect(new Set(actions).size).toBe(actions.length);
    expect(navigation).toHaveLength(16);
  });

  it("「生活」组包含密码库、记账、易忘事项、车辆保养，「系统」组包含回收站、设置", () => {
    const groupOf = (action: string) => {
      const index = navigation.findIndex((item) => item.action === action);
      let current: string | undefined;
      for (let i = 0; i <= index; i += 1) {
        current = navigation[i].group ?? current;
      }
      return current;
    };
    const groupOfView = (view: string) => {
      const index = navigation.findIndex((item) => item.view === view);
      let current: string | undefined;
      for (let i = 0; i <= index; i += 1) {
        current = navigation[i].group ?? current;
      }
      return current;
    };

    expect(groupOf("vault")).toBe("生活");
    expect(groupOf("ledger")).toBe("生活");
    expect(groupOf("forget")).toBe("生活");
    expect(groupOf("vehicle")).toBe("生活");
    expect(groupOf("health")).toBe("工具");
    expect(groupOf("history")).toBe("工具");
    expect(groupOf("relay")).toBe("工具");
    expect(groupOfView("trash")).toBe("系统");
    expect(groupOf("settings")).toBe("系统");
  });
});

describe("formatNavCount", () => {
  it("不超过 99 时原样显示", () => {
    expect(formatNavCount(5)).toBe("5");
    expect(formatNavCount(99)).toBe("99");
  });

  it("超过 99 时显示 99+", () => {
    expect(formatNavCount(100)).toBe("99+");
    expect(formatNavCount(834)).toBe("99+");
  });
});
