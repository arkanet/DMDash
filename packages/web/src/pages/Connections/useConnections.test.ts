import { create } from "@bufbuild/protobuf";
import { Preset, pending, scan, useScan } from "@app/darkmesh/discovery/scan";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MeshDevice, Types, Protobuf } from "@meshtastic/core";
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

it("rediscovers the same permitted BLE device after a range error on the second reboot", async () => {
  vi.useFakeTimers();
  const old = Object.assign(new EventTarget(), {
    id: "paired",
    name: "Meshtastic_test",
  }) as BluetoothDevice;
  const watch = vi.fn().mockResolvedValue(undefined);
  const fresh = Object.assign(new EventTarget(), {
    id: old.id,
    name: old.name,
    watchAdvertisements: watch,
  }) as unknown as BluetoothDevice;
  const getDevices = vi.fn().mockResolvedValue([{ id: "other" }, fresh]);
  const requestDevice = vi.fn();
  vi.stubGlobal("navigator", { ...navigator, bluetooth: { getDevices, requestDevice } });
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
      { type: "bluetooth", name: "My radio", deviceName: old.name, deviceId: old.id },
      old,
    );
    const saved = () =>
      useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === conn.id)!;
    const configured = () => {
      const m = useDeviceStore.getState().getDevice(saved().meshDeviceId!)!.connection!;
      m.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceConfigured);
      m.events.onConfigComplete.dispatch(m.configId);
    };
    expect(await result.current.connect(conn.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    configured();
    markExpectedDeviceReconnect(conn.id, 0, 180000);
    old.dispatchEvent(new Event("gattserverdisconnected"));
    await vi.advanceTimersByTimeAsync(3400);
    configured();
    await vi.advanceTimersByTimeAsync(300000);
    markExpectedDeviceReconnect(conn.id, 0, 180000);
    open.mockRejectedValueOnce(
      new DOMException("Bluetooth Device is no longer in range.", "NotFoundError"),
    );
    old.dispatchEvent(new Event("gattserverdisconnected"));
    await vi.advanceTimersByTimeAsync(9500);
    expect(watch).toHaveBeenCalledOnce();
    fresh.dispatchEvent(new Event("advertisementreceived"));
    await vi.advanceTimersByTimeAsync(5);
    expect(open).toHaveBeenCalledTimes(4);
    expect(open.mock.calls.at(-1)![0]).toBe(fresh);
    configured();
    expect(saved()).toMatchObject({ name: "My radio", status: "configured" });
    expect(requestDevice).not.toHaveBeenCalled();
    await result.current.removeConnection(conn.id);
  });
});

it("reopens the chooser on manual retry without reloading or accepting a different device", async () => {
  vi.useFakeTimers();
  const old = Object.assign(new EventTarget(), {
    id: "paired",
    name: "Meshtastic_test",
  }) as BluetoothDevice;
  const fresh = Object.assign(new EventTarget(), { id: old.id, name: old.name }) as BluetoothDevice;
  const requestDevice = vi.fn().mockResolvedValueOnce({ id: "unrelated" }).mockResolvedValue(fresh);
  vi.stubGlobal("navigator", { ...navigator, bluetooth: { requestDevice } });
  const open = vi
    .spyOn(TransportWebBluetooth, "createFromDevice")
    .mockRejectedValueOnce(new Error("Bluetooth Device is no longer in range."))
    .mockResolvedValue({
      fromDevice: new ReadableStream(),
      toDevice: new WritableStream(),
      disconnect: vi.fn(),
    } as unknown as TransportWebBluetooth);
  vi.spyOn(MeshDevice.prototype, "configure").mockResolvedValue(1);
  vi.spyOn(MeshDevice.prototype, "heartbeat").mockResolvedValue(1);
  const { result } = renderHook(() => useConnections());
  await act(async () => {
    const conn = result.current.addConnection(
      { type: "bluetooth", name: "Test", deviceId: old.id },
      old,
    );
    expect(await result.current.connect(conn.id, { allowPrompt: true })).toBe(false);
    expect(await result.current.connect(conn.id, { allowPrompt: true, reconnect: true })).toBe(
      false,
    );
    expect(open).toHaveBeenCalledOnce();
    expect(await result.current.connect(conn.id, { allowPrompt: true, reconnect: true })).toBe(
      true,
    );
    expect(requestDevice).toHaveBeenCalledTimes(2);
    expect(open.mock.calls.at(-1)![0]).toBe(fresh);
    await vi.advanceTimersByTimeAsync(5);
    await result.current.removeConnection(conn.id);
  });
});

