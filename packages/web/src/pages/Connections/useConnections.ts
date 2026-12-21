import {
  CONNECTION_RECONNECT_TIMEOUT_MS,
  DISCOVERY_RECONNECT_MS,
} from "@core/constants/connection";
import {
  type BleEvent,
  hasRadioSnapshot,
  observeRadio,
  pending,
  useScan,
} from "@app/darkmesh/discovery/scan";
import type {
  Connection,
  ConnectionId,
  ConnectionStatus,
  NewConnection,
} from "@app/core/stores/deviceStore/types";
import { TransportTCPBridge } from "@app/pages/Connections/TransportTCPBridge";
import {
  TransportNativeBle,
  hasNativeBleDevicePermission,
  isNativeBleAvailable,
  requestNativeBleDevice,
} from "@app/pages/Connections/TransportNativeBle";
import {
  createConnectionFromInput,
  testHttpReachable,
  testTcpReachable,
} from "@app/pages/Connections/utils";
import { useAppStore, useDeviceStore, useMessageStore, useNodeDBStore } from "@core/stores";
import { subscribeAll } from "@core/subscriptions.ts";
import { markExpectedDeviceReconnect } from "@core/utils/rebootReconnect";
import { randId } from "@core/utils/randId.ts";
import { MeshDevice, Types } from "@meshtastic/core";
import { TransportHTTP } from "@meshtastic/transport-http";
import { TransportWebBluetooth } from "@meshtastic/transport-web-bluetooth";
import { TransportWebSerial } from "@meshtastic/transport-web-serial";
import i18next from "i18next";
import { useCallback, useRef } from "react";

// Local storage for cleanup only (not in Zustand)
const transports = new Map<ConnectionId, BluetoothDevice | SerialPort>();
const heartbeats = new Map<ConnectionId, ReturnType<typeof setInterval>>();
const connectionSubscriptions = new Map<ConnectionId, () => void>();
const connectionReconnectTimers = new Map<ConnectionId, ReturnType<typeof setTimeout>>();
const connectionReconnectAttempts = new Map<ConnectionId, number>();
const connectionReconnectStartedAt = new Map<ConnectionId, number>();
const bluetoothDisconnectListeners = new Map<
  ConnectionId,
  { device: BluetoothDevice; listener: EventListener }
>();
const userDisconnects = new Set<ConnectionId>();
const backgroundReconnects = new Set<ConnectionId>();

const staleBluetooth = new Set<ConnectionId>();
const bluetoothPickers = new Set<ConnectionId>();

// Observe only the authorized peripheral. The reboot watch spans all opens
// in a single window, including the gaps between failed attempts.
async function waitForAdvertisement(
  device: BluetoothDevice,
  signal: AbortSignal,
  budget: number,
  record?: RecordBle,
  after = 0,
) {
  if (!device.watchAdvertisements) {
    record?.("watch-unavailable");
    return;
  }
  return new Promise<BleEvent | undefined>((resolve) => {
    let done = false;
    const finish = (event?: BleEvent) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      device.removeEventListener("advertisementreceived", found);
      if (event && !signal.aborted) record?.(event);
      resolve(event);
    };
    const cancel = () => finish();
    const found = () => {
      if (Date.now() >= after) finish("advertisement");
    };
    const timer = setTimeout(() => finish("watch-timeout"), budget);
    signal.addEventListener("abort", cancel, { once: true });
    device.addEventListener("advertisementreceived", found);
    if (device.watchingAdvertisements) return;
    try {
      record?.("watch-start");
      device.watchAdvertisements({ signal }).catch(() => finish("watch-failed"));
    } catch {
      finish("watch-failed");
    }
  });
}

// PhoneAPI.h SPECIAL_NONCE_ONLY_CONFIG. Request the local configuration
// without replaying the remote NodeDB on each Discovery reboot.
const ONLY_CONFIG = 69420;
const BLE_CONFIG_IDLE_MS = 45_000;
const BLE_CONFIG_MAX_MS = 10 * 60_000;
const DISCOVERY_CONFIG_IDLE_MS = 10000;
const REBOOT_RETRY_MS = 22000;
const IGNORE_EARLY_BEACONS_MS = 7000;
const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const CONFIG_HEARTBEAT_INTERVAL_MS = 5000; // 5s during configuration
const CONNECTION_RECONNECT_INITIAL_DELAY_MS = 2500;
const CONNECTION_RECONNECT_MAX_DELAY_MS = 15_000;
const CONNECTION_RECONNECT_JITTER_MS = 750;
const BLUETOOTH_RECONNECT_MESSAGE = "Bluetooth connection dropped. Reconnecting automatically.";
const EXPECTED_RECONNECT_MESSAGE = "Device reboot in progress. Reconnecting automatically.";
const CONNECTION_LOST_MESSAGE = "Connection lost.";

type ConnectOptions = {
  discoveryPicker?: boolean;
  allowPrompt?: boolean;
  reselected?: boolean;
  background?: boolean;
  reconnect?: boolean;
};

function isExpectedReconnectActive(connection: Connection | undefined): boolean {
  return Boolean(
    connection?.expectedReconnectUntil && connection.expectedReconnectUntil > Date.now(),
  );
}

function shouldAutoReconnect(connection: Connection | undefined): boolean {
  const hasEstablishedBluetoothSession =
    connection?.type === "bluetooth" && Boolean(connection.lastConnectedAt);

  return Boolean(
    connection && (hasEstablishedBluetoothSession || isExpectedReconnectActive(connection)),
  );
}

function getConnectionLostMessage(connection: Connection | undefined): string {
  if (isExpectedReconnectActive(connection)) {
    return EXPECTED_RECONNECT_MESSAGE;
  }

  if (connection?.type === "bluetooth") {
    return BLUETOOTH_RECONNECT_MESSAGE;
  }

  return CONNECTION_LOST_MESSAGE;
}

function stopConnectionTasks(id: ConnectionId) {
  stopHeartbeat(id);

  const unsubscribeConnectionEvents = connectionSubscriptions.get(id);
  if (unsubscribeConnectionEvents) {
    unsubscribeConnectionEvents();
    connectionSubscriptions.delete(id);
    console.log(`[useConnections] Runtime subscriptions cleaned up for connection ${id}`);
  }
}

// One absolute deadline per reboot, independent of GATT promises, React
// mount/unmount and the number of failed handshakes.
type RecordBle = (event: BleEvent) => void;
// Keep a stalled handle only for this step, never for a later scan or a
// device rejected as out of range. The user can retry it once without a picker.
const stalledRadios = new WeakMap<RecordBle, BluetoothDevice>();
const PICKER_TIMEOUT_MS = 30000;
const DIRECT_RETRY_MS = 15000;

