import { describe, expect, it, vi } from "vitest";
import { create, toBinary, fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { identify } from "./radio";
import { candidates } from "./catalog";
const { Mesh } = Protobuf;
function simulation() {
  const sent: Protobuf.Mesh.ToRadio[] = [];
  const port = {
    open: vi.fn(async () => {
      port.readable = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const payloadVariant of [
            { case: "myInfo", value: { myNodeNum: 42, pioEnv: "rak4631" } },
            { case: "metadata", value: { hwModel: 9, firmwareVersion: "2.7.26" } },
          ] as const) {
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
