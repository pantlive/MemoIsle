import type { ServerCapabilitiesResponse, ServerCapability } from "../types";
import { request } from "./client";

/** 读取服务端各项可选功能是否可用及原因。 */
export async function getServerCapabilities(): Promise<ServerCapability[]> {
  const response = await request<ServerCapabilitiesResponse>(
    "/system/capabilities",
  );
  return response.capabilities;
}