async function chooseBluetooth(service: BluetoothServiceUUID, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    // Call synchronously inside the click. Web Bluetooth has no AbortSignal
    // for its chooser, so expire our wait and discard any late result.
    const choice = navigator.bluetooth.requestDevice({
      filters: [{ services: [service] }],
    });
    return await Promise.race([
      choice,
      new Promise<never>((_, reject) => {
        cancel = () => reject(new DOMException("Selection cancelled", "AbortError"));
        signal?.addEventListener("abort", cancel, { once: true });
        timer = setTimeout(
          () => reject(new DOMException("Selection timed out", "TimeoutError")),
          PICKER_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}

const bleWindows = new Map<
  ConnectionId,
  {
    until: number;
    retryAt: number;
    timer: ReturnType<typeof setTimeout>;
    record?: RecordBle;
    watch?: {
      device: BluetoothDevice;
      controller: AbortController;
      seen: ReturnType<typeof waitForAdvertisement>;
    };
    attempts?: number;
    rangeMisses?: number;
    cachedOnly?: boolean;
  }
>();
const opening = new Map<ConnectionId, AbortController>();

function cancelOpen(id: ConnectionId) {
  const operation = opening.get(id);
  opening.delete(id);
  operation?.abort();
}

function beginBleWindow(id: ConnectionId, until: number, retryAt = 0, record?: RecordBle) {
  const previous = bleWindows.get(id);
  if (previous && previous.until <= until) {
    previous.record ??= record;
    previous.retryAt = Math.max(previous.retryAt, retryAt);
    return;
  }
  record ??= previous?.record;
  retryAt = Math.max(retryAt, previous?.retryAt ?? 0);
  clearTimeout(previous?.timer);
  previous?.watch?.controller.abort();
  const timer = setTimeout(
    () => {
      const state = useDeviceStore.getState();
      const conn = state.getSavedConnections().find((c) => c.id === id);
      const window = bleWindows.get(id);
      const handle = transports.get(id);
      if (
        window?.record &&
        window.retryAt &&
        !window.rangeMisses &&
        opening.has(id) &&
        handle &&
        "gatt" in handle &&
        conn?.type === "bluetooth" &&
        handle.id === conn.deviceId
      ) {
        stalledRadios.set(window.record, handle);
      }
      window?.record?.("timeout");
      resetConnectionReconnect(id);
      if (!conn || userDisconnects.has(id)) return;
      removeBluetoothDisconnectListener(id);
      stopConnectionTasks(id);
      if (conn.type === "bluetooth" && conn.transport !== "native") staleBluetooth.add(id);
      transports.delete(id);
      const device = conn.meshDeviceId ? state.getDevice(conn.meshDeviceId) : undefined;
      device?.setStatus(Types.DeviceStatusEnum.DeviceDisconnected);
      device?.setConnectionPhase("disconnected");
      if (state.getActiveConnectionId() === id) state.setActiveConnectionId(null);
      state.updateSavedConnection(id, { status: "error", error: getReconnectTimeoutMessage(conn) });
    },
    Math.max(0, until - Date.now()),
  );
  bleWindows.set(id, { until, retryAt, timer, record });
}

// A pending Chrome connect/service lookup can outlive a reboot. Bound the
// operation and invalidate it before a replacement can touch the shared GATT.
async function openBluetooth(
  id: ConnectionId,
  initial: BluetoothDevice | undefined,
  deviceId: string | undefined,
  refresh: boolean,
  pollOnly: boolean,
) {
  cancelOpen(id);
  const controller = new AbortController();
  const { signal } = controller;
  opening.set(id, controller);
  const recovery = bleWindows.get(id);
  const record = recovery?.record;
  const watching = new AbortController();
  signal.addEventListener("abort", () => watching.abort(), { once: true });
  let device = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        try {
          device?.gatt?.disconnect();
        } catch {}
        reject(Error("Bluetooth connection timeout"));
      },
      { once: true },
    );
  });
  const attempt = async () => {
    if (!device || refresh) {
      const api = navigator.bluetooth as Navigator["bluetooth"] & {
        getDevices?: () => Promise<BluetoothDevice[]>;
      };
      // Do not lose the entire opening budget to an optional permission lookup.
      let fallback: ReturnType<typeof setTimeout> | undefined;
      const known = await Promise.race([
        api.getDevices?.().catch(() => undefined),
        new Promise<undefined>((resolve) => {
          fallback = setTimeout(() => resolve(undefined), 1200);
        }),
      ]).finally(() => clearTimeout(fallback));
      signal.throwIfAborted();
      const permitted = known?.find((d) => d.id === deviceId);
      record?.(permitted ? "device-listed" : known ? "device-missing" : "list-unavailable");
      device = permitted ?? initial;
      if (recovery)
        recovery.cachedOnly = !!device && !api.getDevices && !device.watchAdvertisements;
      if (device && refresh) {
        if (recovery?.watch?.device === device) {
          // Some adapters reject the watch while still connected. Retry
          // once after the disconnect, without creating a second live watch.
          const watch = recovery.watch;
          if (
            (await watch.seen) === "watch-failed" &&
            !watch.controller.signal.aborted &&
            recovery.attempts === 1
          ) {
            signal.throwIfAborted();
            watch.seen = waitForAdvertisement(
              device,
              watch.controller.signal,
              20000,
              record,
              recovery.retryAt - REBOOT_RETRY_MS + IGNORE_EARLY_BEACONS_MS,
            );
            await watch.seen;
          }
        } else {
          const firstReboot = recovery?.retryAt && recovery.attempts === 1;
          await waitForAdvertisement(device, watching.signal, firstReboot ? 25000 : 2500, record);
        }
      }
    }
    signal.throwIfAborted();
    if (!device) throw Error("Bluetooth device not available. Re-select the device.");
    record?.("gatt-connecting");
    const transport = await TransportWebBluetooth.createFromDevice(
      device,
      signal,
      pollOnly,
      record
        ? () => {
            if (recovery) {
              recovery.cachedOnly = false;
              recovery.rangeMisses = 0;
            }
            record("gatt-connected");
          }
        : undefined,
    );
    signal.throwIfAborted();
    return { device, transport };
  };
  try {
    // Once the boot delay has elapsed leave room for multiple independent
    // opens. Each failed open is aborted before the next one is scheduled.
    const afterBoot = recovery?.retryAt && Date.now() >= recovery.retryAt;
    timer = setTimeout(() => controller.abort(), record ? (afterBoot ? 10000 : 32000) : 15000);
    return await Promise.race([attempt(), aborted]);
  } catch (e) {
    if (!signal.aborted) controller.abort();
    if (opening.get(id) !== controller) return;
    throw e;
  } finally {
    clearTimeout(timer);
    watching.abort();
    if (opening.get(id) === controller) opening.delete(id);
  }
}

function clearConnectionReconnect(id: ConnectionId): void {
  const timer = connectionReconnectTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    connectionReconnectTimers.delete(id);
  }
  backgroundReconnects.delete(id);
}

// A USB reboot may replace the SerialPort object. Keep identity and the
// absolute deadline across all enumeration, open and config attempts.
const serialWindows = new Map<
  ConnectionId,
  {
    node?: number;
    rejected: WeakSet<SerialPort>;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const serialClosing = new WeakMap<SerialPort, Promise<void>>();

function beginSerialWindow(id: ConnectionId, until: number) {
  if (serialWindows.has(id)) return;
  const state = useDeviceStore.getState();
  const saved = state.getSavedConnections().find((c) => c.id === id);
  const node = saved?.meshDeviceId ? state.getDevice(saved.meshDeviceId)?.myNodeNum : undefined;
  const timer = setTimeout(
    () => {
      resetConnectionReconnect(id);
      stopConnectionTasks(id);
      transports.delete(id);
      const store = useDeviceStore.getState();
      const conn = store.getSavedConnections().find((c) => c.id === id);
      if (!conn) return;
      const device = conn.meshDeviceId ? store.getDevice(conn.meshDeviceId) : undefined;
      device?.setStatus(Types.DeviceStatusEnum.DeviceDisconnected);
      device?.setConnectionPhase("disconnected");
      if (store.getActiveConnectionId() === id) store.setActiveConnectionId(null);
      store.updateSavedConnection(id, { status: "error", error: getReconnectTimeoutMessage(conn) });
    },
    Math.max(0, until - Date.now()),
  );
  serialWindows.set(id, { node, timer, rejected: new WeakSet() });
}

function resetConnectionReconnect(id: ConnectionId): void {
  clearTimeout(serialWindows.get(id)?.timer);
  serialWindows.delete(id);
  clearTimeout(bleWindows.get(id)?.timer);
  bleWindows.get(id)?.watch?.controller.abort();
  bleWindows.delete(id);
  cancelOpen(id);
  clearConnectionReconnect(id);
  connectionReconnectAttempts.delete(id);
  connectionReconnectStartedAt.delete(id);
}

function getNextConnectionReconnectDelay(id: ConnectionId): number {
  if (serialWindows.has(id)) return 2000;
  const recovery = bleWindows.get(id);
  if (recovery?.record) {
    // Without a scan API, opening GATT while the radio is still rebooting
    // can strand the browser's pending connection. Allow the board to boot
    // before using the granted peripheral. A live write never reaches here.
    if (recovery.retryAt && !recovery.attempts && !bluetoothPickers.has(id)) {
      if (!recovery.watch && !navigator.bluetooth?.getDevices) {
        recovery.record("boot-wait");
        return Math.max(0, recovery.retryAt - Date.now());
      }
      return 250;
    }
    if (recovery.cachedOnly && !recovery.rangeMisses && recovery.attempts === 1) return 750;
    return Math.max(
      recovery.retryAt - Date.now(),
      recovery.rangeMisses ? 8000 : CONNECTION_RECONNECT_INITIAL_DELAY_MS,
    );
  }
  const attempt = connectionReconnectAttempts.get(id) ?? 0;
  connectionReconnectAttempts.set(id, attempt + 1);

  const backoffDelay = Math.min(
    CONNECTION_RECONNECT_INITIAL_DELAY_MS * 2 ** attempt,
    CONNECTION_RECONNECT_MAX_DELAY_MS,
  );
  const jitter = Math.floor(Math.random() * CONNECTION_RECONNECT_JITTER_MS);

  return backoffDelay + jitter;
}

function startConnectionReconnectWindow(id: ConnectionId): void {
  if (!connectionReconnectStartedAt.has(id)) {
    connectionReconnectStartedAt.set(id, Date.now());
  }
}

function hasConnectionReconnectTimedOut(
  id: ConnectionId,
  connection: Connection | undefined,
): boolean {
  if (!connection || isExpectedReconnectActive(connection)) {
    return false;
  }

  const startedAt = connectionReconnectStartedAt.get(id);
  return Boolean(startedAt && Date.now() - startedAt >= CONNECTION_RECONNECT_TIMEOUT_MS);
}

function getReconnectTimeoutMessage(connection: Connection | undefined): string {
  if (connection?.type === "bluetooth") {
    return "Automatic Bluetooth reconnect timed out. Move closer to the device or re-select it.";
  }

  return "Automatic reconnect timed out.";
}

function isPromptRequiredReconnectError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  return /bluetooth device not available|serial port not available|notfounderror/i.test(message);
}

