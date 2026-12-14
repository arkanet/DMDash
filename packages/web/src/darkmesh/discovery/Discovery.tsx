import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { useDevice, useNodeDB } from "@core/stores";
import { Button } from "@components/UI/Button";
import { rank, type Result } from "./collect";
import {
  cancel,
  historyKey,
  options,
  pending,
  Preset,
  ready,
  scan,
  useScan,
  type Session,
} from "./scan";

function number(n?: number) {
  return n == null ? "—" : n.toFixed(1);
}
function Summary({ result: r }: { result: Result }) {
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      <span>
        {it ? "Ricevuti" : "Heard"} <b>{r.heard}</b>
      </span>
      <span>NeighborInfo +{r.reported}</span>
      <span>
        {r.packets} pkt · {r.duplicates} dup
      </span>
      <span>SNR {number(r.snr)} dB</span>
      <span>RSSI {number(r.rssi)} dBm</span>
      <span>ChUtil {number(r.ch)}%</span>
      <span>AirUtil TX {number(r.air)}%</span>
    </div>
  );
}

export function ScanProgress() {
  const { phase, left, label, live } = useScan();
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  const dialog = useRef<HTMLDialogElement>(null);
  const active = phase !== "idle";
  useEffect(() => {
    const el = dialog.current;
    if (active) el?.showModal();
    return () => el?.close();
  }, [active]);
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      className="m-auto w-[min(94%,32rem)] space-y-4 rounded-2xl bg-[#212329] p-6 text-[#f2eff3] backdrop:bg-black/70"
    >
      <h2 className="font-semibold">Local Mesh Discovery · {label}</h2>
      <p role="status">
        {phase === "listen"
          ? (it ? "Ascolto" : "Listening") + " · " + left + " s"
          : phase === "restore"
            ? it
              ? "Ripristino in corso"
              : "Restoring"
            : it
              ? "Cambio preset e riconnessione"
              : "Switching preset and reconnecting"}
      </p>
      {live && <Summary result={live} />}
      <Button disabled={phase === "restore"} onClick={cancel}>
        {it ? "Interrompi" : "Stop"}
      </Button>
    </dialog>
  );
}

