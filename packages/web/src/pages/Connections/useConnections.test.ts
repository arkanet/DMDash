import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MeshDevice, Types } from "@meshtastic/core";
import { TransportWebBluetooth } from "@meshtastic/transport-web-bluetooth";
import { useDeviceStore } from "@core/stores";
import { markExpectedDeviceReconnect } from "@core/utils/rebootReconnect";
import { useConnections } from "./useConnections";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("retries a BLE reboot across duplicate disconnects, incomplete configuration and late packets", async () => {
  vi.useFakeTimers();
  const bt = Object.assign(new EventTarget(), {
    id: "paired",
    name: "Meshtastic_test",
  }) as BluetoothDevice;
  const requestDevice = vi.fn().mockResolvedValueOnce({ id: "other" }).mockResolvedValue(bt);
  vi.stubGlobal("navigator", { ...navigator, bluetooth: { requestDevice } });
  const open = vi.spyOn(TransportWebBluetooth, "createFromDevice").mockImplementation(
    async () =>
      ({
        fromDevice: new ReadableStream(),
        toDevice: new WritableStream(),
        disconnect: vi.fn(),
      }) as unknown as TransportWebBluetooth,
  );
  vi.spyOn(MeshDevice.prototype, "configure").mockResolvedValue(1);
  vi.spyOn(MeshDevice.prototype, "heartbeat").mockResolvedValue(1);
  const { result } = renderHook(() => useConnections());
  await act(async () => {
    const conn = result.current.addConnection(
      { type: "bluetooth", name: "BT: old", deviceName: "old", deviceId: bt.id },
      bt,
    );
    const saved = () =>
      useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === conn.id)!;
    const link = () => useDeviceStore.getState().getDevice(saved().meshDeviceId!)!.connection!;
    const configured = (m: MeshDevice) => {
      m.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceConfigured);
      m.events.onConfigComplete.dispatch(m.configId);
    };
    expect(await result.current.connect(conn.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const first = link();
    configured(first);
    expect(saved()).toMatchObject({ status: "configured", name: "BT: Meshtastic_test" });
    markExpectedDeviceReconnect(conn.id, 0, 180000);
    first.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceDisconnected);
    bt.dispatchEvent(new Event("gattserverdisconnected"));
    await vi.advanceTimersByTimeAsync(3400);
    expect(open).toHaveBeenCalledTimes(2);
    const failed = link();
    bt.dispatchEvent(new Event("gattserverdisconnected"));
    expect(await result.current.reselectBluetooth(conn.id)).toBe(false);
    expect(open).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5900);
    expect(open).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(45000);
    expect(saved().status).toBe("reconnecting");
    expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    configured(link());
    failed.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceDisconnected);
    await vi.advanceTimersByTimeAsync(60000);
    expect(open).toHaveBeenCalledTimes(4);
    expect(saved().status).toBe("configured");
    expect(saved().expectedReconnectUntil).toBeUndefined();
    expect(useDeviceStore.getState().getDevice(saved().meshDeviceId!)!.connectionPhase).toBe(
      "configured",
    );
    await result.current.removeConnection(conn.id);
  });
});
