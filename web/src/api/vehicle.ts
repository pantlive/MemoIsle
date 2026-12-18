import type {
  Vehicle,
  VehicleInput,
  VehicleMaintenance,
  VehicleMaintenanceInput,
} from "../vehicle";
import { request } from "./client";

function withToday(path: string, today?: string): string {
  if (!today) return path;
  const joiner = path.includes("?") ? "&" : "?";
  return `${path}${joiner}today=${encodeURIComponent(today)}`;
}

export async function listVehicles(today?: string): Promise<Vehicle[]> {
  return request<Vehicle[]>(withToday("/vehicles", today));
}

export async function createVehicle(input: VehicleInput, today?: string): Promise<Vehicle> {
  return request<Vehicle>(withToday("/vehicles", today), {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateVehicle(
  id: string,
  input: VehicleInput,
  expectedVersion: number,
  today?: string,
): Promise<Vehicle> {
  return request<Vehicle>(withToday(`/vehicles/${encodeURIComponent(id)}`, today), {
    method: "PUT",
    body: JSON.stringify({ ...input, expected_version: expectedVersion }),
  });
}

export async function deleteVehicle(
  id: string,
  expectedVersion: number,
): Promise<void> {
  return request<void>(
    `/vehicles/${encodeURIComponent(id)}?expected_version=${expectedVersion}`,
    { method: "DELETE" },
  );
}

export async function listVehicleMaintenance(vehicleId: string): Promise<VehicleMaintenance[]> {
  return request<VehicleMaintenance[]>(
    `/vehicles/${encodeURIComponent(vehicleId)}/maintenance`,
  );
}

export async function createVehicleMaintenance(
  vehicleId: string,
  input: VehicleMaintenanceInput,
  today?: string,
): Promise<VehicleMaintenance> {
  return request<VehicleMaintenance>(
    withToday(`/vehicles/${encodeURIComponent(vehicleId)}/maintenance`, today),
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function deleteVehicleMaintenance(
  vehicleId: string,
  recordId: string,
): Promise<void> {
  return request<void>(
    `/vehicles/${encodeURIComponent(vehicleId)}/maintenance/${encodeURIComponent(recordId)}`,
    { method: "DELETE" },
  );
}
