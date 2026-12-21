import { presetRegion } from "@core/utils/loraPresets";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { useConnections } from "@app/pages/Connections/useConnections";
import { Protobuf } from "@meshtastic/core";
import { useDevice, useNodeDB, type Device } from "@core/stores";
import { Button } from "@components/UI/Button";
import { rank, type Result } from "./collect";
import {
  cancel,
  historyKey,
  reloadDiscovery,
  bluetoothWatchSupport,
  expectedTx,
  matches,
  minSeconds,
  maxSeconds,
  validSeconds,
  scanOptions,
  pending,
  Preset,
  resumable,
  scanBlocker,
  scan,
  useScan,
  usesCustomPrimary,
  type Session,
} from "./scan";

const blockers = {
  offline: ["Attendi la connessione alla radio.", "Wait for the radio to connect."],
  reconnect: [
    "Riconnetti la radio per verificarne la configurazione.",
    "Reconnect the radio to verify its configuration.",
  ],
  primary: [
    "CH0 primario non disponibile. Controlla i canali e riconnetti la radio.",
    "Primary CH0 unavailable. Check channels and reconnect the radio.",
  ],
  config: [
    "Configurazione LoRa non ricevuta. Riconnetti la radio.",
    "LoRa configuration missing. Reconnect the radio.",
  ],
  changes: ["Salva o annulla le modifiche in sospeso.", "Save or discard pending changes."],
  region: ["Imposta la regione nelle impostazioni LoRa.", "Set the region in LoRa settings."],
  preset: [
    "Attiva un preset standard nelle impostazioni LoRa.",
    "Enable a standard preset in LoRa settings.",
  ],
  frequency: [
    "Disattiva la frequenza forzata nelle impostazioni LoRa.",
    "Disable the frequency override in LoRa settings.",
  ],
  slot: ["Lo slot di frequenza supera il limite di 255.", "The frequency slot exceeds 255."],
};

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

