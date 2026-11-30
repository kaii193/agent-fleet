import type { DaemonMethodName, DaemonMethods } from "@agent-fleet/shared";
import type { AgentFleetApi } from "../../ipc-contract";

declare global {
  interface Window {
    agentFleet: AgentFleetApi;
  }
}

export class DaemonCallError extends Error {
  override name = "DaemonCallError";
}

export async function callDaemon<Method extends DaemonMethodName>(
  method: Method,
  params: DaemonMethods[Method]["params"],
): Promise<DaemonMethods[Method]["result"]> {
  const response = await window.agentFleet.request(method, params);
  if (!response.ok) throw new DaemonCallError(response.error);
  return response.result;
}
