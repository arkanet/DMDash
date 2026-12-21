import { MessageState, MessageType } from "@core/stores";
import type { Types } from "@meshtastic/core";
import { describe, expect, it, vi } from "vitest";
import PacketToMessageDTO from "./PacketToMessageDTO.ts";

describe("PacketToMessageDTO", () => {
  it.each(["direct", "broadcast"] as const)(
    "uses receipt time for %s without a radio clock",
    (type) => {
      const now = Date.parse("2026-12-21T11:01:00Z");
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      try {
        for (const rxTime of [new Date(0), new Date(75000), new Date(NaN), undefined]) {
          const packet = {
            type,
            rxTime,
            from: 222,
            to: 111,
            replyId: 7,
          } as Types.PacketMetadata<string>;
          const message = new PacketToMessageDTO(packet, 111).toMessage();
          expect(message.date).toBe(now);
          expect(message.replyId).toBe(7);
        }
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("marks locally echoed outgoing packets as queued", () => {
    const packet = {
      channel: 0,
      to: 222,
      from: 111,
      id: 67890,
      data: "Outgoing hello",
      type: "direct",
      rxTime: new Date("2026-04-11T12:05:00Z"),
    } as Types.PacketMetadata<string>;

    const message = new PacketToMessageDTO(packet, 111).toMessage();

    expect(message).toMatchObject({
      to: 222,
      from: 111,
      messageId: 67890,
      message: "Outgoing hello",
      type: MessageType.Direct,
      state: MessageState.Queued,
    });
  });

  it("preserves compressed packets and derives hop count", () => {
    const rxTime = new Date("2026-04-11T12:00:00Z");
    const packet = {
      channel: 0,
      to: 0xffffffff,
      from: 222,
      id: 12345,
      data: "Compressed hello",
      type: "broadcast",
      rxTime,
      compressed: true,
      compressionMode: "app",
      savedBytes: 12,
      savedAirtimeMs: 43.5,
      hopStart: 4,
      hopLimit: 1,
    } as Types.PacketMetadata<string>;

    const message = new PacketToMessageDTO(packet, 111).toMessage();

    expect(message).toMatchObject({
      channel: 0,
      to: 0xffffffff,
      from: 222,
      messageId: 12345,
      message: "Compressed hello",
      type: MessageType.Broadcast,
      state: MessageState.Received,
      compressed: true,
      compressionMode: "app",
      savedBytes: 12,
      savedAirtimeMs: 43.5,
      hopsAway: 3,
    });
    expect(message.date).toBe(rxTime.getTime());
  });
});
