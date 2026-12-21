import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import {
  Preset,
  cancel,
  pending,
  scan,
  scanOptions,
  useScan,
  verifyLateRestore,
  historyKey,
  reloadDiscovery,
  savedDiscoveryReconnect,
  resumable,
} from "@app/darkmesh/discovery/scan";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MeshDevice, Types, Protobuf } from "@meshtastic/core";
import { TransportWebBluetooth } from "@meshtastic/transport-web-bluetooth";
import { useDeviceStore } from "@core/stores";
import { markExpectedDeviceReconnect } from "@core/utils/rebootReconnect";
import { TransportNativeBle } from "./TransportNativeBle";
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

it.each([
  "eleven presets",
  "live retune",
  "live TX repair",
  "absent browser APIs and two hung opens",
  "hung",
  "slow reboot",
  "advertising reboot",
  "range until reboot",
  "permanent range error",
  "resume after timeout",
  "chooser crosses timeout",
  "chooser interrupts pending open",
  "third preset direct retry",
  "third preset stuck chooser",
  "late restore picker",
  "early advertisement",
  "watch rejected while connected",
  "restore timeout TX off",
  "restore timeout TX on",
  "restore timeout expired",
  "restore timeout different profile",
  "restore timeout TX stuck",
  "manual",
  "missed disconnect",
  "stale GATT",
  "late TX off",
  "wrong reply id",
  "missing readback",
  "range error without getDevices",
  "cached peripheral lost on four presets",
  "cached peripheral recovers on third attempt",
  "permission lookup hangs",
  "slow config",
  "silent config",
  "incomplete config",
  "progressing config",
])("bounds real scan + connection manager across BLE retunes (%s)", async (mode) => {
  vi.useFakeTimers();
  localStorage.clear();
  const gatt = { disconnect: vi.fn() };
  const bt = Object.assign(new EventTarget(), {
    id: "node",
    name: "Test",
    gatt,
  }) as unknown as BluetoothDevice;
  const watches: AbortSignal[] = [];
  const rejectedWatch = mode === "watch rejected while connected";
  if (mode === "advertising reboot" || mode === "early advertisement" || rejectedWatch) {
    Object.assign(bt, {
      watchAdvertisements: async ({ signal }: { signal: AbortSignal }) => {
        watches.push(signal);
        if (rejectedWatch && watches.length % 2)
          throw new DOMException("Connected", "InvalidStateError");
        if (mode === "early advertisement")
          setTimeout(() => bt.dispatchEvent(new Event("advertisementreceived")), 500);
        setTimeout(
          () => bt.dispatchEvent(new Event("advertisementreceived")),
          rejectedWatch ? 16000 : 22000,
        );
      },
    });
  }
  const requestDevice = vi.fn().mockResolvedValue(bt);
  let currentBt = bt;
  const cachedOnly = mode === "cached peripheral lost on four presets";
  const thirdAttempt = mode === "cached peripheral recovers on third attempt";
  const thirdPreset = mode.startsWith("third preset");
  const live = mode.startsWith("live ");
  const noApi = mode === "absent browser APIs and two hung opens";
  const hungByStep = new Map<number, number>();
  let stalledOpens = 0;
  const getDevices =
    live ||
    noApi ||
    thirdPreset ||
    cachedOnly ||
    thirdAttempt ||
    mode === "range error without getDevices"
      ? undefined
      : vi.fn(async () => {
          if (mode === "permission lookup hangs") await new Promise(() => {});
          return [{ id: "another-radio" }, currentBt];
        });
  vi.stubGlobal("navigator", { ...navigator, bluetooth: { requestDevice, getDevices } });
  let lora = create(Protobuf.Config.Config_LoRaConfigSchema, {
    usePreset: true,
    region: 3,
    channelNum: 1,
    txEnabled: true,
    modemPreset: Preset.MEDIUM_FAST,
    hopLimit: 4,
  });
  const writes: Protobuf.Config.Config_LoRaConfig[] = [];
  const failed = new Set<number>();
  const nonces: number[] = [];
  // Exercise the real configuration request, wire decoder and completion nonce.
  const makeTransport = () => {
    let incoming: ReadableStreamDefaultController<Types.DeviceOutput>;
    const push = (payloadVariant: Protobuf.Mesh.FromRadio["payloadVariant"]) =>
      incoming.enqueue({
        type: "packet",
        data: toBinary(
          Protobuf.Mesh.FromRadioSchema,
          create(Protobuf.Mesh.FromRadioSchema, { payloadVariant }),
        ),
      });
    return {
      fromDevice: new ReadableStream<Types.DeviceOutput>({
        start(controller) {
          incoming = controller;
        },
      }),
      toDevice: new WritableStream<Uint8Array>({
        async write(bytes) {
          const request = fromBinary(Protobuf.Mesh.ToRadioSchema, bytes).payloadVariant;
          if (request.case === "packet") {
            const sent = request.value;
            expect(sent.to).toBe(42);
            expect(sent.payloadVariant.case).toBe("decoded");
            if (sent.payloadVariant.case !== "decoded") return;
            const admin = fromBinary(
              Protobuf.Admin.AdminMessageSchema,
              sent.payloadVariant.value.payload,
            ).payloadVariant;
            if (admin.case === "setConfig") {
              expect(sent.wantAck).toBe(false);
              expect(sent.payloadVariant.value.portnum).toBe(Protobuf.Portnums.PortNum.ADMIN_APP);
              apply(admin.value);
              return;
            }
            if (
              mode === "missing readback" ||
              (mode === "missed disconnect" && Date.now() - committed < 8500)
            )
              return;
            expect(admin).toEqual({
              case: "getConfigRequest",
              value: Protobuf.Admin.AdminMessage_ConfigType.LORA_CONFIG,
            });
            if (mode === "late TX off" && writes.length === 5) lora = { ...lora, txEnabled: false };
            const response = toBinary(
              Protobuf.Admin.AdminMessageSchema,
              create(Protobuf.Admin.AdminMessageSchema, {
                payloadVariant: {
                  case: "getConfigResponse",
                  value: { payloadVariant: { case: "lora", value: lora } },
                },
              }),
            );
            push({
              case: "packet",
              value: create(Protobuf.Mesh.MeshPacketSchema, {
                from: 42,
                to: 42,
                id: 112233,
                payloadVariant: {
                  case: "decoded",
                  value: {
                    portnum: Protobuf.Portnums.PortNum.ADMIN_APP,
                    payload: response,
                    requestId: mode === "wrong reply id" ? sent.id + 1 : sent.id,
                  },
                },
              }),
            });
            return;
          }
          if (request.case !== "wantConfigId") return;
          const nonce = request.value;
          nonces.push(nonce);
          if (writes.length === 2 || writes.length === 4) {
            if (mode === "slow config" && nonce !== 69420) {
              // A full NodeDB download takes longer than the old 20s timer.
              await new Promise((resolve) => setTimeout(resolve, 25000));
            }
            if (mode === "progressing config") {
              for (let i = 0; i < 5; i++) {
                await new Promise((resolve) => setTimeout(resolve, 4500));
                push({
                  case: "channel",
                  value: create(Protobuf.Channel.ChannelSchema, { index: i + 1 }),
                });
              }
            }
            if (
              ["silent config", "incomplete config"].includes(mode) &&
              !failed.has(writes.length)
            ) {
              failed.add(writes.length);
              if (mode === "incomplete config") push({ case: "configCompleteId", value: nonce });
              return;
            }
          }
          push({
            case: "myInfo",
            value: create(Protobuf.Mesh.MyNodeInfoSchema, { myNodeNum: 42 }),
          });
          if (mode === "eleven presets")
            push({
              case: "metadata",
              value: create(Protobuf.Mesh.DeviceMetadataSchema, { firmwareVersion: "2.8.3" }),
            });
          push({
            case: "channel",
            value: create(Protobuf.Channel.ChannelSchema, {
              index: 0,
              role: 1,
              settings: { name: "", psk: new Uint8Array([1]) },
            }),
          });
          push({
            case: "config",
            value: create(Protobuf.Config.ConfigSchema, {
              payloadVariant: { case: "lora", value: lora },
            }),
          });
          push({ case: "configCompleteId", value: nonce });
        },
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
    } as unknown as TransportWebBluetooth;
  };
  let committed = 0;
  const open = vi
    .spyOn(TransportWebBluetooth, "createFromDevice")
    .mockImplementation(async (device) => {
      if (
        mode === "chooser interrupts pending open" &&
        writes.length === 2 &&
        !requestDevice.mock.calls.length
      )
        await new Promise(() => {});
      if (noApi && writes.length > 0) {
        expect(Date.now() - committed).toBeGreaterThanOrEqual(21800);
        const n = (hungByStep.get(writes.length) ?? 0) + 1;
        hungByStep.set(writes.length, n);
        if ([2, 4, 5].includes(writes.length) && n <= 2) await new Promise(() => {});
      }
      if (thirdPreset && writes.length > 0) {
        if (writes.length < 3)
          await new Promise((resolve) => setTimeout(resolve, writes.length === 1 ? 244 : 659));
        if (writes.length === 3 && ++stalledOpens <= (mode === "third preset direct retry" ? 4 : 5))
          await new Promise(() => {});
      }
      if (thirdAttempt && writes.length && Date.now() - committed < 37000)
        throw new DOMException("Bluetooth Device is no longer in range.", "NotFoundError");
      if (cachedOnly && writes.length > requestDevice.mock.calls.length) {
        if (writes.length === 5) await new Promise(() => {});
        throw new DOMException("Bluetooth Device is no longer in range.", "NotFoundError");
      }
      if (
        mode.startsWith("restore timeout") &&
        writes.length === 5 &&
        !requestDevice.mock.calls.length
      )
        throw new DOMException("Bluetooth Device is no longer in range.", "NotFoundError");
      if (
        ["resume after timeout", "chooser crosses timeout", "late restore picker"].includes(mode) &&
        writes.length === (mode === "late restore picker" ? 5 : 2) &&
        !requestDevice.mock.calls.length
      )
        throw new DOMException("Bluetooth Device is no longer in range.", "NotFoundError");
      if (writes.length) {
        if (mode === "slow reboot") await new Promise((resolve) => setTimeout(resolve, 24500));
        if (mode === "advertising reboot" || mode === "early advertisement" || rejectedWatch) {
          expect(watches.at(-1)?.aborted).toBe(false);
          expect(Date.now() - committed).toBeGreaterThanOrEqual(rejectedWatch ? 16000 : 21800);
        }
        if (
          mode === "permanent range error" ||
          (mode === "range until reboot" &&
            [2, 5].includes(writes.length) &&
            Date.now() - committed < 21800)
        )
          throw new DOMException("Bluetooth Device is no longer in range.", "NotFoundError");
      }
      if (device !== currentBt)
        throw new DOMException("GATT server is disconnected", "NetworkError");
      if (
        mode === "range error without getDevices" &&
        [2, 4].includes(writes.length) &&
        !failed.has(writes.length)
      ) {
        failed.add(writes.length);
        throw new DOMException("Bluetooth Device is no longer in range.", "NotFoundError");
      }
      return makeTransport();
    });
  vi.spyOn(MeshDevice.prototype, "heartbeat").mockResolvedValue(1);
  const begin = vi.spyOn(MeshDevice.prototype, "setConfig");
  const commit = vi.spyOn(MeshDevice.prototype, "commitEditSettings");
  const apply = (c: Protobuf.Config.Config) => {
    if (c.payloadVariant.case !== "lora") throw Error("Unexpected role write");
    lora = c.payloadVariant.value;
    writes.push(lora);
    if (mode === "restore timeout TX stuck" && writes.length === 6)
      lora = { ...lora, txEnabled: false };
    if (live) {
      if (mode === "live TX repair" && writes.length === 5) lora = { ...lora, txEnabled: false };
      return;
    }
    committed = Date.now();
    if (mode === "early advertisement") expect(watches.length).toBe(writes.length);
    const previous = currentBt;
    if (mode === "stale GATT" && [2, 4].includes(writes.length)) {
      currentBt = Object.assign(new EventTarget(), {
        id: bt.id,
        name: bt.name,
        gatt,
      }) as unknown as BluetoothDevice;
    }
    if (mode !== "missed disconnect") previous.dispatchEvent(new Event("gattserverdisconnected"));
  };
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
    await vi.advanceTimersByTimeAsync(500);
    let late: (transport: TransportWebBluetooth) => void = () => {};
    if (mode === "hung" || mode === "manual")
      open.mockImplementation(
        () =>
          new Promise((resolve) => {
            late = resolve;
          }),
      );
    const targets =
      mode === "eleven presets"
        ? scanOptions(device())
        : [Preset.LONG_FAST, Preset.MEDIUM_FAST, Preset.MEDIUM_SLOW, Preset.SHORT_FAST];
    const task = scan(device(), targets, cachedOnly ? 300 : 120);
    await vi.advanceTimersByTimeAsync(249);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(open).toHaveBeenCalledTimes(
      !getDevices ||
        [
          "advertising reboot",
          "early advertisement",
          "watch rejected while connected",
          "missed disconnect",
          "permission lookup hangs",
        ].includes(mode)
        ? 1
        : 2,
    );
    await vi.advanceTimersByTimeAsync(11750);
    expect(open).toHaveBeenCalledTimes(
      !getDevices ||
        ["advertising reboot", "early advertisement", "watch rejected while connected"].includes(
          mode,
        )
        ? 1
        : 2,
    );
    if (mode === "eleven presets") {
      expect(targets).toHaveLength(11);
      await vi.advanceTimersByTimeAsync(1800000);
      expect(useScan.getState().error).toBe("");
      expect(requestDevice).not.toHaveBeenCalled();
      expect(saved().status).toBe("configured");
      expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
      expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual(
        targets.map(() => 120),
      );
      expect(useScan.getState().latest?.restore).toMatchObject({
        verified: true,
        observedTx: true,
      });
      expect(pending(42)).toBe(false);
    } else if (live || noApi) {
      await vi.advanceTimersByTimeAsync(800000);
      expect(requestDevice).not.toHaveBeenCalled();
      expect(useScan.getState().phase).toBe("idle");
      const latest = useScan.getState().latest!;
      expect(latest.results.map((r) => r.seconds)).toEqual([120, 120, 120, 120]);
      expect(latest.restore).toMatchObject({
        verified: true,
        observedTx: true,
        retried: mode === "live TX repair",
      });
      expect(writes.map((r) => r.modemPreset)).toEqual([
        ...targets,
        Preset.MEDIUM_FAST,
        ...(mode === "live TX repair" ? [Preset.MEDIUM_FAST] : []),
      ]);
      expect(writes.slice(0, 4).every((r) => !r.txEnabled && !r.channelNum)).toBe(true);
      expect(pending(42)).toBe(false);
      if (live) {
        expect(open).toHaveBeenCalledOnce();
        expect(nonces).toHaveLength(1);
        expect(latest.bluetooth?.every((t) => t.events.at(-1)?.event === "live-verified")).toBe(
          true,
        );
        expect(saved().expectedReconnectUntil).toBeUndefined();
      } else {
        expect([...hungByStep.values()]).toEqual([1, 3, 1, 3, 3]);
        expect(latest.bluetooth?.every((t) => t.events.some((e) => e.event === "boot-wait"))).toBe(
          true,
        );
      }
    } else if (mode === "chooser interrupts pending open") {
      await vi.advanceTimersByTimeAsync(136000);
      const pendingOpen = open.mock.calls.at(-1)![1]!;
      expect(pendingOpen.aborted).toBe(false);
      const controller = new AbortController();
      let lateChoice!: (device: BluetoothDevice) => void;
      requestDevice.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            expect(pendingOpen.aborted).toBe(true);
            lateChoice = resolve;
          }),
      );
      const choice = result.current.reselectBluetooth(conn.id, false, controller.signal);
      expect(requestDevice).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1000);
      expect(useScan.getState().paused).toBeDefined();
      controller.abort();
      await expect(choice).rejects.toMatchObject({ name: "AbortError" });
      const count = open.mock.calls.length;
      lateChoice(bt);
      await vi.advanceTimersByTimeAsync(10000);
      expect(open).toHaveBeenCalledTimes(count);
      expect(writes).toHaveLength(2);
      const navigate = vi.fn();
      expect(reloadDiscovery(navigate)).toBe(true);
      expect(navigate).toHaveBeenCalledOnce();
      expect(savedDiscoveryReconnect()).toEqual({ id: conn.id, self: 42 });
      const checkpoint = JSON.parse(localStorage.getItem(historyKey(42))!)[0];
      expect(checkpoint.results).toHaveLength(1);
      expect(checkpoint.bluetooth.at(-1).events.map((e: { event: string }) => e.event)).toEqual(
        expect.arrayContaining([
          "open-interrupted",
          "picker-requested",
          "paused",
          "picker-dismissed",
          "page-reload",
        ]),
      );
      cancel();
      await vi.advanceTimersByTimeAsync(1000);
      await task;
      requestDevice.mockImplementationOnce(() => new Promise(() => {}));
      const noPicker = result.current.connect(conn.id, {
        allowPrompt: true,
        discoveryPicker: true,
      });
      await vi.advanceTimersByTimeAsync(30001);
      expect(await noPicker).toBe(false);
      expect(saved().status).toBe("error");
      requestDevice.mockResolvedValueOnce({ id: "unrelated" });
      expect(
        await result.current.connect(conn.id, { allowPrompt: true, discoveryPicker: true }),
      ).toBe(false);
      expect(open).toHaveBeenCalledTimes(count);
      expect(
        await result.current.connect(conn.id, { allowPrompt: true, discoveryPicker: true }),
      ).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      const plan = resumable(device())!.plan;
      expect(plan.next).toBe(1);
      const resumed = scan(device(), [], 0, { resume: plan });
      await vi.advanceTimersByTimeAsync(480000);
      await resumed;
      expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
      expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([
        120, 120, 120, 120,
      ]);
      expect(useScan.getState().latest?.restore).toMatchObject({
        verified: true,
        observedTx: true,
      });
      expect(savedDiscoveryReconnect()).toBeUndefined();
      sessionStorage.clear();
    } else if (thirdPreset) {
      // Even if all normal opens stall, the remaining direct retry
      // starts from the saved grant without a click or an open UI.
      await vi.advanceTimersByTimeAsync(334000);
      expect(useScan.getState().step).toBe("3/4");
      expect(useScan.getState().paused).toBeUndefined();
      expect(requestDevice).not.toHaveBeenCalled();
      if (mode === "third preset stuck chooser") {
        await vi.advanceTimersByTimeAsync(15500);
        expect(useScan.getState().paused).toBeDefined();
        const events = useScan.getState().pausedSession!.bluetooth!.at(-1)!.events;
        expect(events.filter((e) => e.event === "cached-retry")).toHaveLength(1);
        expect(result.current.canRetryBluetooth(conn.id)).toBe(false);
        const count = open.mock.calls.length;
        let lateChoice!: (device: BluetoothDevice) => void;
        requestDevice.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              lateChoice = resolve;
            }),
        );
        const expired = expect(result.current.reselectBluetooth(conn.id)).rejects.toMatchObject({
          name: "TimeoutError",
        });
        expect(events.at(-1)?.event).toBe("picker-requested");
        await vi.advanceTimersByTimeAsync(30001);
        await expired;
        expect(events.at(-1)?.event).toBe("picker-timeout");
        expect(useScan.getState().paused).toBeDefined();
        const controller = new AbortController();
        requestDevice.mockImplementationOnce(() => new Promise(() => {}));
        const cancelled = result.current.reselectBluetooth(conn.id, false, controller.signal);
        controller.abort();
        await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
        expect(events.at(-1)?.event).toBe("picker-dismissed");
        lateChoice(bt);
        await vi.advanceTimersByTimeAsync(5);
        expect(open).toHaveBeenCalledTimes(count);
        expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
      }
      expect(writes).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(310000);
      expect(
        useScan.getState().latest?.bluetooth?.[2]?.events.filter((e) => e.event === "cached-retry"),
      ).toHaveLength(1);
      if (mode === "third preset direct retry") expect(requestDevice).not.toHaveBeenCalled();
      expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
      expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([
        120, 120, 120, 120,
      ]);
      expect(useScan.getState().latest?.restore).toMatchObject({
        verified: true,
        observedTx: true,
      });
      expect(pending(42)).toBe(false);
    } else if (cachedOnly) {
      // Four cached handles rejected immediately, then a stalled GATT
      // request while restoring. Do not retry the LoRa writes on selection.
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(i === 0 ? 48000 : 361000);
        expect(useScan.getState().paused).toBeDefined();
        expect(useScan.getState().step).toBe(`${i + 1}/4`);
        const events = useScan.getState().pausedSession!.bluetooth!.at(-1)!.events;
        expect(events.filter((e) => e.event === "out-of-range")).toHaveLength(5);
        expect(events.map((e) => e.event)).toEqual(
          expect.arrayContaining(["list-unavailable", "watch-unavailable", "timeout", "paused"]),
        );
        expect(events.at(-1)!.ms).toBeLessThanOrEqual(61000);
        const count = open.mock.calls.length;
        await vi.advanceTimersByTimeAsync(5000);
        expect(open).toHaveBeenCalledTimes(count);
        expect(writes).toHaveLength(i + 1);
        expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
      }
      await vi.advanceTimersByTimeAsync(376000);
      expect(useScan.getState().paused).toBeDefined();
      expect(useScan.getState().phase).toBe("restore");
      const events = useScan.getState().pausedSession!.bluetooth!.at(-1)!.events;
      expect(events.map((e) => e.event)).toEqual(
        expect.arrayContaining(["open-timeout", "timeout", "paused"]),
      );
      expect(events.at(-1)!.ms).toBeGreaterThanOrEqual(60000);
      expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
      await vi.advanceTimersByTimeAsync(4000);
      expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
      expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([
        300, 300, 300, 300,
      ]);
      expect(useScan.getState().latest?.restore).toMatchObject({
        verified: true,
        observedTx: true,
        retried: false,
      });
      expect(pending(42)).toBe(false);
    } else if (mode === "hung" || mode === "permanent range error") {
      await vi.advanceTimersByTimeAsync(mode === "hung" ? 62002 : 47002);
      expect(saved().status).toBe("error");
      expect(pending(42)).toBe(true);
      expect(useScan.getState().paused).toBeDefined();
      await vi.advanceTimersByTimeAsync(46000);
      expect(useScan.getState().latest?.bluetooth?.[0]?.events.at(-2)).toMatchObject({
        ms: mode === "hung" ? 75000 : 60000,
        event: "timeout",
      });
      expect(useScan.getState().phase).toBe("idle");
      const count = open.mock.calls.length;
      if (mode === "permanent range error") expect(count).toBe(7);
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
      await vi.advanceTimersByTimeAsync(500);
      expect(saved().status).toBe("configured");
      expect(requestDevice).toHaveBeenCalledOnce();
    } else if (
      ["resume after timeout", "chooser crosses timeout", "late restore picker"].includes(mode)
    ) {
      const restore = mode === "late restore picker";
      await vi.advanceTimersByTimeAsync(restore ? 545000 : 160000);
      const n = restore ? 5 : 2;
      expect(writes).toHaveLength(n);
      let selection: Promise<boolean> | undefined;
      let finish!: (device: BluetoothDevice) => void;
      if (mode === "chooser crosses timeout") {
        requestDevice.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
        selection = result.current.reselectBluetooth(conn.id);
      }
      await vi.advanceTimersByTimeAsync(20000);
      expect(useScan.getState().paused).toBeDefined();
      expect(useScan.getState().phase).toBe(restore ? "restore" : "tune");
      const count = open.mock.calls.length;
      await vi.advanceTimersByTimeAsync(selection ? 1000 : 5000);
      expect(open).toHaveBeenCalledTimes(count);
      if (selection) {
        finish(bt);
        expect(await selection).toBe(true);
      } else {
        requestDevice.mockResolvedValueOnce({ id: "unrelated" });
        expect(await result.current.reselectBluetooth(conn.id)).toBe(false);
        expect(useScan.getState().paused).toBeDefined();
        expect(open).toHaveBeenCalledTimes(count);
        expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
      }
      await vi.advanceTimersByTimeAsync(1000);
      expect(useScan.getState().paused).toBeUndefined();
      expect(writes).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(420000);
      const latest = useScan.getState().latest!;
      expect(latest.results.map((r) => r.seconds)).toEqual([120, 120, 120, 120]);
      expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
      expect(latest.restore).toMatchObject({ verified: true, observedTx: true });
      expect(latest.bluetooth?.[n - 1]?.events.map((e) => e.event)).toEqual(
        expect.arrayContaining([
          selection ? "picker-requested" : "timeout",
          "paused",
          "manual",
          "configured",
        ]),
      );
      expect(latest.stopped).toBe(false);
      expect(pending(42)).toBe(false);
    } else if (mode.startsWith("restore timeout")) {
      await vi.advanceTimersByTimeAsync(560000);
      expect(useScan.getState().paused).toBeDefined();
      cancel();
      await vi.advanceTimersByTimeAsync(1);
      expect(writes).toHaveLength(5);
      expect(pending(42)).toBe(true);
      const history = () => JSON.parse(localStorage.getItem(historyKey(42))!);
      expect(history()[0]).toMatchObject({
        listeningComplete: true,
        stopped: true,
        restore: { verified: false, expectedTx: true },
      });
      expect(history()[0].restore.observedTx).toBeUndefined();
      if (mode === "restore timeout expired") await vi.advanceTimersByTimeAsync(301000);
      const off = mode !== "restore timeout TX on";
      lora = { ...lora, txEnabled: !off };
      if (mode === "restore timeout different profile") lora.hopLimit = 5;
      expect(await result.current.connect(conn.id, { allowPrompt: true, reconnect: true })).toBe(
        true,
      );
      await vi.advanceTimersByTimeAsync(1000);
      const check = verifyLateRestore(device());
      await vi.advanceTimersByTimeAsync(12000);
      await check;
      const stuck = mode === "restore timeout TX stuck";
      const repair = mode === "restore timeout TX off" || stuck;
      const verified = !off || (repair && !stuck);
      expect(writes).toHaveLength(repair ? 6 : 5);
      expect(pending(42)).toBe(!verified);
      expect(history()).toHaveLength(1);
      expect(history()[0].results).toHaveLength(4);
      expect(history()[0]).toMatchObject({
        stopped: !verified,
        restore: { verified, retried: repair },
      });
      if (verified)
        expect(history()[0].restore).toMatchObject({ observedTx: true, recovery: "late" });
      if (repair) {
        expect(writes[5]).toMatchObject({
          modemPreset: Preset.MEDIUM_FAST,
          channelNum: 1,
          txEnabled: true,
        });
        await verifyLateRestore(device());
        expect(writes).toHaveLength(6);
      }
    } else {
      if (mode === "manual") {
        open.mockImplementation(async () => makeTransport());
        expect(await result.current.reselectBluetooth(conn.id)).toBe(true);
        late(makeTransport());
        await vi.advanceTimersByTimeAsync(1000);
        expect(useScan.getState().phase).toBe("listen");
      }
      await vi.advanceTimersByTimeAsync(750000);
      expect(requestDevice).toHaveBeenCalledTimes(mode === "manual" ? 1 : 0);
      expect(nonces[0]).toBe(saved().meshDeviceId);
      expect(nonces.slice(1).every((n) => n === 69420)).toBe(true);
      if (mode === "wrong reply id" || mode === "missing readback") {
        expect(useScan.getState().error).toContain("LoRa verification timeout");
        expect(pending(42)).toBe(true);
        expect(useScan.getState().restored).toBeUndefined();
        expect(useScan.getState().latest?.restore?.verified).toBe(false);
        expect(writes).toHaveLength(5);
      } else if (mode === "late TX off") {
        expect(writes).toHaveLength(6);
        expect(writes[5]).toMatchObject({
          txEnabled: true,
          modemPreset: Preset.MEDIUM_FAST,
          channelNum: 1,
        });
        expect(useScan.getState().latest?.restore).toMatchObject({
          retried: true,
          verified: true,
          observedTx: true,
        });
        expect(pending(42)).toBe(false);
      } else {
        expect(nonces).toHaveLength(["silent config", "incomplete config"].includes(mode) ? 8 : 6);
        expect(useScan.getState().error).toBe("");
        const trace = useScan.getState().latest?.bluetooth;
        expect(trace?.map((t) => t.preset)).toEqual([
          "LONG_FAST",
          "MEDIUM_FAST",
          "MEDIUM_SLOW",
          "SHORT_FAST",
          "MEDIUM_FAST",
        ]);
        expect(trace?.at(-1)?.phase).toBe("restore");
        if (mode === "advertising reboot" || mode === "early advertisement" || rejectedWatch) {
          expect(watches).toHaveLength(rejectedWatch ? 10 : 5);
          expect(watches.every((s) => s.aborted)).toBe(true);
          expect(trace?.every((t) => t.events.some((e) => e.event === "advertisement"))).toBe(true);
        }
        if (mode === "range until reboot") {
          for (const index of [1, 4]) {
            expect(trace?.[index]?.events.find((e) => e.event === "open-polling")?.ms).toBe(22000);
          }
        }
        expect(trace?.every((t) => t.events.at(-1)?.event === "configured")).toBe(true);
        expect(open.mock.calls.filter((call) => call[2])).toHaveLength(
          thirdAttempt
            ? 10
            : [
                  "silent config",
                  "incomplete config",
                  "range error without getDevices",
                  "range until reboot",
                ].includes(mode)
              ? 2
              : 0,
        );
        expect(useScan.getState().latest?.restore).toEqual({
          expectedTx: true,
          observedTx: true,
          retried: false,
          verified: true,
        });
        for (const index of [1, 3]) {
          const codes = trace?.[index]?.events.map((e) => e.event);
          if (mode === "silent config") expect(codes).toContain("config-stalled");
          if (mode === "incomplete config") expect(codes).toContain("config-incomplete");
          if (mode === "range error without getDevices") expect(codes).toContain("out-of-range");
        }
        expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
        expect(writes.slice(0, 4).every((r) => !r.txEnabled && !r.channelNum)).toBe(true);
        expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([
          120, 120, 120, 120,
        ]);
        expect(pending(42)).toBe(false);
        expect(saved().status).toBe("configured");
      }
    }
    await task;
    expect(begin).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    await result.current.removeConnection(conn.id);
    localStorage.clear();
  });
});

