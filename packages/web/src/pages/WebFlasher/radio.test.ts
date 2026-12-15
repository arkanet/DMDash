import { describe, expect, it, vi } from "vitest";
import { create, toBinary, fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { identify, monitor } from "./radio";
import { candidates } from "./catalog";
const { Mesh } = Protobuf;
function simulation(pioEnv = "rak4631", hwModel = 9, metadataFirst = false) {
  const sent: Protobuf.Mesh.ToRadio[] = [];
  const port = {
    open: vi.fn(async () => {
      port.readable = new ReadableStream<Uint8Array>({
        start(controller) {
          const replies = [
            { case: "myInfo", value: { myNodeNum: 42, pioEnv } },
            { case: "metadata", value: { hwModel, firmwareVersion: "2.7.26" } },
          ] as const;
          for (const payloadVariant of metadataFirst ? [...replies].reverse() : replies) {
            const data = toBinary(
              Mesh.FromRadioSchema,
              create(Mesh.FromRadioSchema, { payloadVariant }),
            );
            controller.enqueue(new Uint8Array([0x94, 0xc3, 0, data.length, ...data]));
          }
        },
      });
      port.writable = new WritableStream<Uint8Array>({
        write(b) {
          sent.push(fromBinary(Mesh.ToRadioSchema, b.slice(4)));
        },
      });
    }),
    close: vi.fn(async () => {}),
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
  };
  return { port: port as unknown as SerialPort, sent };
}
describe("USB discovery", () => {
  it("asks the local node for configuration and never enters DFU on discovery", async () => {
    const { port, sent } = simulation();
    expect(await identify(port)).toEqual({ num: 42, target: "rak4631", hw: 9, version: "2.7.26" });
    expect(sent.map((p) => p.payloadVariant.case)).toEqual(["wantConfigId"]);
    expect(port.close).toHaveBeenCalledOnce();
    expect(port.readable?.locked).toBe(false);
  });
  it("refuses DFU if the node changed", async () => {
    const { port, sent } = simulation();
    await expect(
      identify(port, { num: 77, target: "rak4631", hw: 9, version: "2.7.26" }),
    ).rejects.toThrow("Radio ID");
    expect(sent.length).toBe(1);
    expect(port.close).toHaveBeenCalledOnce();
  });
  it("addresses a confirmed DFU request only to the same local radio", async () => {
    const { port, sent } = simulation();
    await identify(port, { num: 42, target: "rak4631", hw: 9, version: "2.7.26" });
    const p = sent[1]!.payloadVariant;
    if (p.case !== "packet" || p.value.payloadVariant.case !== "decoded")
      throw Error("DFU missing");
    expect(p.value.to).toBe(42);
    expect(
      fromBinary(Protobuf.Admin.AdminMessageSchema, p.value.payloadVariant.value.payload)
        .payloadVariant,
    ).toEqual({ case: "enterDfuModeRequest", value: true });
  });
  const target = "heltec-mesh-node-t096";
  const t096 = {
    platformioTarget: target,
    hwModel: 127,
    hwModelSlug: "HELTEC_MESH_NODE_T096",
    architecture: "nrf52840",
    displayName: "Heltec Mesh Node T096",
  };
  it.each([false, true])(
    "recognizes the T096 by exact target with generic nRF52 metadata first=%s",
    async (metadataFirst) => {
      const { port, sent } = simulation(target, 36, metadataFirst);
      const radio = await identify(port);
      expect(candidates([t096], radio)).toEqual([target]);
      expect(candidates([], radio)).toEqual([target]);
      expect(radio.hw).toBe(36);
      expect(sent).toHaveLength(1);
      const changed = simulation(target, 127);
      await expect(identify(changed.port, radio)).rejects.toThrow("Radio ID");
      expect(changed.sent).toHaveLength(1);
    },
  );
  it("accepts native T096 metadata but never infers it from a generic ID or a similar name", () => {
    expect(candidates([t096], { hw: 127, target })).toEqual([target]);
    expect(candidates([t096], { hw: 36, target: "" })).toEqual([]);
    expect(candidates([t096], { hw: 36, target: target + "-tft" })).toEqual([]);
    expect(() => candidates([t096], { hw: 9, target })).toThrow("hwModel 9");
    expect(() => candidates([{ ...t096, architecture: "esp32" }], { hw: 36, target })).toThrow(
      "hwModel 36",
    );
    expect(() => candidates([{ ...t096, hwModel: 9 }], { hw: 36, target })).toThrow("hwModel 36");
  });
  it("preserves variants and leaves ambiguous model IDs for manual selection", () => {
    const hw = ["tracksenger", "tracksenger-oled"].map((platformioTarget) => ({
      platformioTarget,
      hwModel: 120,
      hwModelSlug: "TRACKSENGER",
      architecture: "esp32-s3",
      displayName: "Tracksenger",
    }));
    expect(candidates(hw, { target: "", hw: 120 })).toHaveLength(2);
    expect(candidates(hw, { target: "tracksenger-tft", hw: 120 })).toEqual(["tracksenger-tft"]);
    expect(() => candidates(hw, { target: "tracksenger", hw: 3 })).toThrow();
  });
  it.each([33, 128])("requires a target before automatically selecting reused ID %i", (hw) => {
    const list = [
      {
        hwModel: hw,
        platformioTarget: "board",
        hwModelSlug: "BOARD",
        architecture: "nrf52840",
        displayName: "Board",
      },
    ];
    expect(candidates(list, { target: "", hw })).toEqual([]);
    expect(candidates(list, { target: "board", hw })).toEqual(["board"]);
  });
});
function delayedRadio(replies: boolean) {
  let rx: ReadableStreamDefaultController<Uint8Array>;
  let count = 0;
  const port = {
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    getInfo: () => ({ usbVendorId: 0x10c4 }),
    setSignals: vi.fn(async () => {}),
    open: vi.fn(async () => {
      port.readable = new ReadableStream({
        start(c) {
          rx = c;
        },
      });
      port.writable = new WritableStream({
        write(b: Uint8Array) {
          expect(fromBinary(Mesh.ToRadioSchema, b.slice(4)).payloadVariant).toEqual({
            case: "wantConfigId",
            value: 69420,
          });
          if (++count !== 2 || !replies) return;
          rx.enqueue(
            new Uint8Array([0x94, 0x33, 0x94, 0xc3, 255, 255, 0x94, 0xc3, 0, 1, 255, 0x94]),
          );
          const frames = [];
          for (const payloadVariant of [
            { case: "myInfo", value: { myNodeNum: 42, pioEnv: "heltec-v4" } },
            { case: "metadata", value: { hwModel: 110, firmwareVersion: "2.7.26" } },
          ] as const) {
            const data = toBinary(
              Mesh.FromRadioSchema,
              create(Mesh.FromRadioSchema, { payloadVariant }),
            );
            frames.push(0x94, 0xc3, 0, data.length, ...data);
          }
          rx.enqueue(new Uint8Array(frames.slice(1, 3)));
          rx.enqueue(new Uint8Array(frames.slice(3)));
        },
      });
    }),
    close: vi.fn(async () => {}),
  };
  return port as unknown as SerialPort;
}
it("retries after ESP boot noise and decodes fragmented and coalesced packets", async () => {
  vi.useFakeTimers();
  try {
    const port = delayedRadio(true);
    const result = identify(port);
    await vi.advanceTimersByTimeAsync(1700);
    expect(await result).toEqual({ num: 42, hw: 110, target: "heltec-v4", version: "2.7.26" });
    expect(port.close).toHaveBeenCalledOnce();
    expect(port.readable?.locked).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("times out without locking an unresponsive USB port", async () => {
  vi.useFakeTimers();
  try {
    const port = delayedRadio(false);
    const result = expect(identify(port)).rejects.toThrow("metadata");
    await vi.advanceTimersByTimeAsync(10100);
    await result;
    expect(port.close).toHaveBeenCalledOnce();
    expect(port.writable?.locked).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("keeps Heltec V4 OLED and TFT distinct when only the model ID is available", () => {
  expect(candidates([], { hw: 110, target: "" })).toEqual(["heltec-v4", "heltec-v4-tft"]);
  expect(candidates([], { hw: 110, target: "heltec-v4-tft" })).toEqual(["heltec-v4-tft"]);
});
it("stops the serial monitor and releases the reader", async () => {
  const port = delayedRadio(false);
  const controller = new AbortController();
  const done = monitor(port, controller.signal, vi.fn());
  await Promise.resolve();
  controller.abort();
  await done;
  expect(port.open).toHaveBeenCalledWith({ baudRate: 115200 });
  expect(port.readable?.locked).toBe(false);
  expect(port.close).toHaveBeenCalledOnce();
});
