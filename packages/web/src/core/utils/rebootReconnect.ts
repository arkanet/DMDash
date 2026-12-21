import { EXPECTED_DEVICE_RECONNECT_TIMEOUT_MS } from "@core/constants/connection.ts";
import { useDeviceStore } from "@core/stores/deviceStore/index.ts";
import type { Connection, ConnectionId, FactoryResetKind } from "@core/stores/deviceStore/types.ts";

const EXPECTED_REBOOT_DISCONNECT_ERROR_PATTERN =
  /bluetooth|gatt|disconnect|disconnected|closed|networkerror|notsupportederror|timeout|packet does not exist/i;

export function isExpectedRebootDisconnectError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");

  return EXPECTED_REBOOT_DISCONNECT_ERROR_PATTERN.test(message);
}

export function markExpectedDeviceReconnect(
  connectionId: ConnectionId,
  delayMs = 0,
  timeoutMs = EXPECTED_DEVICE_RECONNECT_TIMEOUT_MS,
  reason: "device-reboot" | FactoryResetKind = "device-reboot",
): void {
  useDeviceStore.getState().updateSavedConnection(connectionId, {
    expectedReconnectUntil: Date.now() + Math.max(0, delayMs) + timeoutMs,
    expectedReconnectReason: reason,
  });
}

export function clearExpectedDeviceReconnect(connectionId: ConnectionId): void {
  useDeviceStore.getState().updateSavedConnection(connectionId, {
    expectedReconnectUntil: undefined,
    expectedReconnectReason: undefined,
  });
}

/** A fresh configComplete clears the reason. Ignore timers from older sessions. */
export function finishFactoryResetWait(
  current: Connection | undefined,
  kind: FactoryResetKind,
  deadline: number,
  stillOpen: boolean,
): boolean {
  if (
    current?.expectedReconnectReason !== kind ||
    current.expectedReconnectUntil !== deadline ||
    Date.now() < deadline
  )
    return false;

  if (stillOpen && current.type === "serial") {
    // A frozen USB port may only drop when the user restarts the board.
    // Arm ordinary reconnect once, without submitting another reset.
    markExpectedDeviceReconnect(current.id);
  } else {
    clearExpectedDeviceReconnect(current.id);
  }
  return true;
}
