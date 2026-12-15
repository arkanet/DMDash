import { fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";

type Station = {
  id: number;
  packets: number;
  snr?: number;
  rssi?: number;
  hops?: number;
  lat?: number;
  lon?: number;
  messages: number;
  telemetry: number;
};
type Sample = { ch: number; air: number };
export function median(values: number[]) {
  if (!values.length) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2;
}

export function collector(self: number, primaryOnly: boolean) {
  const seen = new Set<string>();
  const stations = new Map<number, Station>();
  const metrics = new Map<number, Sample[]>();
  const port = Protobuf.Portnums.PortNum;
  let packets = 0,
    duplicates = 0;
  function station(id: number) {
    let node = stations.get(id);
    if (!node) {
      node = { id, packets: 0, messages: 0, telemetry: 0 };
      stations.set(id, node);
    }
    return node;
  }
  function receive(p: Protobuf.Mesh.MeshPacket) {
    if (
      !p.from ||
      p.from === self ||
      p.viaMqtt ||
      p.payloadVariant.case !== "decoded" ||
      (primaryOnly && p.channel !== 0)
    )
      return;
    if (p.id) {
      const key = p.from + "-" + p.id;
      if (seen.has(key)) {
        duplicates++;
        return;
      }
      seen.add(key);
    }
    packets++;
    const node = station(p.from);
    node.packets++;
    if (p.rxRssi || p.rxSnr) node.snr = p.rxSnr;
    if (p.rxRssi) node.rssi = p.rxRssi;
    if (p.hopStart && p.hopStart >= p.hopLimit) node.hops = p.hopStart - p.hopLimit;
    const { portnum, payload } = p.payloadVariant.value;
    try {
      if (portnum === port.TEXT_MESSAGE_APP || portnum === port.TEXT_MESSAGE_COMPRESSED_APP)
        node.messages++;
      if (portnum === port.POSITION_APP) {
        const { latitudeI, longitudeI } = fromBinary(Protobuf.Mesh.PositionSchema, payload);
        if (
          latitudeI != null &&
          longitudeI != null &&
          (latitudeI || longitudeI) &&
          Math.abs(latitudeI) <= 9e8 &&
          Math.abs(longitudeI) <= 18e8
        ) {
          node.lat = latitudeI / 1e7;
          node.lon = longitudeI / 1e7;
        }
      }
      if (portnum === port.NEIGHBORINFO_APP) {
        for (const n of fromBinary(Protobuf.Mesh.NeighborInfoSchema, payload).neighbors) {
          if (n.nodeId && n.nodeId !== self) station(n.nodeId);
        }
      }
      if (portnum === port.TELEMETRY_APP) {
        node.telemetry++;
        const data = fromBinary(Protobuf.Telemetry.TelemetrySchema, payload).variant;
        if (data.case === "deviceMetrics") {
          const { channelUtilization: ch, airUtilTx: air } = data.value;
          if (ch != null && air != null && Number.isFinite(ch) && Number.isFinite(air)) {
            const samples = metrics.get(p.from) ?? [];
            samples.push({ ch, air });
            metrics.set(p.from, samples);
          }
        }
      }
    } catch {
      /* A malformed optional payload does not invalidate reception. */
    }
  }
  function result(label: string, seconds: number) {
    const nodes = Array.from(stations.values(), (n) => ({ ...n }));
    const heard = nodes.filter((n) => n.packets > 0);
    const samples = Array.from(metrics.values())
      .filter((v) => v.length >= 2)
      .flat();
    const avg = (key: keyof Sample) =>
      samples.length ? samples.reduce((sum, m) => sum + m[key], 0) / samples.length : undefined;
    return {
      label,
      seconds,
      packets,
      duplicates,
      nodes,
      heard: heard.length,
      reported: nodes.length - heard.length,
      snr: median(heard.flatMap((n) => n.snr ?? [])),
      rssi: median(heard.flatMap((n) => n.rssi ?? [])),
      ch: avg("ch"),
      air: avg("air"),
    };
  }
  return { receive, result };
}
export type Result = ReturnType<ReturnType<typeof collector>["result"]>;
export function rank(a: Result, b: Result) {
  return (
    b.nodes.length - a.nodes.length ||
    b.reported - a.reported ||
    b.packets - a.packets ||
    (b.snr ?? -Infinity) - (a.snr ?? -Infinity) ||
    (b.rssi ?? -Infinity) - (a.rssi ?? -Infinity) ||
    0
  );
}