function exportSession(session: Session) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(session, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "discovery-" + session.start + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function history(self: number): Session[] {
  try {
    const items = JSON.parse(localStorage.getItem(historyKey(self)) ?? "[]");
    return Array.isArray(items)
      ? items.filter((s) => s?.self === self && Array.isArray(s.results))
      : [];
  } catch {
    return [];
  }
}
export default function Discovery() {
  const d = useDevice();
  const { getNode } = useNodeDB();
  const self = d.myNodeNum ?? 0;
  const { phase, error, latest } = useScan();
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<number[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [seconds, setSeconds] = useState(60);
  const [saved, setSaved] = useState(() => history(self));
  useEffect(() => {
    setSaved(history(self));
    setConfirmed(false);
  }, [self, latest]);
  const needsRestore = pending(self);
  const available = ready(d);
  const writing = chosen.length > 0;
  const sessions =
    latest?.self === self && saved[0]?.start !== latest.start ? [latest, ...saved] : saved;
  const lora = d.config.lora;
  return (
    <div className="space-y-4 text-sm">
      <p>
        {it ? "Radio locale" : "Local radio"} · !{self.toString(16)} ·{" "}
        {lora?.usePreset ? Preset[lora.modemPreset] : "Custom"} · {lora?.channelNum || "Auto"}
      </p>
      {needsRestore ? (
        <div className="space-y-2 text-amber-600 dark:text-amber-300">
          <p role="alert">
            {it
              ? "Ripristino LoRa da verificare. Riconnetti la stessa radio e ripristina prima di riprendere le trasmissioni."
              : "LoRa restoration unverified. Reconnect this radio and restore it before transmitting."}
          </p>
          <Button
            disabled={!available || phase !== "idle"}
            onClick={() => void scan(d, [], 0, true)}
          >
            {it ? "Verifica e ripristina" : "Check and restore"}
          </Button>
        </div>
      ) : (
        <>
          <p>
            {it
              ? "Senza selezione ascolti tutti i canali sul preset corrente, senza modifiche alla radio."
              : "Leave all presets unchecked to monitor the current channels without changing the radio."}
          </p>
          <fieldset
            disabled={!available || phase !== "idle"}
            className="flex flex-wrap gap-2 disabled:opacity-50"
          >
            <legend className="mb-2 font-semibold">
              {it ? "Scansione con cambio preset" : "Multi-preset scan"}
            </legend>
            {options.map((p) => (
              <label
                key={p}
                className="flex items-center gap-2 rounded-lg border border-zinc-500/60 px-3 py-2"
              >
                <input
                  type="checkbox"
                  checked={chosen.includes(p)}
                  onChange={(e) => {
                    setChosen(e.target.checked ? [...chosen, p] : chosen.filter((x) => x !== p));
                    setConfirmed(false);
                  }}
                />
                {Preset[p]}
              </label>
            ))}
          </fieldset>
          {!available && (
            <p>
              {it
                ? "Per cambiare preset servono CH0 pubblico predefinito, regione impostata, preset standard, frequenza automatica e nessuna modifica in sospeso."
                : "Switching requires default public CH0, configured region, standard preset, automatic frequency and no unsaved changes."}
            </p>
          )}
          {writing && (
            <label className="flex items-start gap-2 text-amber-700 dark:text-amber-300">
              <input
                className="mt-1"
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {it
                ? "Autorizzo la scrittura temporanea dei preset con slot automatico e TX disattivata. La radio si riavvierà. Tengo la pagina aperta fino alla verifica del ripristino."
                : "Allow temporary preset writes with automatic slot and TX disabled. The radio will restart. Keep this page open until restoration is verified."}
            </label>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <select
              className="rounded-lg border border-zinc-500 bg-background-secondary p-2"
              aria-label="Seconds / preset"
              value={seconds}
              onChange={(e) => setSeconds(Number(e.target.value))}
            >
              {[30, 60, 120, 300, 600, 900].map((n) => (
                <option key={n} value={n}>
                  {n} s / preset
                </option>
              ))}
            </select>
            <Button
              disabled={
                !self ||
                !d.connection ||
                !lora ||
                phase !== "idle" ||
                (writing && (!confirmed || !available))
              }
              onClick={() => {
                setConfirmed(false);
                void scan(d, chosen, seconds);
              }}
            >
              {writing ? (it ? "Avvia scansione" : "Start scan") : it ? "Ascolta" : "Listen"}
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-red-500">
          {error}
        </p>
      )}
      <p className="text-xs opacity-80">
        {it
          ? "Le ultime 10 sessioni restano sul dispositivo e possono includere ID e coordinate. Le medie RF richiedono due telemetrie per nodo."
          : "Last 10 sessions are stored locally and may include IDs and coordinates. RF averages require two telemetry samples per node."}
      </p>
      {sessions.map((s) => (
        <details
          key={s.start}
          open={s === sessions[0]}
          className="rounded-xl border border-zinc-500/50 p-3"
        >
          <summary className="cursor-pointer">
            {new Date(s.start).toLocaleString()} · {s.results.length} preset{" "}
            {s.stopped ? " · STOP" : ""}
          </summary>
          {s.results.toSorted(rank).map((r) => (
            <div key={r.label} className="mt-3 space-y-2 border-t border-zinc-500/40 pt-3">
              <b>
                {r.label} · {r.seconds} s
              </b>
              <Summary result={r} />
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {r.nodes.map((n) => (
                  <div key={n.id} className="flex flex-wrap items-center gap-x-4 text-xs">
                    <span>
                      {getNode(n.id)?.user?.shortName} !{n.id.toString(16)}
                    </span>
                    <span>
                      {n.packets ? n.packets + " pkt" : "NeighborInfo"} · {n.hops ?? "—"} hop
                    </span>
                    <span>
                      {number(n.snr)} dB / {n.rssi ?? "—"} dBm
                    </span>
                    <span>
                      {n.messages} msg · {n.telemetry} tlm
                    </span>
                    {n.lon != null && n.lat != null && (
                      <button
                        type="button"
                        className="underline"
                        onClick={() =>
                          navigate({
                            to: "/map/$long/$lat/$zoom",
                            params: { long: String(n.lon), lat: String(n.lat), zoom: "14" },
                          })
                        }
                      >
                        {it ? "Mappa" : "Map"}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          <Button className="mt-2" onClick={() => exportSession(s)}>
            Export JSON
          </Button>
        </details>
      ))}
      {sessions.length > 0 && (
        <Button
          variant="outline"
          onClick={() => {
            localStorage.removeItem(historyKey(self));
            setSaved([]);
            useScan.setState({ latest: undefined });
          }}
        >
          {it ? "Cancella storico" : "Clear history"}
        </Button>
      )}
    </div>
  );
}
