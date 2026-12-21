// A radio without a clock can report zero or seconds since boot.
// Keep unknown times distinct from the Unix epoch in archived chats.
const earliest = Date.UTC(2000, 0, 1);
const maxRadioTime = 0xffffffff * 1000; // MeshPacket.rx_time is uint32 seconds.

export function messageTimestamp(value: unknown): number | undefined {
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : typeof value === "string"
          ? Date.parse(value)
          : NaN;
  return ms >= earliest && ms <= maxRadioTime ? ms : undefined;
}