it.each(["slow NodeDB", "saved radio", "silent", "unrelated traffic"])(
  "Android BLE setup handles %s without assuming a reboot",
  async (mode) => {
    vi.useFakeTimers();
    const requestDevice = vi.fn();
    vi.stubGlobal("navigator", { userAgent: "Android Chrome", bluetooth: { requestDevice } });
    // Use the real Android GATT pacing, wire decoder and completion nonce.
    const writes: string[] = [];
    let nonce: number | undefined;
    let nodes = 0;
    const radio = Object.assign(new EventTarget(), { id: "android", name: "Meshtastic" });
    const data = Object.assign(new EventTarget(), {
      startNotifications: async () => {},
      writeValue: async (bytes: ArrayBuffer) => {
        const request = fromBinary(
          Protobuf.Mesh.ToRadioSchema,
          new Uint8Array(bytes),
        ).payloadVariant;
        writes.push(String(request.case));
        if (request.case === "wantConfigId") nonce = request.value;
      },
      readValue: async () => {
        if (nonce === undefined || mode === "silent") return new DataView(new ArrayBuffer(0));
        const payloadVariant: Protobuf.Mesh.FromRadio["payloadVariant"] =
          mode === "unrelated traffic"
            ? { case: "queueStatus", value: create(Protobuf.Mesh.QueueStatusSchema) }
            : nodes < 260
              ? { case: "nodeInfo", value: create(Protobuf.Mesh.NodeInfoSchema, { num: ++nodes }) }
              : { case: "configCompleteId", value: nonce };
        if (payloadVariant.case === "configCompleteId") nonce = undefined;
        const bytes = toBinary(
          Protobuf.Mesh.FromRadioSchema,
          create(Protobuf.Mesh.FromRadioSchema, { payloadVariant }),
        );
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      },
    });
    const gatt = {
      connected: true,
      device: radio,
      connect: vi.fn(async () => gatt),
      disconnect: vi.fn(() => {
        gatt.connected = false;
      }),
      getPrimaryService: async () => ({ getCharacteristic: async () => data }),
    };
    const bt = Object.assign(radio, { gatt }) as unknown as BluetoothDevice;
    requestDevice.mockResolvedValue(bt);
    const { result } = renderHook(() => useConnections());
    await act(async () => {
      const conn = result.current.addConnection(
        { type: "bluetooth", name: "Test", deviceId: bt.id },
        mode === "saved radio" ? undefined : bt,
      );
      if (mode === "saved radio") {
        useDeviceStore
          .getState()
          .updateSavedConnection(conn.id, { lastConnectedAt: Date.now() - 60000 });
      }
      const saved = () =>
        useDeviceStore
          .getState()
          .getSavedConnections()
          .find((c) => c.id === conn.id)!;
      const opening = result.current.connect(conn.id, { allowPrompt: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await opening).toBe(true);
      await vi.advanceTimersByTimeAsync(46000);
      if (mode === "slow NodeDB" || mode === "saved radio") {
        expect(nodes).toBeGreaterThan(100);
        expect(saved().status).toBe("configuring");
        await vi.advanceTimersByTimeAsync(60000);
        expect(nodes).toBe(260);
        expect(saved().status).toBe("configured");
        expect(gatt.disconnect).not.toHaveBeenCalled();
      } else {
        expect(saved().status).toBe("error");
        expect(saved().error).toMatch(/configuration/i);
        expect(saved().error).not.toMatch(/reboot|reconnecting/i);
        await vi.advanceTimersByTimeAsync(180000);
        expect(saved().error).toMatch(/configuration/i);
        expect(gatt.disconnect).toHaveBeenCalledOnce();
      }
      expect(gatt.connect).toHaveBeenCalledOnce();
      expect(requestDevice).toHaveBeenCalledTimes(mode === "saved radio" ? 1 : 0);
      expect(writes.filter((w) => w !== "heartbeat")).toEqual(["wantConfigId"]);
      await result.current.removeConnection(conn.id);
    });
  },
);

it.each(["web stale handle", "web silent", "native silent"] as const)(
  "bounds the BLE reconnect after saving settings (%s)",
  async (mode) => {
    vi.useFakeTimers();
    const old = Object.assign(new EventTarget(), { id: "test-ble" });
    const fresh = Object.assign(new EventTarget(), { id: old.id });
    const requestDevice = vi.fn();
    vi.stubGlobal("navigator", {
      ...navigator,
      bluetooth: { requestDevice, getDevices: async () => [fresh] },
    });
    const transport = () => ({
      fromDevice: new ReadableStream(),
      toDevice: new WritableStream(),
      disconnect: vi.fn().mockResolvedValue(undefined),
    });
    let reboot = false;
    const web = vi
      .spyOn(TransportWebBluetooth, "createFromDevice")
      .mockImplementation(async (device) => {
        if (reboot && mode === "web stale handle" && device !== fresh)
          throw new DOMException("GATT Server is disconnected", "NetworkError");
        return transport() as unknown as TransportWebBluetooth;
      });
    vi.spyOn(TransportNativeBle, "createFromDeviceId").mockImplementation(
      async () => transport() as unknown as TransportNativeBle,
    );
    vi.spyOn(MeshDevice.prototype, "configure").mockResolvedValue(1);
    vi.spyOn(MeshDevice.prototype, "heartbeat").mockResolvedValue(1);
    const { result } = renderHook(() => useConnections());
    await act(async () => {
      const conn = result.current.addConnection(
        {
          type: "bluetooth",
          name: "Test",
          deviceId: old.id,
          transport: mode === "native silent" ? "native" : "web",
        },
        old as BluetoothDevice,
      );
      const saved = () =>
        useDeviceStore
          .getState()
          .getSavedConnections()
          .find((c) => c.id === conn.id)!;
      const link = () => useDeviceStore.getState().getDevice(saved().meshDeviceId!)!.connection!;
      expect(await result.current.connect(conn.id)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      const first = link();
      first.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceConfigured);
      first.events.onConfigComplete.dispatch(first.configId);
      markExpectedDeviceReconnect(conn.id);
      reboot = true;
      first.events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceDisconnected);
      await vi.advanceTimersByTimeAsync(15000);
      if (mode === "web stale handle") {
        expect(web.mock.calls.at(-1)?.[0]).toBe(fresh);
        expect(link()).not.toBe(first);
        link().events.onDeviceStatus.dispatch(Types.DeviceStatusEnum.DeviceConfigured);
        link().events.onConfigComplete.dispatch(link().configId);
      }
      await vi.advanceTimersByTimeAsync(50000);
      expect(saved().status).toBe(mode === "web stale handle" ? "configured" : "error");
      expect(requestDevice).not.toHaveBeenCalled();
      await result.current.removeConnection(conn.id);
    });
  },
);