it.each(["hung", "manual", "missed disconnect"])(
  "bounds real scan + connection manager across four BLE retunes (%s)",
  async (mode) => {
    vi.useFakeTimers();
    localStorage.clear();
    const gatt = { disconnect: vi.fn() };
    const bt = Object.assign(new EventTarget(), {
      id: "node",
      name: "Test",
      gatt,
    }) as unknown as BluetoothDevice;
    const requestDevice = vi.fn().mockResolvedValue(bt);
    vi.stubGlobal("navigator", { ...navigator, bluetooth: { requestDevice } });
    const makeTransport = () =>
      ({
        fromDevice: new ReadableStream(),
        toDevice: new WritableStream(),
        disconnect: vi.fn().mockResolvedValue(undefined),
      }) as unknown as TransportWebBluetooth;
    const open = vi
      .spyOn(TransportWebBluetooth, "createFromDevice")
      .mockImplementation(async () => makeTransport());
    let lora = create(Protobuf.Config.Config_LoRaConfigSchema, {
      usePreset: true,
      region: 3,
      channelNum: 1,
      txEnabled: true,
      modemPreset: Preset.MEDIUM_FAST,
      hopLimit: 4,
    });
    const writes: Protobuf.Config.Config_LoRaConfig[] = [];
    vi.spyOn(MeshDevice.prototype, "configure").mockImplementation(
      async function (this: MeshDevice) {
        this.events.onMyNodeInfo.dispatch(
          create(Protobuf.Mesh.MyNodeInfoSchema, { myNodeNum: 42 }),
        );
        this.events.onChannelPacket.dispatch(
          create(Protobuf.Channel.ChannelSchema, {
            index: 0,
            role: 1,
            settings: { name: "", psk: new Uint8Array([1]) },
          }),
        );
        this.events.onConfigPacket.dispatch(
          create(Protobuf.Config.ConfigSchema, { payloadVariant: { case: "lora", value: lora } }),
        );
        this.events.onConfigComplete.dispatch(this.configId);
        this.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceConfigured);
        return 1;
      },
    );
    vi.spyOn(MeshDevice.prototype, "heartbeat").mockResolvedValue(1);
    vi.spyOn(MeshDevice.prototype, "setConfig").mockImplementation(async (c) => {
      if (c.payloadVariant.case !== "lora") throw Error("Unexpected role write");
      lora = c.payloadVariant.value;
      writes.push(lora);
      return 1;
    });
    vi.spyOn(MeshDevice.prototype, "commitEditSettings").mockImplementation(async () => {
      if (mode !== "missed disconnect") bt.dispatchEvent(new Event("gattserverdisconnected"));
      return 1;
    });
    const { result } = renderHook(() => useConnections());
    await act(async () => {
      const conn = result.current.addConnection(
        { type: "bluetooth", name: "Test", deviceId: bt.id },
        bt,
      );
      const saved = () =>
        useDeviceStore
          .getState()
          .getSavedConnections()
          .find((c) => c.id === conn.id)!;
      const device = () => useDeviceStore.getState().getDevice(saved().meshDeviceId!)!;
      expect(await result.current.connect(conn.id)).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      let late: (transport: TransportWebBluetooth) => void = () => {};
      if (mode !== "missed disconnect")
        open.mockImplementation(
          () =>
            new Promise((resolve) => {
              late = resolve;
            }),
        );
      const targets = [Preset.LONG_FAST, Preset.MEDIUM_FAST, Preset.MEDIUM_SLOW, Preset.SHORT_SLOW];
      const task = scan(device(), targets, 120);
      await vi.advanceTimersByTimeAsync(8999);
      expect(open).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(4000);
      expect(open).toHaveBeenCalledTimes(2);
      if (mode === "hung") {
        await vi.advanceTimersByTimeAsync(47002);
        expect(saved().status).toBe("error");
        expect(pending(42)).toBe(true);
        expect(useScan.getState().phase).toBe("idle");
        const count = open.mock.calls.length;
        late(makeTransport());
        await vi.advanceTimersByTimeAsync(402000);
        expect(open).toHaveBeenCalledTimes(count);
        expect(saved().status).toBe("error");
        expect(device().connectionPhase).toBe("disconnected");
        expect(writes).toHaveLength(1);
        expect(gatt.disconnect).toHaveBeenCalled();
        open.mockImplementation(async () => makeTransport());
        expect(await result.current.connect(conn.id, { allowPrompt: true, reconnect: true })).toBe(
          true,
        );
        await vi.advanceTimersByTimeAsync(10);
        expect(saved().status).toBe("configured");
        expect(requestDevice).toHaveBeenCalledOnce();
      } else {
        if (mode === "manual") {
          open.mockImplementation(async () => makeTransport());
          expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
          late(makeTransport());
          await vi.advanceTimersByTimeAsync(1000);
          expect(useScan.getState().phase).toBe("listen");
        }
        await vi.advanceTimersByTimeAsync(550000);
        expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
        expect(writes.slice(0, 4).every((r) => !r.txEnabled && !r.channelNum)).toBe(true);
        expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([
          120, 120, 120, 120,
        ]);
        expect(pending(42)).toBe(false);
        expect(saved().status).toBe("configured");
      }
      await task;
      await result.current.removeConnection(conn.id);
      localStorage.clear();
    });
  },
);