function BluetoothRetry({ id, it }: { id: number; it: boolean }) {
  const { connections, reselectBluetooth, canRetryBluetooth } = useConnections();
  const outOfRange = useScan((s) => s.outOfRange);
  const paused = useScan((s) => !!s.paused);
  const [picker, setPicker] = useState<AbortController>();
  const [failed, setFailed] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  useEffect(() => () => picker?.abort(), [picker]);
  const direct = paused && canRetryBluetooth(id);
  async function retry(cached: boolean) {
    setFailed("");
    const controller = cached ? undefined : new AbortController();
    if (controller) setPicker(controller);
    try {
      if (!(await reselectBluetooth(id, cached, controller?.signal, () => setPicker(undefined))))
        setFailed(
          it
            ? "Radio non collegata. Scegli la stessa radio Bluetooth o attendi il riaggancio in corso."
            : "Radio not connected. Select the same Bluetooth radio or wait for reconnection.",
        );
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || controller?.signal.aborted) setNeedsReload(true);
      if (controller?.signal.aborted)
        setFailed(
          it
            ? "Attesa interrotta. Se la finestra non è apparsa, ricarica e ricollega la radio."
            : "Wait stopped. If the chooser did not appear, reload and reconnect.",
        );
      else if (name === "TimeoutError")
        setFailed(
          it
            ? "Nessuna risposta dal selettore Bluetooth in 30 s. Chiudi l’eventuale finestra del browser e usa «Ricarica e ricollega»."
            : "No response from the Bluetooth chooser in 30 s. Close the browser chooser if open and use Reload and reconnect.",
        );
      else if (name === "AbortError" || name === "NotFoundError")
        setFailed(
          it ? "Selezione annullata. Puoi riprovare." : "Selection cancelled. You can try again.",
        );
      else if (name === "SecurityError" || name === "NotAllowedError")
        setFailed(
          it
            ? "Accesso Bluetooth bloccato. Controlla i permessi del sito."
            : "Bluetooth blocked. Check site permissions.",
        );
      else
        setFailed(
          it
            ? "Selettore Bluetooth non disponibile. Riprova."
            : "Bluetooth chooser unavailable. Try again.",
        );
    } finally {
      if (controller) setPicker((current) => (current === controller ? undefined : current));
    }
  }
  const conn = connections.find((c) => c.id === id);
  if (
    conn?.type !== "bluetooth" ||
    conn.transport === "native" ||
    !conn.deviceId ||
    !navigator.bluetooth ||
    conn.status === "configured"
  )
    return null;
  return (
    <div className="space-y-2">
      {picker ? (
        <>
          <p role="status" className="text-sm">
            {it
              ? "Richiesta inviata al browser. Se compare il selettore Bluetooth, scegli la stessa radio entro 30 s."
              : "Select the same radio in the browser’s Bluetooth chooser. Waiting up to 30 s."}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              picker.abort();
              setPicker(undefined);
              setNeedsReload(true);
            }}
          >
            {it ? "Annulla attesa" : "Cancel wait"}
          </Button>
        </>
      ) : needsReload ? null : (
        <>
          <p className="text-sm">
            {direct
              ? it
                ? "Riprova il collegamento alla radio già autorizzata per 15 s oppure sceglila nel browser."
                : "Retry the authorized radio for 15 s or select it in the browser."
              : paused
                ? it
                  ? "Tentativi automatici terminati. Seleziona la stessa radio per continuare da qui. Il tempo di attesa non conta come ascolto."
                  : "Automatic attempts stopped. Select the same radio to continue here. Waiting time is excluded from listening."
                : outOfRange
                  ? it
                    ? "Il browser non vede la radio. Riselezionarla interrompe il tentativo automatico."
                    : "The browser cannot see the radio. Reselecting it stops automatic retries."
                  : it
                    ? "Per fermare il tentativo automatico, riseleziona la stessa radio."
                    : "Reselect the same radio to stop the automatic attempt."}
          </p>
          <div className="flex flex-wrap gap-2">
            {direct && (
              <Button onClick={() => void retry(true)}>
                {it ? "Ricollega e continua" : "Reconnect and continue"}
              </Button>
            )}
            <Button variant={direct ? "outline" : "default"} onClick={() => void retry(false)}>
              {paused && !direct
                ? it
                  ? "Ricollega e continua"
                  : "Reconnect and continue"
                : it
                  ? "Riseleziona la radio Bluetooth"
                  : "Reselect Bluetooth radio"}
            </Button>
          </div>
        </>
      )}
      {failed && <p role="alert">{failed}</p>}
      {paused && (
        <div className="space-y-2 border-t border-zinc-600 pt-3">
          <p className="text-sm">
            {it
              ? "Se il selettore non appare, ricarica la pagina. I preset completati restano salvati. In Connessioni scegli la stessa radio."
              : "If the chooser does not appear, reload the page. Completed presets are saved. Select the same radio in Connections."}
          </p>
          <Button
            variant={needsReload ? "default" : "outline"}
            onClick={() => {
              picker?.abort();
              if (!reloadDiscovery())
                setFailed(
                  it
                    ? "Impossibile verificare il salvataggio. La pagina resta aperta."
                    : "Cannot verify the checkpoint. This page will stay open.",
                );
            }}
          >
            {it ? "Ricarica e ricollega" : "Reload and reconnect"}
          </Button>
        </div>
      )}
    </div>
  );
}

export function ResumeScan({ device }: { device: Device }) {
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  const idle = useScan((s) => s.phase === "idle");
  const saved = idle && resumable(device);
  if (!saved) return null;
  const { plan } = saved;
  const remaining = plan.targets
    .slice(plan.next)
    .map((t) => Preset[t])
    .join(" → ");
  const custom = usesCustomPrimary(device);
  return (
    <button
      type="button"
      className="rounded-lg bg-teal-700 px-3 py-2 font-semibold text-white hover:bg-teal-800"
      onClick={() => {
        const prompt = it
          ? "Riprendere la scansione con scritture temporanee, slot automatico e TX disattivata? La radio può riavviarsi."
          : "Resume with temporary writes, automatic slot and TX disabled? The radio may reboot.";
        const channel = custom
          ? it
            ? " CH0 personalizzato, nome e chiave invariati."
            : " Custom CH0, name and key preserved."
          : "";
        if (
          window.confirm(prompt + channel + "\n" + remaining + " · " + plan.seconds + " s / preset")
        )
          void scan(device, [], 0, { resume: plan, allowCustomPrimary: custom });
      }}
    >
      {it ? "Riprendi da" : "Resume from"} {plan.next + 1}/{plan.targets.length} ·{" "}
      {Preset[plan.targets[plan.next]!]} · {plan.seconds} s
    </button>
  );
}

