import { describe, expect, it } from "vitest";

import { isStandaloneView, readAppRoute, routeHref } from "../appRoute";
import {
  countVehicleReminders,
  dueStatusLabel,
  formatKm,
  formatVehicleDue,
  formatYuanFromCents,
  localIsoDate,
  parseCostToCents,
  parseMileage,
  parseOptionalMileage,
  sortVehicles,
  vehicleNameError,
  type Vehicle,
} from "../vehicle";
import { navigation } from "../workspaceViews";

function vehicle(overrides: Partial<Vehicle>): Vehicle {
  return {
    id: "v1",
    name: "家用车",
    plate: "京A12345",
    current_mileage: 12000,
    interval_days: 180,
    interval_km: 5000,
    mileage_updated_on: "2026-01-01",
    version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    next_due_on: "2026-06-30",
    next_due_mileage: 15000,
    due_status: "ok",
    days_left: 29,
    km_left: 3000,
    ...overrides,
  };
}

describe("车辆保养入口", () => {
  it("侧栏工具里有独立页面", () => {
    expect(navigation.find((item) => item.action === "vehicle")).toMatchObject({
      label: "车辆保养",
      icon: "vehicle",
    });
    expect(readAppRoute("?view=vehicle&item=abc")).toEqual({ view: "vehicle", item: null });
    expect(isStandaloneView("vehicle")).toBe(true);
    expect(routeHref("https://x.test/?view=word&item=m1&keep=1", { view: "vehicle", item: "m1" })).toBe(
      "/?view=vehicle&keep=1",
    );
  });
});

describe("车辆保养提醒与文案", () => {
  it("只统计即将到期和已超期的车辆", () => {
    expect(
      countVehicleReminders([
        vehicle({ id: "a", due_status: "overdue" }),
        vehicle({ id: "b", due_status: "soon" }),
        vehicle({ id: "c", due_status: "ok" }),
        vehicle({ id: "d", due_status: "unknown" }),
      ]),
    ).toBe(2);
    expect(countVehicleReminders([])).toBe(0);
  });

  it("按超期、临近、正常、未知排序", () => {
    const overdue = vehicle({ id: "o", name: "超期", due_status: "overdue", next_due_on: "2026-01-01" });
    const soonLate = vehicle({ id: "s2", name: "乙", due_status: "soon", next_due_on: "2026-06-20" });
    const soonEarly = vehicle({ id: "s1", name: "甲", due_status: "soon", next_due_on: "2026-06-10" });
    const ok = vehicle({ id: "k", name: "正常", due_status: "ok" });
    const unknown = vehicle({ id: "u", name: "未知", due_status: "unknown", next_due_on: null });
    expect(sortVehicles([ok, unknown, soonLate, overdue, soonEarly]).map((item) => item.id)).toEqual([
      "o",
      "s1",
      "s2",
      "k",
      "u",
    ]);
  });

  it("状态和下次保养文案", () => {
    expect(dueStatusLabel("overdue")).toBe("已超期");
    expect(dueStatusLabel("soon")).toBe("即将到期");
    expect(dueStatusLabel("ok")).toBe("正常");
    expect(dueStatusLabel("unknown")).toBe("待记录保养");
    expect(formatKm(12500)).toBe("12,500 公里");
    expect(formatVehicleDue(vehicle({}))).toBe("下次 2026-06-30 · 15,000 公里");
    expect(formatVehicleDue(vehicle({ next_due_mileage: null }))).toBe("下次 2026-06-30");
    expect(formatVehicleDue(vehicle({ next_due_on: null }))).toBe("下次 15,000 公里");
    expect(formatVehicleDue(vehicle({ next_due_on: null, next_due_mileage: null }))).toBe("尚未记录保养");
    expect(formatYuanFromCents(45000)).toBe("450 元");
    expect(formatYuanFromCents(4550)).toBe("45.50 元");
  });

  it("校验名称、里程和费用", () => {
    expect(vehicleNameError("")).toBe("请填写名称。");
    expect(vehicleNameError("  ")).toBe("请填写名称。");
    expect(vehicleNameError("家用车")).toBeNull();
    expect(parseMileage("0")).toBe(0);
    expect(parseMileage("12500")).toBe(12500);
    expect(parseMileage("-1")).toBeNull();
    expect(parseMileage("12.5")).toBeNull();
    expect(parseOptionalMileage("")).toBeNull();
    expect(parseOptionalMileage("abc")).toBeUndefined();
    expect(parseCostToCents("")).toBeNull();
    expect(parseCostToCents("0")).toBe(0);
    expect(parseCostToCents("450")).toBe(45000);
    expect(parseCostToCents("45.5")).toBe(4550);
    expect(parseCostToCents("-1")).toBeUndefined();
    expect(localIsoDate(new Date(2026, 5, 1))).toBe("2026-06-01");
  });
});
