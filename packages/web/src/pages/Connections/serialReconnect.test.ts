import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { Preset, pending, scan, scanOptions, useScan } from "@app/darkmesh/discovery/scan";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MeshDevice, Protobuf } from "@meshtastic/core";
import { useDeviceStore } from "@core/stores";
import { markExpectedDeviceReconnect } from "@core/utils/rebootReconnect";
import { useConnections } from "./useConnections";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it.each([
  "discovery",
  "legacy discovery",
  "missing reply",
  "unexpected reboot",
  "TX repair",
  "drop during RX",
  "timeout",
  "wrong node",
  "silent port",
  "ambiguous",
  "late open",
  "same port",
])("recovers Web Serial across USB re-enumeration (%s)", async (mode) => {
  vi.useFakeTimers();
  const ids = { usbVendorId: 0x239a, usbProductId: 0x4405 };
  let lora = create(Protobuf.Config.Config_LoRaConfigSchema, {
    usePreset: true,
    region: 3,
    channelNum: 1,
    txEnabled: true,
    modemPreset: Preset.MEDIUM_FAST,
  });
  const original = lora;
  const writes: (typeof lora)[] = [];
  let reads = 0;
  const legacy = mode === "legacy discovery";
  const serial = Object.assign(new EventTarget(), {
    requestPort: vi.fn(),
    getPorts: vi.fn(async () => ports),
  });
  vi.stubGlobal("navigator", { ...navigator, serial });
  let releaseOpen: (() => void) | undefined;
  let delayOpen = false;
  const makePort = () => {
    let rx: ReadableStreamDefaultController<Uint8Array>;
    const send = (payloadVariant: Protobuf.Mesh.FromRadio["payloadVariant"]) => {
      const bytes = toBinary(
        Protobuf.Mesh.FromRadioSchema,
        create(Protobuf.Mesh.FromRadioSchema, { payloadVariant }),
      );
      rx.enqueue(new Uint8Array([0x94, 0xc3, bytes.length >> 8, bytes.length & 255, ...bytes]));
    };
    return {
      getInfo: () => ids,
      connected: true,
      readable: null as ReadableStream<Uint8Array> | null,
      writable: null as WritableStream<Uint8Array> | null,
      open: vi.fn(
        async function (
          this: SerialPort & {
            readable: ReadableStream<Uint8Array>;
            writable: WritableStream<Uint8Array>;
          },
        ) {
          if (delayOpen)
            await new Promise<void>((resolve) => {
              releaseOpen = resolve;
            });
          this.readable = new ReadableStream({
            start(controller) {
              rx = controller;
            },
          });
          this.writable = new WritableStream({
            write(bytes) {
              const req = fromBinary(Protobuf.Mesh.ToRadioSchema, bytes.slice(4)).payloadVariant;
              if (req.case === "packet" && req.value.payloadVariant.case === "decoded") {
                const data = req.value.payloadVariant.value;
                if (data.portnum !== Protobuf.Portnums.PortNum.ADMIN_APP) return;
                expect(req.value.to).toBe(node);
                const admin = fromBinary(
                  Protobuf.Admin.AdminMessageSchema,
                  data.payload,
                ).payloadVariant;
                if (admin.case === "setConfig" && admin.value.payloadVariant.case === "lora") {
                  lora = admin.value.payloadVariant.value;
                  writes.push(lora);
                  if (mode === "TX repair" && writes.length === 2)
                    lora = { ...lora, txEnabled: false };
                  if (mode === "unexpected reboot" && writes.length === 1) setTimeout(reboot, 200);
                  return;
                }
                expect(admin.case).toBe("getConfigRequest");
                if (++reads === 1 && mode === "missing reply") return;
                const payload = toBinary(
                  Protobuf.Admin.AdminMessageSchema,
                  create(Protobuf.Admin.AdminMessageSchema, {
                    payloadVariant: {
                      case: "getConfigResponse",
                      value: { payloadVariant: { case: "lora", value: lora } },
                    },
                  }),
                );
                send({
                  case: "packet",
                  value: create(Protobuf.Mesh.MeshPacketSchema, {
                    from: node,
                    to: node,
                    id: 1000 + reads,
                    payloadVariant: {
                      case: "decoded",
                      value: { portnum: data.portnum, requestId: req.value.id, payload },
                    },
                  }),
                });
                return;
              }
              if (req.case !== "wantConfigId") return;
              if (silent) {
                silent = false;
                return;
              }
              send({
                case: "myInfo",
                value: create(Protobuf.Mesh.MyNodeInfoSchema, { myNodeNum: node }),
              });
              send({
                case: "metadata",
                value: create(Protobuf.Mesh.DeviceMetadataSchema, {
                  firmwareVersion: legacy ? "2.7.26" : "2.8.3.65961e2",
                }),
              });
              send({
                case: "channel",
                value: create(Protobuf.Channel.ChannelSchema, {
                  index: 0,
                  role: 1,
                  settings: { name: "", psk: new Uint8Array([1]) },
                }),
              });
              send({
                case: "config",
                value: create(Protobuf.Config.ConfigSchema, {
                  payloadVariant: { case: "lora", value: lora },
                }),
              });
              send({ case: "configCompleteId", value: req.value });
            },
          });
        },
      ),
      close: vi.fn(
        async function (this: {
          readable: ReadableStream | null;
          writable: WritableStream | null;
        }) {
          locks.push(!!this.readable?.locked || !!this.writable?.locked);
          this.readable = null;
          this.writable = null;
        },
      ),
    };
  };
  let silent = false;
  let node = 42;
  const locks: boolean[] = [];
  const first = makePort();
  let ports = [first];
  const reboot = () => {
    const [old] = ports;
    ports = [];
    old!.connected = false;
    serial.dispatchEvent(Object.defineProperty(new Event("disconnect"), "target", { value: old }));
    setTimeout(() => {
      ports = [makePort()];
    }, 3500);
  };
  vi.spyOn(MeshDevice.prototype, "heartbeat").mockResolvedValue(1);
  vi.spyOn(MeshDevice.prototype, "setConfig").mockImplementation(async (config) => {
    if (config.payloadVariant.case !== "lora") throw Error("Unexpected config");
    lora = config.payloadVariant.value;
    return 1;
  });
  const commits = vi
    .spyOn(MeshDevice.prototype, "commitEditSettings")
    .mockImplementation(async () => {
      reboot();
      return 1;
    });
  const { result } = renderHook(() => useConnections());
  await act(async () => {
    const conn = result.current.addConnection({ type: "serial", name: "USB", ...ids });
    const saved = () =>
      useDeviceStore
        .getState()
        .getSavedConnections()
        .find((c) => c.id === conn.id)!;
    const device = () => useDeviceStore.getState().getDevice(saved().meshDeviceId!)!;
    expect(await result.current.connect(conn.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(saved().status).toBe("configured");
    if (mode === "drop during RX") {
      const job = scan(device(), [Preset.LONG_FAST], 120);
      await vi.advanceTimersByTimeAsync(15000);
      expect(useScan.getState().phase).toBe("listen");
      reboot();
      await vi.advanceTimersByTimeAsync(110000);
      expect(useScan.getState().phase).toBe("listen");
      await vi.advanceTimersByTimeAsync(20000);
      await job;
      expect(useScan.getState().error).toBe("");
      expect(useScan.getState().latest?.restore?.verified).toBe(true);
      expect(commits).not.toHaveBeenCalled();
      expect(writes).toHaveLength(2);
    } else if (
      legacy ||
      ["discovery", "missing reply", "unexpected reboot", "TX repair"].includes(mode)
    ) {
      const targets = legacy || mode === "discovery" ? scanOptions(device()) : [Preset.LONG_FAST];
      expect(targets).toHaveLength(legacy ? 7 : mode === "discovery" ? 11 : 1);
      const job = scan(device(), targets, 120);
      await vi.advanceTimersByTimeAsync(1500000);
      await job;
      expect(useScan.getState().error).toBe("");
      expect(useScan.getState().latest?.results).toHaveLength(targets.length);
      expect(useScan.getState().latest?.restore?.verified).toBe(true);
      expect(pending(42)).toBe(false);
      expect(lora).toEqual(original);
      expect(commits).toHaveBeenCalledTimes(legacy ? 8 : 0);
      if (!legacy) {
        expect(writes).toHaveLength(targets.length + (mode === "TX repair" ? 2 : 1));
        expect(
          writes.slice(0, targets.length).every((w) => !w.txEnabled && w.channelNum === 0),
        ).toBe(true);
        expect(writes.at(-1)).toEqual(original);
        if (mode === "discovery") expect(reads).toBe(13);
      }
    } else {
      markExpectedDeviceReconnect(conn.id);
      reboot();
      await vi.advanceTimersByTimeAsync(3600);
      const latePort = ports[0]!;
      if (mode === "late open") delayOpen = true;
      if (mode === "same port") {
        first.connected = true;
        ports = [first];
      }
      if (mode === "silent port") silent = true;
      if (mode === "wrong node") node = 999;
      if (mode === "timeout") ports = [];
      if (mode === "ambiguous") ports.push(makePort());
      await vi.advanceTimersByTimeAsync(61000);
      if (mode !== "silent port" && mode !== "same port") {
        expect(saved().status).toBe("error");
        expect(device().myNodeNum).toBe(42);
        if (mode === "ambiguous") for (const p of ports) expect(p.open).not.toHaveBeenCalled();
        delayOpen = false;
        node = 42;
        ports = [makePort()];
        expect(await result.current.connect(conn.id, { allowPrompt: true })).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        if (mode === "late open") {
          const link = device().connection;
          releaseOpen!();
          await vi.advanceTimersByTimeAsync(500);
          expect(latePort.close).toHaveBeenCalledOnce();
          expect(device().connection).toBe(link);
        }
      }
    }
    expect(saved().status).toBe("configured");
    expect(saved().expectedReconnectUntil).toBeUndefined();
    expect(serial.requestPort).not.toHaveBeenCalled();
    expect(first.open).toHaveBeenCalledTimes(
      mode === "same port" || mode === "missing reply" ? 2 : 1,
    );
    expect(first.close).toHaveBeenCalledTimes(mode === "discovery" || mode === "TX repair" ? 0 : 1);
    expect(locks).not.toContain(true);
    await result.current.removeConnection(conn.id);
  });
});