export function RestoreNotice({ device }: { device: Device }) {
  const restored = useScan((s) => s.restored);
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  if (
    !restored ||
    restored.self !== device.myNodeNum ||
    !device.config.lora ||
    !matches(device.config.lora, restored) ||
    scanBlocker(device) ||
    pending(restored.self)
  )
    return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-3 bg-teal-100 px-4 py-2 text-sm text-black"
    >
      <span>
        <b>{it ? "Ripristino LoRa verificato" : "LoRa restore verified"}</b> · !
        {restored.self.toString(16)} ·{" "}
        {Protobuf.Config.Config_LoRaConfig_RegionCode[restored.region]} ·{" "}
        {Preset[restored.modemPreset]} · slot {restored.channelNum || "Auto"} · TX{" "}
        {restored.txEnabled ? "ON" : "OFF"}
        {restored.manual &&
          (it
            ? " · Scansione interrotta. Avviane una nuova per ripetere il test."
            : " · Scan interrupted. Start a new scan to repeat the test.")}
      </span>
      <button
        type="button"
        className="underline"
        onClick={() => useScan.setState({ restored: undefined })}
      >
        {it ? "Chiudi" : "Dismiss"}
      </button>
    </div>
  );
}

export function ScanProgress() {
  const { phase, left, label, live, step, waiting, stopping, retryTx, paused } = useScan();
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  const pausedSession = useScan((s) => s.pausedSession);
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
      <h2 className="font-semibold">
        Local Mesh Discovery {step} · {label}
      </h2>
      <p role="status">
        {paused
          ? it
            ? "In pausa · Bluetooth scollegato"
            : "Paused · Bluetooth disconnected"
          : phase === "listen"
            ? (it ? "Ascolto" : "Listening") + " · " + left + " s"
            : phase === "restore"
              ? it
                ? "Ripristino in corso"
                : "Restoring"
              : it
                ? "Cambio e verifica del preset"
                : "Switching and verifying preset"}
      </p>
      {retryTx && (
        <p role="status">
          {it
            ? "TX ancora disattivata. Riprovo una volta il ripristino di TX ON."
            : "TX is still off. Retrying TX ON restoration once."}
        </p>
      )}
      {waiting && (
        <>
          <p>
            !{waiting.self.toString(16)} ·{" "}
            {paused ? (
              <>
                {it ? "Chiusura automatica con backup tra" : "Closing with backup in"} {left} s
              </>
            ) : (
              <>
                {it ? "Attendo i dati della radio" : "Waiting for radio settings"} · {left} s
              </>
            )}
          </p>
          {paused && <BluetoothRetry id={waiting.id} it={it} />}
        </>
      )}
      {stopping && phase === "tune" && (
        <p>
          {it
            ? "Interruzione richiesta. Ripristino dopo la riconnessione."
            : "Stop requested. Restoration will follow reconnection."}
        </p>
      )}
      {live && <Summary result={live} />}
      {pausedSession && <BluetoothReport session={pausedSession} it={it} />}
      {paused ? (
        <Button variant="outline" onClick={cancel}>
          {it ? "Chiudi e conserva il backup" : "Close and keep backup"}
        </Button>
      ) : (
        <Button disabled={phase === "restore" || stopping} onClick={cancel}>
          {it ? "Interrompi" : "Stop"}
        </Button>
      )}
    </dialog>
  );
}

function BluetoothReport({ session, it }: { session: Session; it: boolean }) {
  if (!session.bluetooth?.length) return null;
  return (
    <Button className="mt-2" variant="outline" onClick={() => exportSession(session, true)}>
      {it ? "Esporta diagnostica BLE" : "Export BLE diagnostics"}
    </Button>
  );
}

