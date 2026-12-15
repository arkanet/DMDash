import { useDevice } from "@core/stores";
import { Protobuf } from "@meshtastic/core";
import { useEffect, useState } from "react";
import useLocalStorage from "@core/hooks/useLocalStorage";
import { useTranslation } from "react-i18next";

const port = Protobuf.Portnums.PortNum;
const groups = [
  [port.TEXT_MESSAGE_APP, port.TEXT_MESSAGE_COMPRESSED_APP, port.REPLY_APP],
  [port.POSITION_APP, port.WAYPOINT_APP, port.MAP_REPORT_APP],
  [port.TELEMETRY_APP, port.NODEINFO_APP, port.NODE_STATUS_APP, port.PAXCOUNTER_APP],
  [port.ROUTING_APP, port.TRACEROUTE_APP, port.NEIGHBORINFO_APP, port.ADMIN_APP],
];
const symbols = ["●", "◆", "▲", "■", "×"];
const colors = ["#85d1cf", "#ffbf69", "#bba7ff", "#ff7869", "#e7e4e9"];
type Hit = { time: number; group: number; snr: number; rssi: number };

export function RxActivity() {
  const { connection, myNodeNum } = useDevice();
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useLocalStorage("darkmesh.rx", true);
  const { i18n } = useTranslation();
  const labels = i18n.language.startsWith("it")
    ? ["Messaggi", "Posizioni", "Telemetria", "Controllo", "Altro"]
    : ["Messages", "Positions", "Telemetry", "Control", "Other"];
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setHits([]);
    if (!connection || !open) return;
    const packet = (p: Protobuf.Mesh.MeshPacket) => {
      if (!p.from || p.from === myNodeNum || p.viaMqtt) return;
      const kind =
        p.payloadVariant.case === "decoded" ? p.payloadVariant.value.portnum : port.UNKNOWN_APP;
      const index = groups.findIndex((group) => group.includes(kind));
      const hit = { time: Date.now(), group: index < 0 ? 4 : index, snr: p.rxSnr, rssi: p.rxRssi };
      setHits((prev) => [...prev.slice(-1023), hit]);
    };
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      setHits((prev) =>
        prev.length && prev[0]!.time <= time - 60000
          ? prev.filter((hit) => hit.time > time - 60000)
          : prev,
      );
    }, 1000);
    connection.events.onMeshPacket.subscribe(packet);
    return () => {
      clearInterval(timer);
      connection.events.onMeshPacket.unsubscribe(packet);
    };
  }, [connection, myNodeNum, open]);
  return (
    <details
      className="mx-2 mt-2 shrink-0 rounded-xl bg-[#212329] px-3 py-2 text-xs text-[#f2eff3]"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer">
        RX Activity{" "}
        {open && (
          <span className="ml-2 text-[#85d1cf]">
            {hits.length === 1024 ? "≥" : ""}
            {hits.length} pkt / 60 s
          </span>
        )}
      </summary>
      <div className="relative my-2 h-8 overflow-hidden rounded bg-[#15161b]">
        {hits.map((h, i) => (
          <span
            key={h.time + "-" + i}
            title={labels[h.group] + " · " + h.snr + " dB · " + h.rssi + " dBm"}
            className="absolute -translate-x-full transition-[left] duration-1000 ease-linear"
            style={{
              left: Math.min(100, 100 - (now - h.time) / 600) + "%",
              bottom: Math.max(0, Math.min(16, (h.snr + 20) / 2)),
              color: colors[h.group],
            }}
          >
            {symbols[h.group]}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3">
        {labels.map((label, i) => (
          <span key={label}>
            <span style={{ color: colors[i] }}>{symbols[i]}</span> {label}
          </span>
        ))}
      </div>
    </details>
  );
}
