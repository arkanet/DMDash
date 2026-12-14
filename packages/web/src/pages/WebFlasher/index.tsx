import { catalog, extract, type Asset } from "./catalog";
import { useDeviceStore } from "@core/stores";
import { useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { inspect, update, type Firmware } from "./image";

export default function WebFlasher() {
  const { i18n } = useTranslation();
  const it = i18n.language.startsWith("it");
  const [assets, setAssets] = useState<Asset[]>([]);
  const [board, setBoard] = useState("");
  const [assetName, setAssetName] = useState("");
  const selected = assets.find((a) => a.name === assetName);
  const choices = assets.filter((a) => a.target === board);
  const [file, setFile] = useState<Firmware>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const serialBusy = useDeviceStore((s) =>
    s.savedConnections.some(
      (c) => c.type === "serial" && !["disconnected", "online", "error"].includes(c.status),
    ),
  );
  const supported = window.isSecureContext && "serial" in navigator;
  async function load() {
    setBusy(true);
    setError("");
    try {
      const result = await fetch(
        "https://api.github.com/repos/emp3r0r7/DarkMesh-Firmware/releases",
      );
      if (!result.ok) throw Error("GitHub " + result.status);
      const all = catalog(await result.json());
      if (!all.length) throw Error("DarkMesh Firmware");
      setAssets(all);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function choose(input?: File | Asset) {
    setFile(undefined);
    setError("");
    setConfirmed(false);
    setPercent(0);
    if (!input) return;
    setBusy(true);
    try {
      if (input.size > 16 * 1024 * 1024) throw Error("> 16 MiB");
      if ("tag" in input) {
        const res = await fetch(
          "/api/firmware?" + new URLSearchParams({ tag: input.tag, asset: input.name }),
        );
        if (!res.ok || !res.headers.get("content-type")?.includes("application/zip"))
          throw Error(it ? "Scarica lo ZIP e aprilo qui sotto" : "Download ZIP and open it below");
        setFile(await extract(new Uint8Array(await res.arrayBuffer()), input));
      } else {
        const bytes = new Uint8Array(await input.arrayBuffer());
        setFile(
          input.name.toLowerCase().endsWith(".zip")
            ? await extract(bytes, selected)
            : await inspect(input.name, bytes),
        );
      }
    } catch (e) {
      setError((it ? "Immagine non valida" : "Invalid image") + " · " + String(e));
    } finally {
      setBusy(false);
    }
  }
  async function start() {
    if (!file || !confirmed || busy || serialBusy || !supported) return;
    setBusy(true);
    setError("");
    setPercent(0);
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    try {
      const port = await navigator.serial.requestPort();
      modal.current?.showModal();
      await update(port, file, setPercent);
    } catch (e) {
      setError(String(e));
    } finally {
      window.removeEventListener("beforeunload", warn);
      modal.current?.close();
      setBusy(false);
      setConfirmed(false);
    }
  }
  return (
    <div className="space-y-4 rounded-2xl border border-[#393b43] bg-[#212329] p-5 text-sm">
      <h3 className="text-lg font-semibold">
        {it ? "Aggiornamento ESP32 via USB" : "ESP32 update over USB"}
      </h3>
      <div className="flex flex-wrap gap-4 text-[#85d1cf] underline">
        <a target="_blank" rel="noreferrer" href="https://emp3r0r7.github.io/DarkMesh-Firmware/">
          DarkMesh Firmware ↗
        </a>
        <a target="_blank" rel="noreferrer" href="https://github.com/meshtastic/firmware/releases">
          Meshtastic Firmware ↗
        </a>
        <a target="_blank" rel="noreferrer" href="https://flasher.meshtastic.org/">
          {it ? "Installazione completa e altre schede" : "Full install and other boards"} ↗
        </a>
      </div>
      <fieldset disabled={busy} className="flex flex-wrap items-center gap-3">
        {!assets.length ? (
          <button
            type="button"
            className="rounded-lg bg-[#393b43] px-4 py-2"
            onClick={() => void load()}
          >
            {it ? "Carica catalogo DarkMesh" : "Load DarkMesh catalog"}
          </button>
        ) : (
          <>
            <select
              className="max-w-full rounded-lg bg-[#393b43] p-2"
              aria-label="Hardware"
              value={board}
              onChange={(e) => {
                setBoard(e.target.value);
                setAssetName("");
                void choose();
              }}
            >
              <option value="">{it ? "Seleziona scheda" : "Select board"}</option>
              {[...new Set(assets.map((a) => a.target))].sort().map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
            <select
              className="rounded-lg bg-[#393b43] p-2"
              aria-label="Release"
              value={assetName}
              disabled={!board}
              onChange={(e) => {
                setAssetName(e.target.value);
                void choose();
              }}
            >
              <option value="">Release</option>
              {choices.map((a) => (
                <option key={a.name} value={a.name}>
                  {a.tag}
                </option>
              ))}
            </select>
            {selected && (
              <>
                <a className="text-[#85d1cf] underline" href={selected.url}>
                  Download ZIP ↗
                </a>
                {supported && (
                  <button
                    type="button"
                    className="rounded-lg bg-[#393b43] px-4 py-2"
                    onClick={() => void choose(selected)}
                  >
                    {it ? "Prepara aggiornamento" : "Prepare update"}
                  </button>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
      <p>
        {it
          ? "In alternativa apri lo ZIP selezionato o un BIN locale della tua scheda. Sono esclusi factory, OTA helper e filesystem. Salva prima configurazione e chiavi."
          : "Alternatively open the selected ZIP or a local BIN for your board. Factory, OTA helper and filesystem images are excluded. Back up your configuration and keys first."}
      </p>
      {!supported ? (
        <p role="status" className="text-amber-300">
          {it
            ? "Serve Web Serial su HTTPS o localhost. Usa Chrome o Edge desktop."
            : "Requires Web Serial over HTTPS or localhost. Use desktop Chrome or Edge."}
        </p>
      ) : (
        <>
          <input
            type="file"
            accept=".bin,.zip"
            className="w-full file:mr-3 file:rounded-lg file:bg-[#393b43] file:px-4 file:py-2"
            aria-label="Firmware .bin"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f && !f.name.endsWith(".zip")) {
                setBoard("");
                setAssetName("");
              }
              void choose(f);
              e.target.value = "";
            }}
          />
          {file && (
            <div className="space-y-3">
              <strong>
                {file.target} · {file.chip} · {(file.bytes.length / 1048576).toFixed(2)} MiB
              </strong>
              <div className="break-all font-mono text-xs text-zinc-300">SHA-256 {file.sha}</div>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                {it
                  ? "Confermo modello, revisione e provenienza del file. Il chip da solo non identifica la scheda. Non scollegare durante la scrittura."
                  : "I verified the board, revision and file source. The chip alone cannot identify the board. Do not disconnect while writing."}
              </label>
              {serialBusy && (
                <p role="alert">
                  {it ? "Disconnetti prima la radio USB." : "Disconnect the USB radio first."}
                </p>
              )}
              <button
                type="button"
                className="rounded-lg bg-[#b22222] px-4 py-2 disabled:opacity-50"
                onClick={() => void start()}
                disabled={serialBusy || !confirmed || busy}
              >
                {it ? "Seleziona porta e aggiorna" : "Select port and update"}
              </button>
            </div>
          )}
        </>
      )}
      <dialog
        ref={modal}
        onCancel={(e) => e.preventDefault()}
        className="m-auto rounded-xl bg-[#212329] p-6 text-white backdrop:bg-black/70"
      >
        <p>
          {it ? "Mantieni il cavo collegato" : "Keep the cable connected"} · {percent}%
        </p>
        <progress max={100} value={percent} />
      </dialog>
      {error ? (
        <p role="alert" className="break-words text-red-300">
          {error}
        </p>
      ) : (
        !busy &&
        percent === 100 && (
          <p role="status" className="text-[#85d1cf]">
            {it
              ? "Scrittura e verifica SHA-256 completate. Controlla il riavvio della radio."
              : "Write and SHA-256 verification complete. Check that the radio restarts."}
          </p>
        )
      )}
    </div>
  );
}