function exportSession(session: Session, diagnostics = false) {
  const data = diagnostics
    ? {
        bluetooth: session.bluetooth,
        restore: session.restore,
        listeningComplete: session.listeningComplete,
      }
    : session;
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = (diagnostics ? "discovery-ble-" : "discovery-") + session.start + ".json";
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
  const options = scanOptions(d);
  const [selection, setChosen] = useState<number[]>([]);
  const chosen = selection.filter((p) => options.includes(p));
  const region = d.config.lora?.region;
  const firmware = d.metadata?.get(0)?.firmwareVersion;
  const changesRegion = region && chosen.some((p) => presetRegion(region, p) !== region);
  const [approval, authorize] = useState<{
    link: typeof d.connection;
    primary: ReturnType<typeof d.channels.get>;
  }>();
  const [duration, setDuration] = useState("60");
  const [customSeconds, setCustomSeconds] = useState("");
  const seconds = Number(duration === "custom" ? customSeconds : duration);
  const durationValid = validSeconds(seconds);
  const [saved, setSaved] = useState(() => history(self));
  useEffect(() => {
    setSaved(history(self));
    authorize(undefined);
  }, [self, latest]);
  const needsRestore = phase === "idle" && pending(self);
  const homeTx = needsRestore ? expectedTx(d) : undefined;
  const paused = needsRestore && phase === "idle" ? resumable(d)?.plan : undefined;
  const blocker = scanBlocker(d);
  const available = !blocker;
  const primary = d.channels.get(0);
  const custom = usesCustomPrimary(d);
  const confirmed =
    available && !!approval && approval.link === d.connection && approval.primary === primary;
  useEffect(() => {
    if (!available) authorize(undefined);
  }, [available, d.connection]);
  useEffect(() => {
    setChosen([]);
    authorize(undefined);
  }, [self, region, d.regionPresets, firmware]);
  const writing = chosen.length > 0;
  const watch = bluetoothWatchSupport(d.connection);
  const sessions =
    latest?.self === self && saved[0]?.start !== latest.start ? [latest, ...saved] : saved;
  const lora = d.config.lora;
  return (
    <div className="space-y-4 text-sm">
      <p>
        {it ? "Radio locale" : "Local radio"} · !{self.toString(16)} ·{" "}
        {firmware && <>FW {firmware} · </>}
        {region ? Protobuf.Config.Config_LoRaConfig_RegionCode[region] + " · " : ""}
        {lora?.usePreset ? Preset[lora.modemPreset] : "Custom"} · slot {lora?.channelNum || "Auto"}
        {lora && (lora.txEnabled ? " · TX ON" : " · TX OFF")}
      </p>
      {blocker && phase === "idle" && (
        <p role="status" className="text-amber-700 dark:text-amber-300">
          {needsRestore
            ? it
              ? "Ripristino in attesa. "
              : "Restore pending. "
            : it
              ? "Scansione in attesa. "
              : "Scan pending. "}
          {blockers[blocker][it ? 0 : 1]}
        </p>
      )}
      {needsRestore ? (
        <div className="space-y-2 text-amber-600 dark:text-amber-300">
          <p role="alert">
            {it
              ? "Ripristino LoRa da verificare. Riconnetti la stessa radio e ripristina prima di riprendere le trasmissioni."
              : "LoRa restoration unverified. Reconnect this radio and restore it before transmitting."}
          </p>
          <p>
            {it
              ? "«Verifica e ripristina» chiude la scansione e recupera le impostazioni LoRa originali."
              : "Check and restore closes the scan and restores the original LoRa settings."}
          </p>
          {homeTx !== undefined && (
            <p>
              {it ? "Configurazione originale" : "Original settings"} · TX {homeTx ? "ON" : "OFF"}
            </p>
          )}
          <ResumeScan device={d} />{" "}
          <Button
            disabled={!available || phase !== "idle"}
            onClick={() => void scan(d, [], 0, { recover: true })}
          >
            {homeTx && lora && !lora.txEnabled && !paused
              ? it
                ? "Verifica e ripristina TX ON"
                : "Check and restore TX ON"
              : it
                ? "Verifica e ripristina"
                : "Check and restore"}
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
            disabled={phase !== "idle"}
            className="flex flex-wrap gap-2 disabled:opacity-50"
          >
            <legend className="mb-2 font-semibold">
              {it ? "Scansione con cambio preset" : "Multi-preset scan"}
            </legend>
            {options.map((p) => (
              <label
                key={p}
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-500/60 px-3 py-2 has-checked:border-teal-500 has-checked:bg-teal-500/10"
              >
                <input
                  type="checkbox"
                  checked={chosen.includes(p)}
                  onChange={(e) => {
                    setChosen(e.target.checked ? [...chosen, p] : chosen.filter((x) => x !== p));
                    authorize(undefined);
                  }}
                />
                {Preset[p]}
                {!!region &&
                  presetRegion(region, p) !== region &&
                  " · " + Protobuf.Config.Config_LoRaConfig_RegionCode[presetRegion(region, p)]}
              </label>
            ))}
          </fieldset>
          {!!changesRegion && (
            <p className="text-yellow-400">
              {it
                ? "La scansione cambierà temporaneamente anche la regione e ripristinerà quella originale."
                : "The scan will also temporarily switch regions and restore the original region."}
            </p>
          )}
          {writing && watch && (
            <p className="text-sm">
              {it ? "Ricerca annunci BLE disponibile" : "BLE advertisement monitoring available"}
            </p>
          )}
          {writing && watch === false && (
            <p className="text-amber-700 dark:text-amber-300">
              {it
                ? "Il browser non rileva gli annunci BLE. Dopo un riavvio il collegamento riparte automaticamente. Lascia aperta la pagina."
                : "This browser cannot watch BLE advertisements. After a reboot Discovery waits for the radio and automatically reconnects. Keep this page open."}
            </p>
          )}
          {writing && custom && primary?.settings && (
            <p>
              {it
                ? "CH0 personalizzato. La scansione usa solo questo canale e ne conserva nome e chiave. Potresti non ricevere la mesh pubblica."
                : "Custom CH0. The scan uses only this channel and keeps its name and key. You may miss public mesh traffic."}
            </p>
          )}
          {writing && available && phase === "idle" && (
            <label className="flex items-start gap-2 text-amber-700 dark:text-amber-300">
              <input
                className="mt-1"
                type="checkbox"
                checked={confirmed}
                onChange={(e) =>
                  authorize(e.target.checked ? { link: d.connection, primary } : undefined)
                }
              />
              {it
                ? "Autorizzo la scrittura temporanea dei preset con slot automatico e TX disattivata. La radio può riavviarsi. Tengo la pagina aperta fino alla verifica del ripristino."
                : "Allow temporary preset writes with automatic slot and TX disabled. The radio may restart. Keep this page open until restoration is verified."}
            </label>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <select
              className="rounded-lg border border-zinc-500 bg-background-secondary p-2"
              aria-label={it ? "Secondi per preset" : "Seconds / preset"}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            >
              {[30, 60, 120, 300, 600, 900].map((n) => (
                <option key={n} value={n}>
                  {n} s / preset
                </option>
              ))}
              <option value="custom">{it ? "Personalizzata" : "Custom"}</option>
            </select>
            {duration === "custom" && (
              <label className="flex items-center gap-2">
                <input
                  className="w-24 rounded-lg border border-zinc-500 bg-background-secondary p-2"
                  type="number"
                  inputMode="numeric"
                  min={minSeconds}
                  max={maxSeconds}
                  step={1}
                  required
                  value={customSeconds}
                  onChange={(e) => setCustomSeconds(e.target.value)}
                  aria-invalid={!durationValid}
                />
                {it ? "Secondi per preset" : "Seconds per preset"} ({minSeconds}–{maxSeconds})
              </label>
            )}
            <Button
              disabled={
                !durationValid ||
                !self ||
                !d.connection ||
                d.connectionId == null ||
                d.connectionPhase !== "configured" ||
                !lora ||
                phase !== "idle" ||
                (writing && (!confirmed || !available))
              }
              onClick={() => {
                authorize(undefined);
                void scan(d, chosen, seconds, { allowCustomPrimary: custom && confirmed });
              }}
            >
              {writing ? (it ? "Avvia scansione" : "Start scan") : it ? "Ascolta" : "Listen"}
            </Button>
          </div>
          {!durationValid && customSeconds !== "" && (
            <p role="alert" className="text-red-500">
              {it
                ? `Inserisci un numero intero da ${minSeconds} a ${maxSeconds} secondi.`
                : `Enter a whole number from ${minSeconds} to ${maxSeconds} seconds.`}
            </p>
          )}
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
            {new Date(s.start).toLocaleString()} ·{" "}
            {paused && paused.start === s.start ? (
              <>
                {paused.next}/{paused.targets.length} preset · {it ? "IN PAUSA" : "PAUSED"}
              </>
            ) : (
              <>
                {s.results.length} preset{s.stopped && !s.listeningComplete ? " · STOP" : ""}
                {s.restore &&
                  (s.restore.verified
                    ? " · " +
                      (it ? "Ripristino verificato" : "Restore verified") +
                      " · TX " +
                      (s.restore.observedTx ? "ON" : "OFF")
                    : it
                      ? " · Ripristino non verificato"
                      : " · Restore unverified")}
              </>
            )}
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
          </Button>{" "}
          <BluetoothReport session={s} it={it} />
        </details>
      ))}
      {sessions.length > 0 && (
        <Button
          variant="outline"
          disabled={phase !== "idle" || needsRestore}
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
