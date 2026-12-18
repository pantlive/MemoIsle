import { t } from "./i18n";

/**
 * 车辆保养的类型和纯函数。提醒只在站内显示，不发邮件。
 */

export const VEHICLE_NAME_MAX = 40;
export const VEHICLE_PLATE_MAX = 20;
export const VEHICLE_ITEMS_MAX = 200;
export const VEHICLE_NOTE_MAX = 500;
export const VEHICLE_MAX_MILEAGE = 10_000_000;
export const VEHICLE_MAX_COST_CENTS = 100_000_000_000;
export const VEHICLE_CHANGED_EVENT = "memoisle-vehicle-changed";

export type VehicleDueStatus = "ok" | "soon" | "overdue" | "unknown";

export interface VehicleInput {
  name: string;
  plate: string | null;
  current_mileage: number;
  interval_days: number | null;
  interval_km: number | null;
}

export interface Vehicle extends VehicleInput {
  id: string;
  mileage_updated_on: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  next_due_on: string | null;
  next_due_mileage: number | null;
  due_status: VehicleDueStatus;
  days_left: number | null;
  km_left: number | null;
}

export interface VehicleMaintenanceInput {
  serviced_on: string;
  mileage: number;
  items: string;
  cost_cents: number | null;
  note: string | null;
  next_due_on: string | null;
  next_due_mileage: number | null;
}

export interface VehicleMaintenance extends VehicleMaintenanceInput {
  id: string;
  vehicle_id: string;
  created_at: string;
}

const STATUS_ORDER: Record<VehicleDueStatus, number> = {
  overdue: 0,
  soon: 1,
  ok: 2,
  unknown: 3,
};

const AMOUNT_PATTERN = /^(\d{1,10})(?:\.(\d{1,2}))?$/;

export function localIsoDate(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function notifyVehicleChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(VEHICLE_CHANGED_EVENT));
}

export function countVehicleReminders(
  vehicles: Pick<Vehicle, "due_status">[],
): number {
  return vehicles.filter(
    (item) => item.due_status === "soon" || item.due_status === "overdue",
  ).length;
}

export function sortVehicles(vehicles: Vehicle[]): Vehicle[] {
  return [...vehicles].sort((left, right) => {
    const status = STATUS_ORDER[left.due_status] - STATUS_ORDER[right.due_status];
    if (status !== 0) return status;
    const dateLeft = left.next_due_on ?? "9999-12-31";
    const dateRight = right.next_due_on ?? "9999-12-31";
    if (dateLeft !== dateRight) return dateLeft.localeCompare(dateRight);
    const name = left.name.localeCompare(right.name, "zh");
    if (name !== 0) return name;
    return left.id.localeCompare(right.id);
  });
}

export function dueStatusLabel(status: VehicleDueStatus): string {
  if (status === "overdue") return t("已超期");
  if (status === "soon") return t("即将到期 @@vehicle");
  if (status === "ok") return t("正常 @@vehicle");
  return t("待记录保养");
}

export function formatKm(km: number): string {
  const formatted = Math.trunc(km).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return t("{km} 公里", { km: formatted });
}

export function formatVehicleDue(vehicle: Pick<Vehicle, "next_due_on" | "next_due_mileage">): string {
  if (vehicle.next_due_on && vehicle.next_due_mileage !== null) {
    return t("下次 {date} · {km}", {
      date: vehicle.next_due_on,
      km: formatKm(vehicle.next_due_mileage),
    });
  }
  if (vehicle.next_due_on) {
    return t("下次 {date}", { date: vehicle.next_due_on });
  }
  if (vehicle.next_due_mileage !== null) {
    return t("下次 {km}", { km: formatKm(vehicle.next_due_mileage) });
  }
  return t("尚未记录保养");
}

export function parseMileage(input: string): number | null {
  const text = input.trim();
  if (!/^\d{1,8}$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0 || value > VEHICLE_MAX_MILEAGE) return null;
  return value;
}

export function parseOptionalMileage(input: string): number | null | undefined {
  if (!input.trim()) return null;
  const value = parseMileage(input);
  return value === null ? undefined : value;
}

export function parseCostToCents(input: string): number | null | undefined {
  const text = input.trim().replace(/,/g, "");
  if (!text) return null;
  const match = AMOUNT_PATTERN.exec(text.startsWith(".") ? `0${text}` : text);
  if (!match) return undefined;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const cents = whole * 100 + fraction;
  if (cents < 0 || cents > VEHICLE_MAX_COST_CENTS) return undefined;
  return cents;
}

export function formatYuanFromCents(cents: number): string {
  const absolute = Math.abs(Math.trunc(cents));
  const whole = Math.floor(absolute / 100);
  const fraction = absolute % 100;
  const amount = fraction === 0 ? String(whole) : `${whole}.${fraction.toString().padStart(2, "0")}`;
  return t("{cost} 元", { cost: amount });
}

export function vehicleNameError(name: string): string | null {
  if (!name.trim()) return t("请填写名称。");
  if ([...name.trim()].length > VEHICLE_NAME_MAX) {
    return t("名称最多 {VEHICLE_NAME_MAX} 个字", { VEHICLE_NAME_MAX });
  }
  return null;
}