function removeBluetoothDisconnectListener(id: ConnectionId): void {
  const registered = bluetoothDisconnectListeners.get(id);
  if (!registered) {
    return;
  }

  registered.device.removeEventListener("gattserverdisconnected", registered.listener);
  bluetoothDisconnectListeners.delete(id);
}

function setBluetoothDisconnectListener(
  id: ConnectionId,
  device: BluetoothDevice,
  listener: EventListener,
): void {
  removeBluetoothDisconnectListener(id);
  device.addEventListener("gattserverdisconnected", listener);
  bluetoothDisconnectListeners.set(id, { device, listener });
}

function stopHeartbeat(id: ConnectionId): void {
  const heartbeatId = heartbeats.get(id);
  if (!heartbeatId) {
    return;
  }

  clearInterval(heartbeatId);
  heartbeats.delete(id);
  console.log(`[useConnections] Heartbeat stopped for connection ${id}`);
}

function replaceHeartbeat(id: ConnectionId, heartbeatId: ReturnType<typeof setInterval>): void {
  stopHeartbeat(id);
  heartbeats.set(id, heartbeatId);
}

export function useConnections() {
  const connections = useDeviceStore((s) => s.savedConnections);

  const addSavedConnection = useDeviceStore((s) => s.addSavedConnection);
  const updateSavedConnection = useDeviceStore((s) => s.updateSavedConnection);
  const removeSavedConnectionFromStore = useDeviceStore((s) => s.removeSavedConnection);

  // DeviceStore methods
  const setActiveConnectionId = useDeviceStore((s) => s.setActiveConnectionId);

  const { addDevice } = useDeviceStore();
  const { addNodeDB } = useNodeDBStore();
  const { addMessageStore } = useMessageStore();
  const { setSelectedDevice } = useAppStore();
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId);
  const connectRef = useRef<((id: ConnectionId, opts?: ConnectOptions) => Promise<boolean>) | null>(
    null,
  );

  const directRetryRef = useRef<(id: ConnectionId) => Promise<boolean>>(async () => false);
  const updateStatus = useCallback(
    (id: ConnectionId, status: ConnectionStatus, error?: string) => {
      const updates: Partial<Connection> = {
        status,
        error: error || undefined,
        ...(status === "configured" ? { lastConnectedAt: Date.now() } : {}),
        ...(status === "configured"
          ? {
              expectedReconnectUntil: undefined,
              expectedReconnectReason: undefined,
            }
          : {}),
      };
      if (status === "configured") {
        resetConnectionReconnect(id);
      }
      updateSavedConnection(id, updates);
    },
    [updateSavedConnection],
  );

  const removeConnection = useCallback(
    async (id: ConnectionId) => {
      userDisconnects.add(id);
      resetConnectionReconnect(id);
      removeBluetoothDisconnectListener(id);

      const conn = useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === id);

      stopConnectionTasks(id);

      // Get device and MeshDevice from Device.connection
      if (conn?.meshDeviceId) {
        const { getDevice, removeDevice } = useDeviceStore.getState();
        const device = getDevice(conn.meshDeviceId);

        if (device?.connection) {
          // Disconnect MeshDevice
          try {
            await device.connection.disconnect();
          } catch {}
        }

        // Close transport if it's BT or Serial
        const transport = transports.get(id);
        if (transport) {
          const bt = transport as BluetoothDevice;
          if (bt.gatt?.connected) {
            try {
              bt.gatt.disconnect();
            } catch {}
          }

          if (conn.type === "serial") await serialClosing.get(transport as SerialPort);

          transports.delete(id);
        }

        // Clean up orphaned Device
        try {
          removeDevice(conn.meshDeviceId);
        } catch {}
      }

      staleBluetooth.delete(id);
      removeSavedConnectionFromStore(id);
      userDisconnects.delete(id);
    },
    [removeSavedConnectionFromStore],
  );

  const setDefaultConnection = useCallback(
    (id: ConnectionId) => {
      for (const connection of connections) {
        if (connection.id === id) {
          updateSavedConnection(connection.id, {
            isDefault: !connection.isDefault,
          });
        }
      }
    },
    [connections, updateSavedConnection],
  );

  const markConnectionLost = useCallback(
    (id: ConnectionId, error = BLUETOOTH_RECONNECT_MESSAGE) => {
      bleWindows.get(id)?.record?.("disconnected");
      removeBluetoothDisconnectListener(id);
      stopConnectionTasks(id);
      const state = useDeviceStore.getState();
      const conn = state.getSavedConnections().find((c) => c.id === id);
      const shouldReconnect = shouldAutoReconnect(conn);

      if (conn?.meshDeviceId) {
        const device = state.getDevice(conn.meshDeviceId);
        device?.setStatus(Types.DeviceStatusEnum.DeviceDisconnected);
        device?.setConnectionPhase("disconnected");
        void device?.connection?.disconnect().catch(() => {
          // The underlying GATT server may already be gone; cleanup is best-effort here.
        });
      }

      if (state.getActiveConnectionId() === id) {
        setActiveConnectionId(null);
      }

      updateSavedConnection(id, {
        status: shouldReconnect ? "reconnecting" : "error",
        error,
      });
    },
    [setActiveConnectionId, updateSavedConnection],
  );

  const scheduleConnectionReconnect = useCallback(
    (id: ConnectionId) => {
      if (userDisconnects.has(id) || connectionReconnectTimers.has(id)) {
        return;
      }

      startConnectionReconnectWindow(id);
      const saved = useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === id);
      if (saved?.type === "serial" && saved.expectedReconnectUntil)
        beginSerialWindow(id, saved.expectedReconnectUntil);
      if (saved?.type === "bluetooth") {
        beginBleWindow(
          id,
          saved.expectedReconnectUntil ?? Date.now() + CONNECTION_RECONNECT_TIMEOUT_MS,
        );
      }

      const queueReconnect = () => {
        // Both connect() and its caller can request a retry for the same failure.
        if (connectionReconnectTimers.has(id) || userDisconnects.has(id)) return;
        const reconnectDelay = getNextConnectionReconnectDelay(id);
        const timer = setTimeout(() => {
          connectionReconnectTimers.delete(id);

          if (userDisconnects.has(id)) {
            return;
          }

          const conn = useDeviceStore
            .getState()
            .getSavedConnections()
            .find((c) => c.id === id);
          if (!conn || !shouldAutoReconnect(conn)) {
            return;
          }

          if (hasConnectionReconnectTimedOut(id, conn)) {
            resetConnectionReconnect(id);
            updateSavedConnection(id, {
              status: "error",
              error: getReconnectTimeoutMessage(conn),
            });
            return;
          }

          const linkedDevice = conn.meshDeviceId
            ? useDeviceStore.getState().getDevice(conn.meshDeviceId)
            : undefined;
          const isRuntimeConnected =
            linkedDevice?.connectionPhase === "configured" &&
            linkedDevice.status !== Types.DeviceStatusEnum.DeviceDisconnected;
          if (isRuntimeConnected) {
            return;
          }

          if (backgroundReconnects.has(id) || bluetoothPickers.has(id)) {
            queueReconnect();
            return;
          }

          // connect() is the sole owner of retries. Its rejection path may
          // require a user gesture or have already exhausted the deadline.
          backgroundReconnects.add(id);
          void connectRef
            .current?.(id, { allowPrompt: false, background: true, reconnect: true })
            .finally(() => backgroundReconnects.delete(id));
        }, reconnectDelay);

        connectionReconnectTimers.set(id, timer);
      };

      queueReconnect();
    },
    [connectRef, updateSavedConnection],
  );

  const handleBluetoothGattDisconnect = useCallback(
    (id: ConnectionId) => {
      removeBluetoothDisconnectListener(id);

      if (userDisconnects.has(id)) {
        return;
      }

      const currentConnection = useDeviceStore
        .getState()
        .getSavedConnections()
        .find((connection) => connection.id === id);
      const linkedDevice = currentConnection?.meshDeviceId
        ? useDeviceStore.getState().getDevice(currentConnection.meshDeviceId)
        : undefined;
      const hasConfiguredRuntime =
        currentConnection?.status === "configured" ||
        linkedDevice?.connectionPhase === "configured";

      // A second disconnect may arrive during the new GATT handshake, before
      // configComplete. Keep the retry window open across that failure.
      if (
        !currentConnection ||
        (!hasConfiguredRuntime &&
          currentConnection.status !== "reconnecting" &&
          !isExpectedReconnectActive(currentConnection)) ||
        !shouldAutoReconnect(currentConnection)
      ) {
        updateSavedConnection(id, {
          status: "error",
          error: CONNECTION_LOST_MESSAGE,
        });
        resetConnectionReconnect(id);
        return;
      }

      markConnectionLost(id, getConnectionLostMessage(currentConnection));
      scheduleConnectionReconnect(id);
    },
    [markConnectionLost, scheduleConnectionReconnect, updateSavedConnection],
  );

  const setupMeshDevice = useCallback(
    (
      id: ConnectionId,
      transport:
        | Awaited<ReturnType<typeof TransportHTTP.create>>
        | Awaited<ReturnType<typeof TransportTCPBridge.create>>
        | Awaited<ReturnType<typeof TransportNativeBle.createFromDeviceId>>
        | Awaited<ReturnType<typeof TransportWebBluetooth.createFromDevice>>
        | Awaited<ReturnType<typeof TransportWebSerial.createFromPort>>,
      btDevice?: BluetoothDevice,
      serialPort?: SerialPort,
      autoReconnectDuringSetup = false,
    ): number => {
      stopConnectionTasks(id);

      // Reuse existing meshDeviceId if available to prevent duplicate nodeDBs,
      // but only if the corresponding nodeDB still exists. Otherwise, generate a new ID.
      const conn = useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === id);
      let deviceId = conn?.meshDeviceId;
      if (deviceId && !useNodeDBStore.getState().getNodeDB(deviceId)) {
        deviceId = undefined;
      }
      deviceId = deviceId ?? randId();
      const linkedDeviceId = deviceId;

      const device = addDevice(deviceId);
      const nodeDB = addNodeDB(deviceId);
      const messageStore = addMessageStore(deviceId);
      const discovery = btDevice ? bleWindows.get(id)?.record : undefined;
      const serialRecovery = serialPort ? serialWindows.get(id) : undefined;
      const nativeBle = conn?.type === "bluetooth" && !btDevice;
      const localDiscovery = (serialRecovery || nativeBle) && useScan.getState().waiting?.id === id;
      const meshDevice = new MeshDevice(
        transport,
        discovery || localDiscovery ? ONLY_CONFIG : deviceId,
      );
      const getCurrentRuntimeState = () => {
        const state = useDeviceStore.getState();
        const currentConnection = state
          .getSavedConnections()
          .find((connection) => connection.id === id);
        const currentDevice = state.getDevice(linkedDeviceId);

        return { currentConnection, currentDevice };
      };
      let retired = false;
      const isCurrent = () =>
        !retired && useDeviceStore.getState().getDevice(linkedDeviceId)?.connection === meshDevice;
      const isCurrentRuntimeConfigured = () => {
        const { currentConnection, currentDevice } = getCurrentRuntimeState();

        return (
          currentConnection?.status === "configured" ||
          currentDevice?.connectionPhase === "configured"
        );
      };
      const shouldReconnectAfterRuntimeDisconnect = (currentConnection: Connection) =>
        shouldAutoReconnect(currentConnection) &&
        !userDisconnects.has(id) &&
        (autoReconnectDuringSetup || isCurrentRuntimeConfigured());
      const handleRuntimeDisconnect = () => {
        if (!isCurrent() || userDisconnects.has(id)) return;
        // A drop during RX can precede the scan loop's next 500 ms tick.
        // Arm recovery now, only for the active multi-preset session.
        if (serialPort && useScan.getState().phase === "listen" && isCurrentRuntimeConfigured()) {
          const self = useDeviceStore.getState().getDevice(linkedDeviceId)?.myNodeNum;
          if (self && pending(self)) markExpectedDeviceReconnect(id, 0, DISCOVERY_RECONNECT_MS);
        }
        const currentConnection = useDeviceStore
          .getState()
          .getSavedConnections()
          .find((connection) => connection.id === id);

        if (!currentConnection) return;

        const shouldReconnect = shouldReconnectAfterRuntimeDisconnect(currentConnection);
        if (!shouldReconnect && !isCurrentRuntimeConfigured()) {
          if (serialPort) stopConnectionTasks(id);
          device.setConnectionPhase("disconnected");
          updateStatus(id, "error", CONNECTION_LOST_MESSAGE);
          resetConnectionReconnect(id);
          return;
        }

        markConnectionLost(id, getConnectionLostMessage(currentConnection));
        if (shouldReconnect) {
          scheduleConnectionReconnect(id);
        }
      };
      const handleHeartbeatFailure = (error: unknown, label: string) => {
        const currentConnection = useDeviceStore
          .getState()
          .getSavedConnections()
          .find((connection) => connection.id === id);

        if (!currentConnection || userDisconnects.has(id) || !isCurrent()) {
          return;
        }

        const shouldReconnect = shouldReconnectAfterRuntimeDisconnect(currentConnection);
        if (!shouldReconnect && !isCurrentRuntimeConfigured()) {
          if (serialPort) stopConnectionTasks(id);
          const message = error instanceof Error ? error.message : CONNECTION_LOST_MESSAGE;
          device.setConnectionPhase("disconnected");
          updateStatus(id, "error", message);
          resetConnectionReconnect(id);
          console.warn(`[useConnections] ${label}:`, error);
          return;
        }

        markConnectionLost(id, getConnectionLostMessage(currentConnection));
        if (shouldReconnect) {
          scheduleConnectionReconnect(id);
        }
        console.warn(`[useConnections] ${label}:`, error);
      };

      setSelectedDevice(deviceId);
      device.addConnection(meshDevice); // This stores meshDevice in Device.connection
      observeRadio(
        meshDevice,
        btDevice
          ? (until, reboot, record) => {
              const retryAt = reboot ? Date.now() + REBOOT_RETRY_MS : 0;
              beginBleWindow(id, until, retryAt, record);
              if (!reboot) return;
              // Arm before commit, while Chromium still has the connected
              // device. Discard pre-reboot beacons. Keep this listener alive
              // across GATT failures and stop it on success, exit or timeout.
              const window = bleWindows.get(id);
              if (window && typeof btDevice.watchAdvertisements === "function" && !window.watch) {
                const controller = new AbortController();
                const seen = waitForAdvertisement(
                  btDevice,
                  controller.signal,
                  25000,
                  record,
                  Date.now() + IGNORE_EARLY_BEACONS_MS,
                );
                window.watch = { device: btDevice, controller, seen };
              }
              // The firmware disables BLE and waits 7s before reboot. Chromium
              // sometimes misses the disconnect edge. Retire that old link too.
              const fallback = setTimeout(() => {
                if (!isCurrent() || userDisconnects.has(id)) return;
                markConnectionLost(id, EXPECTED_RECONNECT_MESSAGE);
                scheduleConnectionReconnect(id);
              }, 9000);
              return () => {
                clearTimeout(fallback);
                window?.watch?.controller.abort();
                // Successful same-link readback: retire the reboot watchdog
                // without disconnecting the live transport.
                if (isCurrent() && bleWindows.get(id) === window) resetConnectionReconnect(id);
              };
            }
          : undefined,
        typeof btDevice?.watchAdvertisements === "function",
        btDevice ? () => directRetryRef.current(id) : undefined,
        serialPort ? handleRuntimeDisconnect : undefined,
      );
      // VID/PID identify a model, not an individual radio. Reject a swapped
      // board before its myInfo can replace the selected node in the store.
      let serialNode: number | undefined;
      const stopIdentity = serialRecovery?.node
        ? meshDevice.events.onMyNodeInfo.subscribe((info) => {
            serialNode = info.myNodeNum;
            if (serialNode !== serialRecovery.node) {
              if (serialPort) serialRecovery.rejected.add(serialPort);
              handleRuntimeDisconnect();
            }
          })
        : undefined;
      subscribeAll(device, meshDevice, messageStore, nodeDB, isCurrent);

      // Store transport locally for cleanup (BT/Serial only)
      const transportHandle = btDevice ?? serialPort;
      if (transportHandle) {
        transports.set(id, transportHandle);
      }

      // Set active connection and link device bidirectionally
      const isReconnectAttempt = conn?.status === "reconnecting";
      setActiveConnectionId(id);
      device.setConnectionId(id);
      device.setConnectionPhase("configuring");
      updateStatus(id, isReconnectAttempt ? "reconnecting" : "configuring");

      // Android paces every GATT read. A full NodeDB can take minutes even
      // on a healthy link. Bound idle time and keep an absolute ceiling for
      // repeated frames. Existing reconnect windows still expire independently.
      const configDeadline = Date.now() + BLE_CONFIG_MAX_MS;
      let configTimer: ReturnType<typeof setTimeout> | undefined;
      const armConfigTimer = () => {
        clearTimeout(configTimer);
        configTimer = setTimeout(
          () => {
            if (!isCurrent() || isCurrentRuntimeConfigured() || userDisconnects.has(id)) return;
            const { currentConnection } = getCurrentRuntimeState();
            if (!currentConnection || currentConnection.status === "error") return;
            discovery?.("config-stalled");
            const retry = shouldAutoReconnect(currentConnection);
            const message = isExpectedReconnectActive(currentConnection)
              ? EXPECTED_RECONNECT_MESSAGE
              : serialPort
                ? "USB configuration timed out."
                : i18next.t("connections:bleConfigTimeout", "Bluetooth configuration timed out.");
            markConnectionLost(id, message);
            if (retry) scheduleConnectionReconnect(id);
            else resetConnectionReconnect(id);
          },
          discovery || serialRecovery || localDiscovery
            ? DISCOVERY_CONFIG_IDLE_MS
            : Math.min(BLE_CONFIG_IDLE_MS, Math.max(0, configDeadline - Date.now())),
        );
      };
      const monitorConfig = btDevice || serialPort || nativeBle;
      if (monitorConfig) armConfigTimer();
      // Mesh traffic and heartbeats do not prove configuration progress.
      let firstFrame = true;
      let configFinished = false;
      const stopProgress = monitorConfig
        ? meshDevice.events.onFromRadio.subscribe(({ payloadVariant }) => {
            switch (payloadVariant.case) {
              case "myInfo":
              case "metadata":
              case "channel":
              case "config":
              case "moduleConfig":
              case "nodeInfo":
              case "fileInfo":
                if (firstFrame) discovery?.("config-started");
                firstFrame = false;
                armConfigTimer();
            }
          })
        : undefined;

      // Listen for config complete event (with nonce/ID)
      const unsubConfigComplete = meshDevice.events.onConfigComplete.subscribe(
        (configCompleteId) => {
          if (!isCurrent() || configCompleteId !== meshDevice.configId || configFinished) return;
          // Duplicate completion events cannot cancel the next reboot window.
          configFinished = true;
          if (
            (serialRecovery?.node && serialNode !== serialRecovery.node) ||
            (localDiscovery && !hasRadioSnapshot(meshDevice))
          ) {
            handleRuntimeDisconnect();
            return;
          }
          if (discovery && !hasRadioSnapshot(meshDevice)) {
            discovery("config-incomplete");
            handleRuntimeDisconnect();
            return;
          }
          stopProgress?.();
          clearTimeout(configTimer);
          discovery?.("configured");
          if (btDevice && conn?.type === "bluetooth") {
            const previous = conn.deviceName;
            const name = btDevice.name || previous;
            const automaticName =
              !conn.name || conn.name === previous || conn.name === "BT: " + previous;
            updateSavedConnection(id, {
              deviceId: btDevice.id,
              deviceName: name,
              ...(automaticName && name ? { name: "BT: " + name } : {}),
            });
          }
          console.log(`[useConnections] Configuration complete with ID: ${configCompleteId}`);
          device.setConnectionPhase("configured");
          updateStatus(id, "configured");

          // Switch from fast config heartbeat to slow maintenance heartbeat
          console.log(`[useConnections] Switching to maintenance heartbeat (5 min interval)`);
          replaceHeartbeat(
            id,
            setInterval(() => {
              meshDevice.heartbeat().catch((error) => {
                handleHeartbeatFailure(error, "Heartbeat failed");
              });
            }, HEARTBEAT_INTERVAL_MS),
          );
        },
      );
      const unsubDeviceStatus = meshDevice.events.onDeviceStatus.subscribe((status) => {
        if (status === Types.DeviceStatusEnum.DeviceDisconnected) {
          handleRuntimeDisconnect();
        }
      });
      connectionSubscriptions.set(id, () => {
        retired = true;
        stopIdentity?.();
        if (serialPort)
          serialClosing.set(
            serialPort,
            transport.disconnect().catch(() => {}),
          );
        if (btDevice || nativeBle) void Promise.resolve(transport.disconnect()).catch(() => {});
        clearTimeout(configTimer);
        stopProgress?.();
        unsubConfigComplete();
        unsubDeviceStatus();
      });

      window.setTimeout(() => {
        const currentConnection = useDeviceStore
          .getState()
          .getSavedConnections()
          .find((connection) => connection.id === id);
        if (
          !isCurrent() ||
          !currentConnection ||
          (currentConnection.status !== "configuring" &&
            currentConnection.status !== "reconnecting")
        ) {
          return;
        }

        console.log("[useConnections] Starting configuration");

        meshDevice
          .configure()
          .then(() => {
            if (!isCurrent() || userDisconnects.has(id) || isCurrentRuntimeConfigured()) {
              console.log(
                "[useConnections] Configuration request settled after config complete; keeping maintenance heartbeat",
              );
              return;
            }

            console.log(
              "[useConnections] Configuration request settled, starting config heartbeat",
            );
            // Send initial heartbeat after configure completes
            meshDevice
              .heartbeat()
              .then(() => {
                if (!isCurrent() || userDisconnects.has(id) || isCurrentRuntimeConfigured()) {
                  return;
                }

                // Start fast heartbeat after first successful heartbeat
                replaceHeartbeat(
                  id,
                  setInterval(() => {
                    meshDevice.heartbeat().catch((error) => {
                      handleHeartbeatFailure(error, "Config heartbeat failed");
                    });
                  }, CONFIG_HEARTBEAT_INTERVAL_MS),
                );
                console.log(
                  `[useConnections] Heartbeat started for connection ${id} (5s interval during config)`,
                );
              })
              .catch((error) => {
                handleHeartbeatFailure(error, "Initial heartbeat failed");
              });
          })
          .catch((error) => {
            if (!isCurrent()) return;
            const currentConnection = useDeviceStore
              .getState()
              .getSavedConnections()
              .find((connection) => connection.id === id);
            if (
              currentConnection &&
              autoReconnectDuringSetup &&
              shouldAutoReconnect(currentConnection) &&
              !userDisconnects.has(id)
            ) {
              handleRuntimeDisconnect();
              return;
            }

            console.error(`[useConnections] Failed to configure:`, error);
            if (serialPort) stopConnectionTasks(id);
            device.setConnectionPhase("disconnected");
            updateStatus(id, "error", error.message);
          });
      }, 0);

      updateSavedConnection(id, { meshDeviceId: deviceId });
      return deviceId;
    },
    [
      addDevice,
      addNodeDB,
      addMessageStore,
      setSelectedDevice,
      setActiveConnectionId,
      markConnectionLost,
      scheduleConnectionReconnect,
      updateSavedConnection,
      updateStatus,
    ],
  );

  const connect = useCallback(
    async (id: ConnectionId, opts?: ConnectOptions) => {
      const conn = useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === id);
      if (!conn) {
        return false;
      }
      const linkedDevice = conn.meshDeviceId
        ? useDeviceStore.getState().getDevice(conn.meshDeviceId)
        : undefined;
      const isRuntimeConnected =
        linkedDevice?.connectionPhase === "configured" &&
        linkedDevice.status !== Types.DeviceStatusEnum.DeviceDisconnected;
      if ((conn.status === "configured" || conn.status === "connected") && isRuntimeConnected) {
        return true;
      }

      userDisconnects.delete(id);
      if (!opts?.background) {
        resetConnectionReconnect(id);
        if (opts?.discoveryPicker)
          updateSavedConnection(id, {
            expectedReconnectUntil: undefined,
            expectedReconnectReason: undefined,
          });
      }
      const serialWindow = serialWindows.get(id);
      const bleWindow = bleWindows.get(id);
      const nextStatus: ConnectionStatus =
        opts?.reconnect || opts?.background || conn.status === "error"
          ? "reconnecting"
          : "connecting";
      linkedDevice?.setConnectionPhase("connecting");
      updateStatus(id, nextStatus);
      try {
        if (conn.type === "http") {
          const ok = await testHttpReachable(conn.url);
          if (!ok) {
            const url = new URL(conn.url);
            const isHTTPS = url.protocol === "https:";
            const message = isHTTPS
              ? `Cannot reach HTTPS endpoint. If using a self-signed certificate, open ${conn.url} in a new tab, accept the certificate warning, then try connecting again.`
              : "HTTP endpoint not reachable (may be blocked by CORS)";
            throw new Error(message);
          }

          const url = new URL(conn.url);
          const isTLS = url.protocol === "https:";
          const transport = await TransportHTTP.create(url.host, isTLS);
          setupMeshDevice(id, transport, undefined, undefined, opts?.background);
          clearConnectionReconnect(id);
          // Status will be set to "configured" by onConfigComplete event
          return true;
        }

        if (conn.type === "tcp") {
          const transport = await TransportTCPBridge.create(conn.host, conn.port);
          setupMeshDevice(id, transport, undefined, undefined, opts?.background);
          clearConnectionReconnect(id);
          return true;
        }

        if (conn.type === "bluetooth") {
          const shouldUseNativeBle =
            conn.transport === "native" || (isNativeBleAvailable() && !("bluetooth" in navigator));

          if (shouldUseNativeBle) {
            let nativeDeviceId = conn.deviceId;
            let nativeDeviceName = conn.deviceName;

            const promptForNativeDevice = async () => {
              const selected = await requestNativeBleDevice();
              nativeDeviceId = selected.id;
              nativeDeviceName = selected.name;
              updateSavedConnection(id, {
                transport: "native",
                deviceId: nativeDeviceId,
                deviceName: nativeDeviceName,
                gattServiceUUID: TransportNativeBle.ServiceUuid,
              });
            };

            if (!nativeDeviceId && opts?.allowPrompt) {
              await promptForNativeDevice();
            }

            if (!nativeDeviceId) {
              throw new Error("Native Bluetooth device not available. Re-select the device.");
            }

            let transport: Awaited<ReturnType<typeof TransportNativeBle.createFromDeviceId>>;
            try {
              transport = await TransportNativeBle.createFromDeviceId(nativeDeviceId);
            } catch (error) {
              if (!opts?.allowPrompt) {
                throw error;
              }
              await promptForNativeDevice();
              if (!nativeDeviceId) {
                throw error;
              }
              transport = await TransportNativeBle.createFromDeviceId(nativeDeviceId);
            }

            if (userDisconnects.has(id) || bleWindow !== bleWindows.get(id)) {
              await transport.disconnect();
              return false;
            }
            setupMeshDevice(id, transport, undefined, undefined, opts?.background);
            clearConnectionReconnect(id);
            return true;
          }

          if (!("bluetooth" in navigator)) {
            throw new Error("Web Bluetooth not supported");
          }
          let cached = transports.get(id) as BluetoothDevice | undefined;
          const stale = staleBluetooth.has(id);
          const prompt =
            opts?.allowPrompt &&
            (opts.discoveryPicker || stale || conn.status === "error" || !cached);
          if (prompt) {
            const service = conn.gattServiceUUID || TransportWebBluetooth.ServiceUuid;
            cached = opts.discoveryPicker
              ? await chooseBluetooth(service)
              : await navigator.bluetooth.requestDevice({ filters: [{ services: [service] }] });
            if (conn.deviceId && cached.id !== conn.deviceId)
              throw Error("Select the same Bluetooth device.");
          }
          if (userDisconnects.has(id)) return false;
          const recovery = bleWindows.get(id);
          const record = recovery?.record;
          if (recovery && record) recovery.attempts = (recovery.attempts ?? 0) + 1;
          const fallback = !!record && !opts?.reselected && (recovery?.attempts ?? 0) > 1;
          record?.(fallback ? "open-polling" : "open");
          const refresh = (stale || !!record) && !prompt && !opts?.reselected;
          const opened = await openBluetooth(id, cached, conn.deviceId, refresh, fallback);
          if (!opened || userDisconnects.has(id)) return false;
          if (recovery) recovery.rangeMisses = 0;
          record?.("gatt-ready");
          const { device: bleDevice, transport } = opened;
          staleBluetooth.delete(id);
          setupMeshDevice(id, transport, bleDevice, undefined, opts?.background);
          setBluetoothDisconnectListener(id, bleDevice, () => handleBluetoothGattDisconnect(id));
          clearConnectionReconnect(id);

          // Status will be set to "configured" by onConfigComplete event
          return true;
        }

        if (conn.type === "serial") {
          if (!("serial" in navigator)) {
            throw new Error("Web Serial not supported");
          }
          const obsolete = () =>
            userDisconnects.has(id) ||
            serialWindow !== serialWindows.get(id) ||
            !useDeviceStore
              .getState()
              .getSavedConnections()
              .some((c) => c.id === id);
          const previous = transports.get(id) as SerialPort | undefined;
          const ports = await navigator.serial.getPorts();
          if (obsolete()) return false;
          const matches = ports.filter((candidate) => {
            if (candidate.connected === false || serialWindow?.rejected.has(candidate))
              return false;
            const info = candidate.getInfo();
            return (
              conn.usbVendorId != null &&
              conn.usbProductId != null &&
              info.usbVendorId === conn.usbVendorId &&
              info.usbProductId === conn.usbProductId
            );
          });
          // Never guess between identical boards or prompt during a reboot.
          let port =
            previous && matches.includes(previous)
              ? previous
              : matches.length === 1
                ? matches[0]
                : undefined;
          if (!port && opts?.allowPrompt && !opts.background) {
            port = await navigator.serial.requestPort({});
          }
          if (!port) throw new Error("Serial port not available. Re-select the port.");
          await serialClosing.get(port);
          if (obsolete()) return false;
          const transport = await TransportWebSerial.createFromPort(port);
          if (obsolete()) {
            await transport.disconnect();
            return false;
          }
          setupMeshDevice(id, transport, undefined, port, opts?.background);
          clearConnectionReconnect(id);
          // Status will be set to "configured" by onConfigComplete event
          return true;
        }
      } catch (err: unknown) {
        if (
          userDisconnects.has(id) ||
          (conn.type === "bluetooth" &&
            conn.transport === "native" &&
            bleWindow !== bleWindows.get(id)) ||
          (conn.type === "serial" && serialWindow !== serialWindows.get(id))
        )
          return false;
        const outOfRange =
          conn.type === "bluetooth" &&
          conn.transport !== "native" &&
          /no longer in range|out of range/i.test(String(err));
        const recovery = bleWindows.get(id);
        if (recovery?.record)
          recovery.rangeMisses = outOfRange ? (recovery.rangeMisses ?? 0) + 1 : 0;
        recovery?.record?.(
          outOfRange
            ? "out-of-range"
            : String(err).includes("Bluetooth connection timeout")
              ? "open-timeout"
              : "open-failed",
        );
        // Chrome may report a stale GATT instance as a generic NetworkError.
        // Look up the same authorized ID again on the next background attempt.
        if (
          outOfRange ||
          String(err).includes("Bluetooth connection timeout") ||
          (opts?.background &&
            conn.type === "bluetooth" &&
            conn.transport !== "native" &&
            !recovery?.record)
        )
          staleBluetooth.add(id);
        const isExpectedReconnect = isExpectedReconnectActive(conn);
        const message =
          opts?.background && isExpectedReconnect
            ? EXPECTED_RECONNECT_MESSAGE
            : opts?.background && conn.type === "bluetooth"
              ? BLUETOOTH_RECONNECT_MESSAGE
              : err instanceof Error
                ? err.message
                : String(err);
        const currentConnection =
          useDeviceStore
            .getState()
            .getSavedConnections()
            .find((connection) => connection.id === id) ?? conn;
        const reconnectTimedOut = hasConnectionReconnectTimedOut(id, currentConnection);
        const needsPrompt =
          !outOfRange &&
          !bleWindows.has(id) &&
          !serialWindow &&
          isPromptRequiredReconnectError(err);
        const canContinueAutomaticReconnect =
          Boolean(opts?.background) || isExpectedReconnectActive(currentConnection);
        const shouldReconnect =
          canContinueAutomaticReconnect &&
          shouldAutoReconnect(currentConnection) &&
          !userDisconnects.has(id) &&
          !reconnectTimedOut &&
          !needsPrompt;
        updateStatus(
          id,
          shouldReconnect ? "reconnecting" : "error",
          reconnectTimedOut ? getReconnectTimeoutMessage(currentConnection) : message,
        );
        if (shouldReconnect) {
          scheduleConnectionReconnect(id);
        } else {
          resetConnectionReconnect(id);
        }
        return false;
      }
      return false;
    },
    [
      handleBluetoothGattDisconnect,
      scheduleConnectionReconnect,
      setupMeshDevice,
      updateSavedConnection,
      updateStatus,
    ],
  );
  connectRef.current = connect;

  // Only a user gesture can reopen Chrome's chooser. Never silently replace
  // the Bluetooth device underneath an in-progress preset change.
  const canRetryBluetooth = (id: ConnectionId) => {
    const { waiting, paused } = useScan.getState();
    return !!(paused && waiting?.id === id && waiting.record && stalledRadios.has(waiting.record));
  };
  const reselectBluetooth = async (
    id: ConnectionId,
    direct = false,
    signal?: AbortSignal,
    onPickerClosed?: () => void,
  ) => {
    const current = () =>
      useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === id);
    const before = current();
    const request = useScan.getState().waiting;
    if (before?.type !== "bluetooth" || !before.deviceId || before.transport === "native")
      return false;
    if (before.status === "configured" || bluetoothPickers.has(id) || signal?.aborted) return false;
    const record = request?.id === id ? request.record : undefined;
    let selected: BluetoothDevice;
    if (direct) {
      const cached = record && stalledRadios.get(record);
      if (!cached || !canRetryBluetooth(id)) return false;
      selected = cached;
    } else {
      bluetoothPickers.add(id);
      try {
        // The native chooser must not compete with an open, watch or
        // configuration task. Take ownership before calling requestDevice,
        // still in the user gesture. The scan waits for a verified selection.
        const window = bleWindows.get(id);
        if (record && window?.record === record) {
          if (opening.has(id)) record("open-interrupted");
          removeBluetoothDisconnectListener(id);
          resetConnectionReconnect(id);
          stopConnectionTasks(id);
          updateStatus(id, "error", "Waiting for Bluetooth selection.");
        }
        record?.("picker-requested");
        selected = await chooseBluetooth(
          before.gattServiceUUID || TransportWebBluetooth.ServiceUuid,
          signal,
        );
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        record?.(
          signal?.aborted
            ? "picker-dismissed"
            : name === "TimeoutError"
              ? "picker-timeout"
              : name === "AbortError" || name === "NotFoundError"
                ? "picker-cancelled"
                : name === "SecurityError" || name === "NotAllowedError"
                  ? "picker-blocked"
                  : "picker-failed",
        );
        throw error;
      } finally {
        bluetoothPickers.delete(id);
        onPickerClosed?.();
      }
    }
    if (signal?.aborted) return false;
    if (selected.id !== before.deviceId) {
      record?.("picker-mismatch");
      return false;
    }
    const conn = current();
    if (
      conn?.type !== "bluetooth" ||
      conn.deviceId !== selected.id ||
      userDisconnects.has(id) ||
      conn.status === "configured"
    )
      return false;
    const { waiting, paused } = useScan.getState();
    if (request?.record !== waiting?.record) return false;
    if (paused && waiting?.id === id && waiting.record) {
      // The chooser may have been open when the automatic window elapsed.
      // Start a fresh bounded handshake without resending the preset.
      resetConnectionReconnect(id);
      stalledRadios.delete(waiting.record);
      const until = Date.now() + (direct ? DIRECT_RETRY_MS : DISCOVERY_RECONNECT_MS);
      updateSavedConnection(id, {
        expectedReconnectUntil: until,
        expectedReconnectReason: "device-reboot",
      });
      beginBleWindow(id, until, 0, waiting.record);
      paused(until);
    } else if (
      !isExpectedReconnectActive(conn) ||
      conn.expectedReconnectUntil !== before.expectedReconnectUntil
    )
      return false;
    // A very fast selection can resolve before the scan's next 500 ms tick.
    // In that case keep the original deadline and re-arm its cleared timer.
    if (!paused && record && conn.expectedReconnectUntil) {
      resetConnectionReconnect(id);
      beginBleWindow(id, conn.expectedReconnectUntil, 0, record);
    }
    bleWindows.get(id)?.record?.(direct ? "cached-retry" : "manual");
    // A user-selected peripheral takes priority over a stalled automatic open.
    cancelOpen(id);
    removeBluetoothDisconnectListener(id);
    stopConnectionTasks(id);
    transports.set(id, selected);
    staleBluetooth.delete(id);
    clearConnectionReconnect(id);
    backgroundReconnects.add(id);
    try {
      return await connect(id, { background: true, reconnect: true, reselected: true });
    } finally {
      backgroundReconnects.delete(id);
    }
  };

  // This path accepts only the exact handle held at the reboot timeout.
  // Never invoke requestDevice() without a user gesture.
  directRetryRef.current = (id) => reselectBluetooth(id, true);

  const disconnect = useCallback(
    async (id: ConnectionId) => {
      const conn = connections.find((c) => c.id === id);
      if (!conn) {
        return;
      }
      userDisconnects.add(id);
      resetConnectionReconnect(id);
      removeBluetoothDisconnectListener(id);

      try {
        stopConnectionTasks(id);

        // Get device and meshDevice from Device.connection
        if (conn.meshDeviceId) {
          const { getDevice } = useDeviceStore.getState();
          const device = getDevice(conn.meshDeviceId);

          if (device?.connection) {
            // Disconnect MeshDevice
            try {
              await device.connection.disconnect();
            } catch {
              // Ignore errors
            }
          }

          // Close transport connections
          const transport = transports.get(id);
          if (transport) {
            if (conn.type === "bluetooth") {
              const dev = transport as BluetoothDevice;
              if (dev.gatt?.connected) {
                dev.gatt.disconnect();
              }
            }
            if (conn.type === "serial") await serialClosing.get(transport as SerialPort);
          }

          // Clear the device's connectionId link
          if (device) {
            device.setConnectionId(null);
            device.setConnectionPhase("disconnected");
            device.setStatus(Types.DeviceStatusEnum.DeviceDisconnected);
          }
        }
      } finally {
        updateSavedConnection(id, {
          status: "disconnected",
          error: undefined,
          expectedReconnectUntil: undefined,
          expectedReconnectReason: undefined,
        });
      }
    },
    [connections, updateSavedConnection],
  );

  const addConnection = useCallback(
    (input: NewConnection, btDevice?: BluetoothDevice) => {
      const conn = createConnectionFromInput(input);
      addSavedConnection(conn);
      if (btDevice && conn.type === "bluetooth") {
        transports.set(conn.id, btDevice);
      }
      return conn;
    },
    [addSavedConnection],
  );

  const addConnectionAndConnect = useCallback(
    async (input: NewConnection, btDevice?: BluetoothDevice) => {
      const conn = addConnection(input, btDevice);
      await connect(conn.id, { allowPrompt: true });
      // Get updated connection from store after connect
      if (conn.id) {
        return conn;
      }
    },
    [addConnection, connect],
  );

  const refreshStatuses = useCallback(async () => {
    // Check reachability/availability without auto-connecting
    // HTTP: test endpoint reachability
    // TCP: test the local WebSocket bridge to the Meshtastic TCP port
    // Bluetooth/Serial: check permission grants

    // HTTP connections: test reachability if not already connected/configured
    const httpChecks = connections
      .filter(
        (c): c is Connection & { type: "http"; url: string } =>
          c.type === "http" &&
          c.status !== "connected" &&
          c.status !== "configured" &&
          c.status !== "connecting" &&
          c.status !== "reconnecting" &&
          c.status !== "configuring",
      )
      .map(async (c) => {
        const ok = await testHttpReachable(c.url);
        updateSavedConnection(c.id, {
          status: ok ? "online" : "error",
        });
      });

    const tcpChecks = connections
      .filter(
        (c): c is Connection & { type: "tcp"; host: string; port: number } =>
          c.type === "tcp" &&
          c.status !== "connected" &&
          c.status !== "configured" &&
          c.status !== "connecting" &&
          c.status !== "reconnecting" &&
          c.status !== "configuring",
      )
      .map(async (c) => {
        const ok = await testTcpReachable(c.host, c.port);
        updateSavedConnection(c.id, {
          status: ok ? "online" : "error",
        });
      });

    // Bluetooth connections: check permission grants
    const btChecks = connections
      .filter(
        (c): c is Connection & { type: "bluetooth"; deviceId?: string } =>
          c.type === "bluetooth" &&
          c.status !== "connected" &&
          c.status !== "configured" &&
          c.status !== "connecting" &&
          c.status !== "reconnecting" &&
          c.status !== "configuring" &&
          c.status !== "error",
      )
      .map(async (c) => {
        const shouldUseNativeBle =
          c.transport === "native" || (isNativeBleAvailable() && !("bluetooth" in navigator));

        if (shouldUseNativeBle) {
          const hasPermission = await hasNativeBleDevicePermission(c.deviceId);
          updateSavedConnection(c.id, {
            status: hasPermission ? "online" : "disconnected",
          });
          return;
        }

        if (!("bluetooth" in navigator)) {
          updateSavedConnection(c.id, { status: "disconnected" });
          return;
        }
        try {
          const known = await (
            navigator.bluetooth as Navigator["bluetooth"] & {
              getDevices?: () => Promise<BluetoothDevice[]>;
            }
          ).getDevices?.();
          const hasPermission = known?.some((d: BluetoothDevice) => d.id === c.deviceId);
          updateSavedConnection(c.id, {
            status: hasPermission ? "online" : "disconnected",
          });
        } catch {
          // getDevices not supported or failed
          updateSavedConnection(c.id, { status: "disconnected" });
        }
      });

    // Serial connections: check permission grants
    const serialChecks = connections
      .filter(
        (
          c,
        ): c is Connection & {
          type: "serial";
          usbVendorId?: number;
          usbProductId?: number;
        } =>
          c.type === "serial" &&
          c.status !== "connected" &&
          c.status !== "configured" &&
          c.status !== "connecting" &&
          c.status !== "reconnecting" &&
          c.status !== "configuring",
      )
      .map(async (c) => {
        if (!("serial" in navigator)) {
          return;
        }
        try {
          const ports: SerialPort[] = await (
            navigator as Navigator & {
              serial: { getPorts: () => Promise<SerialPort[]> };
            }
          ).serial.getPorts();
          const hasPermission = ports.some((p: SerialPort) => {
            const info =
              (
                p as SerialPort & {
                  getInfo?: () => {
                    usbVendorId?: number;
                    usbProductId?: number;
                  };
                }
              ).getInfo?.() ?? {};
            return info.usbVendorId === c.usbVendorId && info.usbProductId === c.usbProductId;
          });
          updateSavedConnection(c.id, {
            status: hasPermission ? "online" : "disconnected",
          });
        } catch {
          // getPorts failed
          updateSavedConnection(c.id, { status: "disconnected" });
        }
      });

    await Promise.all([...httpChecks, ...tcpChecks, ...btChecks, ...serialChecks]);
  }, [connections, updateSavedConnection]);

  const syncConnectionStatuses = useCallback(() => {
    // Find which connection corresponds to the currently selected device
    const activeConnection = connections.find((c) => c.meshDeviceId === selectedDeviceId);

    // Update all connection statuses
    connections.forEach((conn) => {
      const shouldBeConnected = activeConnection?.id === conn.id;
      const isConnectedState =
        conn.status === "connected" ||
        conn.status === "configured" ||
        conn.status === "connecting" ||
        conn.status === "reconnecting" ||
        conn.status === "configuring";

      // Update status if it doesn't match reality
      if (!shouldBeConnected && isConnectedState) {
        updateSavedConnection(conn.id, { status: "disconnected" });
      }
      // Don't force status to "connected" if shouldBeConnected - let the connection flow set the proper status
    });
  }, [connections, selectedDeviceId, updateSavedConnection]);

  return {
    connections,
    addConnection,
    addConnectionAndConnect,
    reselectBluetooth,
    canRetryBluetooth,
    connect,
    disconnect,
    removeConnection,
    setDefaultConnection,
    refreshStatuses,
    syncConnectionStatuses,
  };
}
