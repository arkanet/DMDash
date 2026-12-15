import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDeviceStore } from "@core/stores";
import { DeviceImage } from "@components/generic/DeviceImage";
import {
  Check,
  CloudDownload,
  FileUp,
  HardDrive,
  ScanLine,
  Terminal,
  TriangleAlert,
  Usb,
  ExternalLink,
} from "lucide-react";
import {
  catalog,
  extract,
  application,
  candidates,
  baseBoard,
  validateTarget,
  type Hardware,
  type Asset,
} from "./catalog";
import { probeEsp, update, type Firmware } from "./image";
import { checkDrive, driveCandidates, picker, readDrive, writeDrive, type Drive } from "./uf2";
import { identify, monitor, type Radio } from "./radio";
import {
  api,
  json,
  official,
  officialTargets,
  supportedPlatform,
  versions,
  preview,
  type Target,
  type VersionChoice,
} from "./official";
import { useSerialAccess } from "./useSerialAccess";
import { maintenance, verifiedTool } from "./maintenance";

const primary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[#b22222] hover:bg-[#a42020] text-white px-4 py-2.5 font-semibold disabled:opacity-45 disabled:cursor-not-allowed";
const action =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[#34363d] px-4 py-2.5 text-white hover:bg-[#474954] disabled:opacity-45";
const field =
  "block mt-1.5 rounded-xl border border-[#45474e] bg-[#17191d] p-2.5 w-full min-w-0 text-white";
const card = "min-w-0 space-y-4 rounded-2xl border border-[#393b43] bg-[#212329] p-4 sm:p-5";
const accent = "text-[#85d1cf]";
const sub = "text-sm text-[#c2c3cc]";
const darkApi = "https://api.github.com/repos/emp3r0r7/DarkMesh-Firmware/releases";
function save(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const href = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
function Step({ number, title, ok }: { number: number; title: string; ok?: boolean }) {
  return (
    <h3 className="flex items-center gap-2.5 text-base font-semibold">
      <span className="flex size-7 items-center justify-center rounded-full bg-[#85d1cf]/15 text-sm text-[#85d1cf]">
        {ok ? <Check size={16} /> : number}
      </span>
      {title}
    </h3>
  );
}
function Output({ log }: { log: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [log]);
  return (
    <pre
      ref={ref}
      className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black p-3 text-xs text-[#85d1cf]"
    >
      {log || "…"}
    </pre>
  );
}

export default function WebFlasher() {
  const { i18n } = useTranslation();
  const t = (it: string, en: string) => (i18n.language.startsWith("it") ? it : en);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [hardware, setHardware] = useState<Hardware[]>([]);
  const [releases, setReleases] = useState<VersionChoice[]>([]);
  const [targets, setTargets] = useState<Target[]>([]);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [attempt, retryCatalog] = useState(0);
  const [source, setSource] = useState("DarkMesh");
  const [version, setVersion] = useState("");
  const [board, setBoard] = useState("");
  const [search, setSearch] = useState("");
  const [family, setFamily] = useState("");
  const [file, setFile] = useState<Firmware & { prepareFull?: () => Promise<Firmware> }>();
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState<string | { uf2Version: string }>("");
  const [pr, setPr] = useState("");
  const [readback, setReadback] = useState(true);
  const [clean, setClean] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [erase, setErase] = useState("");
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState(115200);
  const [radio, setRadio] = useState<Radio>();
  const [matches, setMatches] = useState<string[]>([]);
  const [mounted, setMounted] = useState<Drive>();
  const [drive, setDrive] = useState<Drive>();
  const [log, setLog] = useState("");
  const [autoMonitor, setAutoMonitor] = useState(true);
  const [usbNote, setUsbNote] = useState("");
  const [chip, setChip] = useState("");
  const terminal = useRef<HTMLDetailsElement>(null);
  function append(text: string) {
    setLog((v) => (v + text).slice(-65536));
  }
  function showTerminal() {
    if (terminal.current) {
      terminal.current.open = true;
      terminal.current.scrollIntoView({ block: "nearest" });
    }
  }
  async function listen(p: SerialPort, boot = false) {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy("Monitor");
    showTerminal();
    try {
      if (boot) await new Promise((resolve) => setTimeout(resolve, 200));
      if (!ctrl.signal.aborted) {
        append("\nUSB · 115200 baud\n");
        await monitor(p, ctrl.signal, append);
      }
    } catch (e) {
      append("\n" + String(e) + "\n");
      if (!boot) throw e;
      setError((prev) =>
        [
          prev,
          t(
            "Porta del monitor non disponibile dopo il riavvio. Riapri la porta USB.",
            "Boot monitor unavailable. Reopen the USB port.",
          ),
        ]
          .filter(Boolean)
          .join(" "),
      );
      port.current = undefined;
      setRadio(undefined);
    } finally {
      abort.current = undefined;
    }
  }
  const [refresh, reload] = useState(0);
  const [hardwareFailed, setHardwareFailed] = useState(false);
  const [assetsFailed, setAssetsFailed] = useState(false);
  const port = useRef<SerialPort | undefined>(undefined);
  const abort = useRef<AbortController | undefined>(undefined);
  const modal = useRef<HTMLDialogElement>(null);
  const serialBusy = useDeviceStore((s) =>
    s.savedConnections.some(
      (c) => c.type === "serial" && !["disconnected", "online", "error"].includes(c.status),
    ),
  );
  const access = useSerialAccess();
  const serial = access.state === "ready";
  const canChoose = access.state === "empty" || access.state === "unknown";
  // A bootloader can disappear during a write. Never tear down an active
  // operation, but discard its old handle and approval before any next write.
  useEffect(() => {
    if (busy) return;
    if (!serial && !drive) {
      setConfirmed(false);
      setErase("");
    }
    if (!port.current) return;
    if (access.state !== "blocked" && (!access.ports || access.ports.includes(port.current)))
      return;
    port.current = undefined;
    setRadio(undefined);
    setChip("");
    setUsbNote("");
    setMatches([]);
    setConfirmed(false);
    setErase("");
  }, [access.ports, access.state, busy, drive, serial]);
  const usb = serial && !serialBusy;
  const dark = source === "DarkMesh";
  const vh = releases.find((r) => r.version === version);
  const info = (b: string) =>
    hardware.find((h) => h.platformioTarget === b) ??
    hardware.find((h) => h.platformioTarget === baseBoard(b));
  const meta = info(board);
  const target = targets.find((a) => a.board === board);
  const arch = (b: string) =>
    info(b)?.architecture ??
    (!dark ? targets.find((a) => a.board === b)?.platform : undefined) ??
    "";
  const isUf2 = (name: string) => /^(nrf|rp)/i.test(name);
  const detected = (radio || mounted) && matches.length > 0;
  const allow = (b: string) => !detected || matches.some((v) => baseBoard(v) === baseBoard(b));
  // The registry remains selectable while a release is loading or has no manifest.
  // Downloads, however, always require the exact board in this release.
  const boards = dark
    ? assets.map((a) => a.target)
    : targets.length
      ? targets.map((t) => t.board)
      : hardware.filter((h) => supportedPlatform(h.architecture)).map((h) => h.platformioTarget);
  const warning = [hardwareFailed && "Hardware API", dark && assetsFailed && "DarkMesh API"]
    .filter(Boolean)
    .join(" · ");
  const list = [...new Set(boards)]
    .filter(
      (b) =>
        allow(b) &&
        (!chip ||
          !arch(b) ||
          arch(b).toLowerCase().replace("-", "") === chip.toLowerCase().replace("-", "")) &&
        (!family || arch(b).startsWith(family)) &&
        (b + " " + (info(b)?.displayName ?? ""))
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    )
    .sort();
  const choices = assets.filter((a) => a.target === board);
  const asset = choices.find((a) => a.tag === version) ?? (!version ? choices[0] : undefined);
  const ver = dark ? asset?.tag.slice(1) : version;
  const format = arch(board) ? (isUf2(arch(board)) ? ".uf2" : ".bin") : ".bin / .uf2";
  const expected = "firmware-" + (board || "<target>") + "-" + (ver || "x.y.z.hash") + format;
  const officialUrl =
    "https://flasher.meshtastic.org/" + (board ? "?device=" + encodeURIComponent(board) : "");
  useEffect(() => {
    let active = true;
    setHardwareFailed(false);
    setAssetsFailed(false);
    void json<Hardware[]>(api + "/resource/deviceHardware")
      .then((items) => {
        if (!active) return;
        if (Array.isArray(items) && items.length) setHardware(items);
        else setHardwareFailed(true);
      })
      .catch(() => {
        if (active) setHardwareFailed(true);
      });
    void json<Parameters<typeof catalog>[0]>(darkApi)
      .then(catalog)
      .then((items) => {
        if (!active) return;
        if (items.length) setAssets(items);
        else setAssetsFailed(true);
      })
      .catch(() => {
        if (active) setAssetsFailed(true);
      });
    return () => {
      active = false;
      abort.current?.abort();
    };
  }, [refresh]);
  function reset() {
    setFile(undefined);
    setFrom("");
    setDrive(undefined);
    setConfirmed(false);
    setErase("");
    setClean(false);
    setError("");
    setStatus("");
    setProgress(0);
  }
  function select(b: string) {
    reset();
    setBoard(b);
    if (dark) setVersion("");
  }
  function clearDetection() {
    setUsbNote("");
    setChip("");
    setRadio(undefined);
    setMounted(undefined);
    port.current = undefined;
    setMatches([]);
    setFamily("");
    setSearch("");
    select("");
  }
  async function run(label: string, task: () => Promise<void>) {
    if (busy) return;
    setError("");
    setStatus("");
    setBusy(label);
    try {
      await task();
    } catch (e) {
      setError(
        (e as Error).name === "NotFoundError"
          ? t(
              "Selezione annullata o INFO_UF2.TXT assente.",
              "Selection cancelled or INFO_UF2.TXT missing.",
            )
          : String(e),
      );
    } finally {
      setBusy("");
    }
  }
  // Catalogue requests must not disable the USB controls or the hardware picker.
  // A late response from another source/release must never enable a download.
  useEffect(() => {
    if (dark || releases.length) return;
    let active = true;
    void versions()
      .then((items) => {
        if (!active) return;
        if (!items.length) throw Error("Meshtastic API");
        setReleases(items);
        setVersion(items[0]!.version);
      })
      .catch(() => {
        if (active) setCatalogFailed(true);
      });
    return () => {
      active = false;
    };
  }, [dark, releases.length, attempt]);
  useEffect(() => {
    if (dark || !vh) return;
    let active = true;
    void officialTargets(vh)
      .then((items) => {
        if (active) setTargets(items);
      })
      .catch(() => {
        if (active) setCatalogFailed(true);
      });
    return () => {
      active = false;
    };
  }, [dark, vh, attempt]);
  function changeRelease(next: string) {
    reset();
    setTargets([]);
    setCatalogFailed(false);
    setVersion(next);
  }
  function changeSource(next: string) {
    if (next === source) return;
    changeRelease("");
    setSource(next);
    setReleases([]);
    setSearch("");
    setFamily("");
  }
  function choosePort() {
    if (!canChoose || serialBusy) return;
    void run("USB", async () => {
      const selected = await access.request();
      port.current = selected;
      setConfirmed(false);
      setErase("");
      setUsbNote(
        t(
          "Porta autorizzata. Puoi rilevare il modello o aprire il monitor.",
          "Port authorized. You can detect the board or open the monitor.",
        ),
      );
    });
  }
  function find(rom = false) {
    if (!usb) return;
    const selected = port.current;
    clearDetection();
    void run("USB", async () => {
      let label = "USB";
      try {
        const p = selected ?? (await access.request());
        const ids = p.getInfo?.();
        if (ids?.usbVendorId)
          label +=
            " · " +
            [ids.usbVendorId, ids.usbProductId]
              .map((v) => v?.toString(16).padStart(4, "0"))
              .join(":");
        if (rom) {
          setUsbNote(label + " · " + t("Lettura chip ESP…", "Reading ESP chip…"));
          setLog("");
          const name = await probeEsp(p, append);
          setChip(name);
          setFamily("esp");
          port.current = p;
          setUsbNote(
            label +
              " · " +
              name +
              " · " +
              t(
                "Seleziona modello e variante. Il chip da solo non identifica la scheda.",
                "Choose the model and variant. The chip alone cannot identify the board.",
              ),
          );
          return;
        }
        const r = await identify(p, undefined, (n) =>
          setUsbNote(
            label +
              " · 115200 · " +
              t("Richiesta dati radio", "Requesting radio data") +
              " " +
              n +
              "/4…",
          ),
        );
        const options = candidates(hardware, r);
        if (!options.length)
          throw Error(
            "hwModel " +
              r.hw +
              " · " +
              t("Seleziona la scheda manualmente", "Select the board manually"),
          );
        port.current = p;
        setRadio(r);
        setMatches(options);
        setUsbNote(label + " · " + t("Radio rilevata", "Radio detected"));
        if (options.length === 1) select(options[0]!);
      } catch (e) {
        const err = e as Error;
        const reason =
          err.name === "NotFoundError"
            ? t(
                "Selezione annullata. Se la porta non compare, controlla il cavo dati e il driver USB.",
                "Selection cancelled. If no port appears, check the data cable and USB driver.",
              )
            : err.message === "USB · metadata"
              ? t(
                  "Nessuna risposta DarkMesh/Meshtastic. Avvia la radio senza BOOT e verifica che la seriale sia abilitata. Per un ESP vuoto o in bootloader usa «Leggi chip ESP».",
                  "No DarkMesh/Meshtastic response. Start without BOOT and check serial is enabled. For a blank ESP or bootloader use Read ESP chip.",
                )
              : err.name === "NetworkError" || err.message === "USB busy"
                ? t(
                    "Chiudi gli altri programmi o schede che usano la porta. ",
                    "Close other tabs or apps using this port. ",
                  ) + err.message
                : String(e);
        setUsbNote(label + " · " + reason);
      }
    });
  }
  function detectDrive() {
    clearDetection();
    void run("UF2", async () => {
      const volume = await readDrive(await picker!({ id: "uf2-drive", mode: "readwrite" }));
      const names = [
        ...new Set([
          ...assets.map((a) => a.target),
          ...targets.map((t) => t.board),
          ...hardware.map((h) => h.platformioTarget),
        ]),
      ];
      const options = driveCandidates(volume.info, names);
      setMounted(volume);
      setMatches(options);
      if (options.length === 1) select(options[0]!);
      else if (!options.length) setFamily(/rp2|pico/i.test(volume.info.id) ? "rp" : "nrf");
    });
  }
  function toggleErase(enabled: boolean) {
    setConfirmed(false);
    setErase("");
    setStatus("");
    setError("");
    setProgress(0);
    if (!file || !enabled) {
      if (file) setFile({ ...file, install: undefined, flashBytes: undefined });
      setClean(enabled);
      return;
    }
    const prepare = file.prepareFull;
    if (!prepare) return;
    void run("Erase device", async () => {
      const next = await prepare();
      if (
        !next.install ||
        next.sha !== file.sha ||
        next.target !== file.target ||
        next.chip !== file.chip
      )
        throw Error("Erase device · firmware ≠ " + file.name);
      setFile({ ...next, prepareFull: prepare });
      setClean(true);
    });
  }
  function ready(image: Firmware, origin: string, prepareFull?: () => Promise<Firmware>) {
    if (clean !== !!image.install) throw Error("Erase device · ZIP / manifest");
    if (chip && chip !== image.chip) throw Error(chip + " ≠ " + image.chip);
    if (!allow(image.target)) throw Error("USB ≠ " + image.target);
    validateTarget(image, board, info(image.target));
    if (mounted) checkDrive(mounted.info, image);
    setBoard(image.target);
    setFile({ ...image, prepareFull: isUf2(image.chip) ? undefined : prepareFull });
    setFrom(origin);
    setConfirmed(false);
    setErase("");
    setDrive(mounted);
    setProgress(0);
  }
  function local(files: FileList) {
    if (busy || !files.length) return;
    reset();
    setClean(clean);
    const f = files[0]!;
    void run("File", async () => {
      if (files.length !== 1 || !f.size || f.size > 16 * 1024 * 1024)
        throw Error("1 × BIN / UF2 / ZIP · max 16 MiB");
      const bytes = new Uint8Array(await f.arrayBuffer());
      const matched = assets.find((a) => a.name === f.name);
      if (clean && (!dark || !matched))
        throw Error(
          t(
            "Erase device richiede lo ZIP originale DarkMesh oppure Prepara firmware.",
            "Erase device requires the original DarkMesh ZIP or Prepare firmware.",
          ),
        );
      const image = /\.zip$/i.test(f.name)
        ? await extract(bytes, matched, board, clean)
        : await application(f.name, bytes);
      ready(
        image,
        matched ? "DarkMesh · ZIP SHA-256" : t("File locale", "Local file"),
        matched && dark ? () => extract(bytes, matched, image.target, true) : undefined,
      );
      if (dark) setVersion(matched?.tag ?? "");
    });
  }
  function pull() {
    setFile(undefined);
    setDrive(undefined);
    setConfirmed(false);
    setErase("");
    setProgress(0);
    void run("Download", async () => {
      if (dark && asset) {
        const r = await fetch(
          "/api/firmware?" + new URLSearchParams({ tag: asset.tag, asset: asset.name }),
          { signal: AbortSignal.timeout(35000) },
        );
        if (!r.ok || !r.headers.get("content-type")?.includes("application/zip"))
          throw Error(t("Scarica lo ZIP e trascinalo qui.", "Download ZIP and drop it here."));
        const bytes = new Uint8Array(await r.arrayBuffer());
        ready(await extract(bytes, asset, board, clean), "DarkMesh · ZIP SHA-256", () =>
          extract(bytes, asset, board, true),
        );
      } else if (!dark && vh && target) {
        ready(
          await official(vh, target, clean),
          (vh.build ? vh.label : "Meshtastic") + " · Manifest MD5",
          () => official(vh, target, true),
        );
      }
    });
  }
  function write() {
    if (
      !file ||
      clean !== !!file.install ||
      !confirmed ||
      busy ||
      serialBusy ||
      (!uf && !usb) ||
      (file.install && erase !== board)
    )
      return;
    void run("Flash", async () => {
      const prevent = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = true;
      };
      window.addEventListener("beforeunload", prevent);
      let bootPort: SerialPort | undefined;
      setLog("");
      try {
        const p = uf ? null : (port.current ?? (await access.request()));
        modal.current?.showModal();
        setProgress(0);
        if (uf && drive) {
          // A handle to a rebooted volume must not be used for a second copy.
          setDrive(undefined);
          setMounted(undefined);
          const outcome = await writeDrive(drive, file);
          port.current = undefined;
          setRadio(undefined);
          setUsbNote("");
          setMatches([]);
          if (outcome.state === "disconnected") {
            append("UF2 · " + outcome.phase + " · " + String(outcome.error) + "\n");
            setStatus({
              uf2Version: file.name.slice(("firmware-" + file.target + "-").length, -4),
            });
          } else {
            setStatus(
              t(
                "UF2 copiato. Verifica la versione dopo il riavvio.",
                "UF2 copied. Verify firmware after reboot.",
              ),
            );
          }
        } else if (p) {
          append(file.target + " · " + speed + " baud\n");
          if (radio) {
            const r = await identify(p);
            if (r.num !== radio.num || r.target !== radio.target || r.hw !== radio.hw)
              throw Error("Radio ID");
          }
          const result = await update(p, file, setProgress, speed, append, readback);
          if (autoMonitor) bootPort = p;
          // The installed variant or node ID can change after a clean install.
          port.current = undefined;
          setRadio(undefined);
          setUsbNote("");
          setChip("");
          setMatches([]);
          if (result === "unverified") {
            const message = t(
              "Scrittura completata, verifica non riuscita. Riavvio richiesto. Controlla il log e la versione sulla radio.",
              "Write completed, verification unavailable. Reset requested. Check the log and firmware version.",
            );
            append(message + "\n");
            setError(message);
          } else {
            setStatus(
              t("Scrittura verificata con ", "Write verified with ") +
                result +
                t(". Riavvio richiesto.", ". Reset requested."),
            );
          }
        }
      } catch (e) {
        append("\n" + String(e) + "\n");
        if (uf && e instanceof DOMException) {
          setError(
            t(
              "Copia UF2 non riuscita. Controlla l’unità e i permessi, poi selezionala di nuovo.",
              "UF2 copy failed. Check the drive and permissions, then select the drive again.",
            ) +
              " (" +
              e.name +
              ")",
          );
        } else throw e;
      } finally {
        modal.current?.close();
        if (!isUf2(file.chip)) showTerminal();
        setConfirmed(false);
        setErase("");
        window.removeEventListener("beforeunload", prevent);
      }
      if (bootPort) await listen(bootPort, true);
    });
  }
  function tools(boot: boolean) {
    if (!file || !drive) return;
    void run("UF2", async () => {
      const a = await maintenance(drive.info, file.target, file.chip, boot);
      if (
        window.confirm(
          t(
            "Scaricare il file di manutenzione? Copialo solo se necessario. Può cancellare tutti i dati o sostituire il bootloader.",
            "Download maintenance image? Copy only if necessary. It may erase all data or replace the bootloader.",
          ) +
            "\n" +
            drive.info.id +
            " · " +
            a.fileName,
        )
      )
        save(a.fileName, await verifiedTool(a));
    });
  }
  const uf = file && isUf2(file.chip);
  const eraseControl = (
    <div className="space-y-1 rounded-xl border border-[#45474e] bg-[#191b20] p-3">
      <label className="flex items-center gap-2 font-semibold">
        <input
          type="checkbox"
          className="size-4 accent-[#b22222]"
          checked={clean}
          disabled={
            file
              ? !file.prepareFull
              : !board ||
                isUf2(arch(board)) ||
                (dark ? !asset : !target?.platform.startsWith("esp32"))
          }
          onChange={(e) => toggleErase(e.target.checked)}
        />
        Erase device
      </label>
      <p className={clean ? "text-sm text-amber-300" : sub}>
        {file && !file.prepareFull && !uf
          ? t(
              "Per cancellare la flash serve lo ZIP DarkMesh verificato o il firmware completo dal catalogo. Il solo BIN non contiene il bootloader.",
              "Use a verified DarkMesh ZIP or full catalog firmware to erase. An application BIN lacks the bootloader.",
            )
          : uf || isUf2(arch(board))
            ? t(
                "UF2 · seleziona il volume al punto 3 per scaricare il file di cancellazione separato.",
                "UF2 · select a drive in step 3 to download the separate erase image.",
              )
            : !board
              ? t(
                  "Seleziona una scheda ESP32 per abilitare la cancellazione completa.",
                  "Choose an ESP32 board to enable full erase.",
                )
              : clean
                ? t(
                    "Elimina configurazione e chiavi. Salva un backup. Richiede conferma al punto 3.",
                    "Deletes settings and keys. Back up first. Confirmation required in step 3.",
                  )
                : t(
                    "Se attivo, cancella tutta la flash prima di installare il firmware. Se disattivo, aggiorna solo l’applicazione.",
                    "Erase all flash before installation. Leave off to update only the application.",
                  )}
      </p>
      {clean && dark && (
        <p className={sub}>
          {t(
            "ZIP DarkMesh verificato · factory + LittleFS. La partizione OTA secondaria resterà vuota.",
            "Verified DarkMesh ZIP · factory + LittleFS. The secondary OTA partition will remain empty.",
          )}
        </p>
      )}
    </div>
  );
  return (
    <section className="space-y-4 text-sm text-[#f2eff3]">
      <fieldset disabled={!!busy} className="min-w-0 space-y-4 disabled:opacity-80">
        <div className="grid gap-4 lg:grid-cols-2">
          <div className={card}>
            <Step number={1} title={t("Scegli la radio", "Choose device")} ok={!!board} />
            <div className="flex flex-wrap gap-2">
              {canChoose && (
                <button className={primary} disabled={serialBusy} onClick={choosePort}>
                  <Usb size={17} /> {t("Seleziona porta USB", "Select USB port")}
                </button>
              )}
              {serial && (
                <button className={primary} disabled={!usb} onClick={() => find()}>
                  <ScanLine size={17} />
                  {t("Rileva via USB", "Auto-detect USB")}
                </button>
              )}
              {picker && (
                <button className={action} onClick={detectDrive}>
                  <HardDrive size={16} />
                  {t("Rileva unità UF2", "Detect UF2 drive")}
                </button>
              )}
              {serial && (
                <button className={action} disabled={!usb} onClick={() => find(true)}>
                  <Usb size={16} /> {t("Leggi chip ESP", "Read ESP chip")}
                </button>
              )}
              {(radio || board || mounted || usbNote) && (
                <button className={action} onClick={clearDetection}>
                  {t("Cambia radio", "Change device")}
                </button>
              )}
            </div>
            {access.state === "checking" && (
              <p role="status" className={sub}>
                {t("Verifica porte USB…", "Checking USB ports…")}
              </p>
            )}
            {access.state === "unavailable" && (
              <p className={sub}>
                {t(
                  "Web Serial non disponibile. Per la seriale usa un browser compatibile via HTTPS. Puoi comunque preparare e scaricare i file.",
                  "Web Serial unavailable. Use a compatible browser over HTTPS for serial access. You can still prepare and download files.",
                )}
              </p>
            )}
            {access.state === "blocked" && (
              <p role="alert" className={sub}>
                {t(
                  "Accesso seriale bloccato dal browser. Controlla i permessi del sito.",
                  "Serial access blocked by the browser. Check site permissions.",
                )}{" "}
                <button className="underline" onClick={access.retry}>
                  {t("Riprova", "Retry")}
                </button>
              </p>
            )}
            {canChoose && !serialBusy && (
              <p role="status" className={sub}>
                {access.state === "empty"
                  ? t(
                      "Nessuna porta autorizzata disponibile. Collega la radio e seleziona la porta.",
                      "No authorized port available. Connect the radio and select its port.",
                    )
                  : t(
                      "Impossibile elencare le porte. Prova a selezionare la radio.",
                      "Could not list ports. Try selecting the radio.",
                    )}
              </p>
            )}
            {(serial || canChoose) && serialBusy && (
              <p role="alert">
                {t("Prima disconnetti la radio USB.", "Disconnect the USB device first.")}
              </p>
            )}
            {usbNote && (
              <p role="status" className="break-words rounded-xl bg-[#17191d] p-3 text-[#85d1cf]">
                {usbNote}
              </p>
            )}
            {mounted && (
              <p className={accent}>
                UF2 · {mounted.info.id} · {mounted.info.version}{" "}
                {!board && matches.length !== 1 && t(" · Scegli la variante", " · Select variant")}
              </p>
            )}
            {radio && (
              <div className={accent}>
                USB · {radio.target || "hwModel " + radio.hw} · {radio.version}
                {!board &&
                  matches.length > 1 &&
                  " · " + t("Scegli la variante", "Choose a variant")}
              </div>
            )}
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <input
                aria-label={t("Cerca scheda", "Search board")}
                className={field}
                type="search"
                placeholder={t("Cerca per nome o modello", "Search by name or model")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                aria-label={t("Famiglia", "Family")}
                className={field}
                value={family}
                onChange={(e) => setFamily(e.target.value)}
              >
                <option value="">{t("Tutte", "All")}</option>
                <option value="esp">ESP32</option>
                <option value="nrf">nRF52</option>
                <option value="rp">RP2040</option>
              </select>
            </div>
            <label className="block">
              Hardware
              <select
                aria-label="Hardware"
                className={field}
                value={board}
                onChange={(e) => select(e.target.value)}
              >
                <option value="">
                  {t("Seleziona scheda", "Select device")} ({list.length})
                </option>
                {board && !list.includes(board) && <option value={board}>{board}</option>}
                {list.map((b) => (
                  <option key={b} value={b}>
                    {b} {arch(b) && " · " + arch(b)}
                  </option>
                ))}
              </select>
            </label>
            {!dark && (
              <p className={sub}>
                {targets.length
                  ? "Meshtastic · " + version
                  : t("Registro hardware Meshtastic", "Meshtastic hardware registry")}
                {" · "}
                {list.length} {t("schede", "boards")}
              </p>
            )}
            {board ? (
              <div className="flex items-center gap-3 break-words">
                {meta && (
                  <DeviceImage deviceType={meta.hwModelSlug} className="size-14 object-contain" />
                )}
                <div>
                  <strong>{meta?.displayName ?? board}</strong>
                  <p className={accent}>
                    {board} · {arch(board)} {meta?.softDevice && "· S140 " + meta.softDevice}
                  </p>
                </div>
              </div>
            ) : (
              serial && (
                <p className={sub}>
                  {t(
                    "Avvia la radio senza BOOT per rilevare il modello. «Leggi chip ESP» riavvia la scheda senza scrivere sulla flash.",
                    "Start without BOOT to detect the model. Read ESP chip resets the device without writing flash.",
                  )}
                </p>
              )
            )}
          </div>
          <div className={card}>
            <Step number={2} title={t("Seleziona firmware", "Select firmware")} ok={!!file} />
            <div className="flex gap-1 rounded-xl bg-[#15161b] p-1">
              {["DarkMesh", "Meshtastic"].map((s) => (
                <button
                  key={s}
                  aria-pressed={source === s}
                  className="flex-1 rounded-lg px-2 py-2 font-semibold text-[#c2c3cc] aria-pressed:bg-[#354747] aria-pressed:text-[#a3f0e9]"
                  onClick={() => changeSource(s)}
                >
                  {s}
                </button>
              ))}
            </div>
            <label className="block">
              Release
              <select
                aria-label="Release"
                className={field}
                disabled={dark ? !choices.length : !releases.length}
                value={dark ? (asset?.tag ?? "") : version}
                onChange={(e) => changeRelease(e.target.value)}
              >
                {dark ? (
                  choices.length ? (
                    choices.map((c) => <option key={c.tag}>{c.tag}</option>)
                  ) : (
                    <option value="">
                      {board
                        ? t("Scheda non disponibile", "Device unavailable")
                        : t("Scegli prima la scheda", "Select a board first")}
                    </option>
                  )
                ) : !releases.length ? (
                  <option value="">
                    {catalogFailed
                      ? t("Catalogo non disponibile", "Catalog unavailable")
                      : t("Caricamento…", "Loading…")}
                  </option>
                ) : (
                  releases.map((r) => (
                    <option key={r.label} value={r.version}>
                      {r.label}
                    </option>
                  ))
                )}
              </select>
            </label>
            {!dark && !targets.length && (
              <div role="status" className={sub}>
                {catalogFailed ? (
                  <>
                    {t(
                      "Catalogo della release non disponibile. Puoi scegliere un’altra release o caricare un file locale.",
                      "Release catalog unavailable. Choose another release or load a local file.",
                    )}{" "}
                    <button
                      className="underline"
                      onClick={() => {
                        setCatalogFailed(false);
                        retryCatalog((n) => n + 1);
                      }}
                    >
                      {t("Riprova", "Retry")}
                    </button>
                  </>
                ) : (
                  t("Caricamento schede Meshtastic…", "Loading Meshtastic boards…")
                )}
              </div>
            )}
            {!dark && board && targets.length > 0 && !target && (
              <p role="status" className="break-words text-amber-300">
                {board} ·{" "}
                {t(
                  "Scheda assente in questa release. Cambia release o scheda.",
                  "Board unavailable in this release. Change release or board.",
                )}
              </p>
            )}
            {!dark && (
              <details>
                <summary className="cursor-pointer">
                  Meshtastic · {t("Build di prova da PR", "Pull request build")}
                </summary>
                <div className="mt-2 flex gap-2">
                  <input
                    inputMode="numeric"
                    placeholder="PR #"
                    aria-label="PR #"
                    value={pr}
                    className={field}
                    onChange={(e) => setPr(e.target.value)}
                  />
                  <button
                    className={action}
                    disabled={!pr}
                    onClick={() =>
                      void run("PR", async () => {
                        reset();
                        const build = await preview(pr);
                        setReleases((old) => [
                          build,
                          ...old.filter((r) => !r.build && r.version !== build.version),
                        ]);
                        changeRelease(build.version);
                      })
                    }
                  >
                    {t("Carica", "Load")}
                  </button>
                </div>
              </details>
            )}
            {!dark && vh?.build && (
              <p className="text-amber-300">
                {t(
                  "Build non revisionata. Verifica autore e commit prima di procedere.",
                  "Unreviewed build. Verify the author and commit first.",
                )}{" "}
                <a
                  className="underline"
                  target="_blank"
                  rel="noopener noreferrer"
                  href={"https://github.com/meshtastic/firmware/pull/" + vh.build.pr.number}
                >
                  PR #{vh.build.pr.number}
                </a>
              </p>
            )}
            {!dark && vh?.notes && (
              <details>
                <summary>{t("Note di rilascio", "Release notes")}</summary>
                <p className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-words">
                  {vh.notes}
                </p>
              </details>
            )}
            {serial && eraseControl}
            <div className="flex flex-wrap gap-2">
              <button className={primary} onClick={pull} disabled={dark ? !asset : !target || !vh}>
                <CloudDownload size={17} />
                {t("Prepara firmware", "Prepare firmware")}
              </button>
              {dark && asset && (
                <a className={action} href={asset.url}>
                  ZIP <ExternalLink size={14} />
                </a>
              )}
            </div>
            <div className={sub}>
              {t("File atteso dal catalogo", "Expected catalog file")}
              <code className="block break-all pt-1 text-[#85d1cf]">
                {clean && dark ? asset?.name : expected}
              </code>
              {clean && !dark && <p>+ .factory.bin · OTA · LittleFS</p>}
            </div>
          </div>
        </div>
        {warning && (
          <p className={sub}>
            {warning} ·{" "}
            <button className="underline" onClick={() => reload((v) => v + 1)}>
              {t("Riprova", "Retry")}
            </button>
          </p>
        )}
        <label
          className={
            "flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed p-5 text-center " +
            (drag
              ? "border-[#85d1cf] bg-[#283839]"
              : "border-[#646873] bg-[#1a1c21] hover:border-[#85d1cf] focus-within:ring-2")
          }
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(!busy);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            local(e.dataTransfer.files);
          }}
        >
          <FileUp className={accent} size={24} />
          <strong>
            {t("Trascina qui il firmware o scegli un file", "Drop firmware here or choose a file")}
          </strong>
          <span className="max-w-full break-all text-[#c2c3cc]">
            {clean &&
              (dark
                ? asset?.name
                : t(
                    "Usa Prepara firmware per l’installazione completa Meshtastic.",
                    "Use Prepare firmware for a full Meshtastic installation.",
                  ))}
            {!clean && format !== ".uf2" && (
              <span className="block">
                ESP32 · firmware-{board || "<target>"}-x.y.z.hash.bin · ESP-IDF 0xE9 · OTA_0 0x10000
              </span>
            )}
            {!clean && format !== ".bin" && (
              <span className="block">
                {arch(board) || "nRF52840 / RP2040"} · firmware-{board || "<target>"}-x.y.z.hash.uf2
              </span>
            )}
          </span>
          {!clean && (
            <span className="text-xs text-[#b8b7c1]">
              {t(
                "Anche ZIP con una sola immagine compatibile. Esclusi factory, LittleFS, OTA, erase e bootloader. Max 16 MiB.",
                "ZIP with a single matching application also accepted. No factory, LittleFS, OTA, erase or bootloader. Max 16 MiB.",
              )}
            </span>
          )}
          <input
            type="file"
            className="sr-only"
            aria-label="Firmware .bin .uf2 .zip"
            accept={
              clean
                ? ".zip"
                : format === ".bin"
                  ? ".bin,.zip"
                  : format === ".uf2"
                    ? ".uf2,.zip"
                    : ".bin,.uf2,.zip"
            }
            onChange={(e) => {
              if (e.target.files) local(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        <div className={card}>
          <Step number={3} title={t("Verifica e installa", "Review and install")} />
          {file ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <strong className="break-all">{file.name}</strong>
                  <p className={accent}>
                    {from} · {file.chip} · {(file.bytes.length / 1048576).toFixed(2)} MiB
                  </p>
                </div>
                <button className={action} onClick={() => save(file.name, file.bytes)}>
                  {t("Scarica", "Download")} {uf ? "UF2" : "BIN"}
                </button>
              </div>
              <details className="break-all text-xs text-[#b8b7c1]">
                <summary>SHA-256 · {file.sha.slice(0, 16)}…</summary>
                <code>{file.sha}</code>
                {file.install?.map((p) => (
                  <p key={p.name}>
                    {p.name} · 0x{p.address.toString(16)} · {p.sha}
                  </p>
                ))}
              </details>
              {uf ? (
                <div className="space-y-3 rounded-xl bg-[#17191d] p-4">
                  <p>
                    {file.chip === "RP2040"
                      ? t(
                          "Collega il Pico tenendo premuto BOOTSEL.",
                          "Hold BOOTSEL and connect the Pico.",
                        )
                      : t(
                          "Entra in DFU dalla radio rilevata o premi RESET due volte in rapida successione.",
                          "Enter DFU on the detected radio or quickly press RESET twice.",
                        )}{" "}
                    {t(
                      "Seleziona il volume USB con INFO_UF2.TXT oppure copia manualmente il file UF2 scaricato nella sua radice. La radio si riavvia da sola.",
                      "Select the USB drive with INFO_UF2.TXT or copy the downloaded UF2 to its root. The radio reboots automatically.",
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {serial && file.chip === "nRF52840" && radio && port.current && (
                      <button
                        className={action}
                        disabled={!usb}
                        onClick={() =>
                          void run("DFU", async () => {
                            await identify(port.current!, radio);
                            setStatus(
                              t(
                                "DFU richiesto. Attendi il volume USB.",
                                "DFU requested. Wait for the USB drive.",
                              ),
                            );
                          })
                        }
                      >
                        <Usb size={16} /> {t("Entra in DFU", "Enter DFU")}
                      </button>
                    )}
                    {picker && (
                      <button
                        className={action}
                        onClick={() =>
                          void run("UF2", async () => {
                            setDrive(undefined);
                            setConfirmed(false);
                            const current = await readDrive(
                              await picker!({ id: "uf2-drive", mode: "readwrite" }),
                            );
                            checkDrive(current.info, file);
                            setDrive(current);
                            if (mounted) setMounted(current);
                          })
                        }
                      >
                        <HardDrive size={16} />
                        {t("Seleziona unità UF2", "Select UF2 drive")}
                      </button>
                    )}
                  </div>
                  {drive && (
                    <>
                      <p className={accent}>
                        {drive.info.id} · {drive.info.model} · {drive.info.version}{" "}
                        {drive.info.sd && " · S140 " + drive.info.sd}
                      </p>
                      <details>
                        <summary>
                          {t("Manutenzione · solo download", "Maintenance · download only")}
                        </summary>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button className={action} onClick={() => tools(false)}>
                            Factory erase UF2
                          </button>
                          {file.chip === "nRF52840" && (
                            <button className={action} onClick={() => tools(true)}>
                              Bootloader UF2
                            </button>
                          )}
                        </div>
                      </details>
                    </>
                  )}
                </div>
              ) : (
                serial && (
                  <label className="block max-w-60">
                    USB · baud
                    <select
                      className={field}
                      value={speed}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                    >
                      {[115200, 230400, 460800, 921600].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                )
              )}
              {serial && !uf && (
                <>
                  {eraseControl}
                  <div className="space-y-1 rounded-xl border border-[#45474e] bg-[#191b20] p-3">
                    <label className="flex items-center gap-2 font-semibold">
                      <input
                        type="checkbox"
                        className="size-4 accent-[#b22222]"
                        checked={readback}
                        onChange={(e) => {
                          setReadback(e.target.checked);
                          setConfirmed(false);
                          setErase("");
                        }}
                      />
                      {t("Verifica SHA-256 dopo la scrittura", "Verify SHA-256 after writing")}
                    </label>
                    <p className={sub}>
                      {readback
                        ? t(
                            "Rilegge la flash via USB. Disattiva per la verifica rapida MD5 sul chip.",
                            "Reads back the flash over USB. Turn off for fast on-chip MD5 verification.",
                          )
                        : t(
                            "Verifica rapida MD5 sul chip. I controlli sul file prima della scrittura restano attivi.",
                            "Fast on-chip MD5 verification. File checks before writing remain active.",
                          )}
                    </p>
                  </div>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={autoMonitor}
                      onChange={(e) => setAutoMonitor(e.target.checked)}
                    />
                    {t(
                      "Apri il monitor seriale dopo il flash",
                      "Open serial monitor after flashing",
                    )}{" "}
                    · 115200 baud
                  </label>
                </>
              )}
              {serial && file.install && (
                <label className="block text-red-300">
                  {t(
                    "Cancella tutta la flash, comprese le chiavi. Per confermare digita",
                    "Erase the whole flash including keys. Type to confirm",
                  )}{" "}
                  <strong>{board}</strong>
                  <input
                    autoComplete="off"
                    className={field}
                    value={erase}
                    onChange={(e) => setErase(e.target.value)}
                  />
                </label>
              )}
              {(uf ? picker : serial) && (
                <>
                  <label className="flex items-start gap-2">
                    <input
                      className="mt-1"
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {t(
                      "Confermo modello, revisione e provenienza del file. Ho salvato configurazione e chiavi.",
                      "I verified the board, revision and file source and backed up configuration and keys.",
                    )}
                  </label>
                  <button
                    className={primary}
                    onClick={write}
                    disabled={
                      !confirmed ||
                      !!(file.install && erase !== board) ||
                      serialBusy ||
                      (uf ? !drive : !usb)
                    }
                  >
                    <Usb size={16} />
                    {uf
                      ? t("Copia UF2 sulla radio", "Copy UF2 to device")
                      : file.install
                        ? t("Cancella e installa", "Erase and install")
                        : t("Aggiorna via USB", "Update via USB")}
                  </button>
                </>
              )}
            </>
          ) : (
            <p className={sub}>
              {t(
                "Prepara un firmware dal catalogo o carica un file locale per controllare immagine e modello.",
                "Prepare catalog firmware or open a local file to check the image and device.",
              )}
            </p>
          )}
        </div>
      </fieldset>
      {busy && (
        <p role="status" className={accent}>
          {busy}…
        </p>
      )}
      {error && (
        <p role="alert" className="break-words rounded-xl bg-red-950 p-3 text-red-200">
          {error}
        </p>
      )}
      {typeof status === "object" ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-orange-400/40 bg-orange-950/60 p-4 text-orange-200"
        >
          <TriangleAlert aria-hidden="true" className="size-5 shrink-0 text-orange-400" />
          <div className="min-w-0 space-y-1">
            <strong>
              {t(
                "Unità UF2 disconnessa · Esito da verificare",
                "UF2 drive disconnected · Verification needed",
              )}
            </strong>
            <p className="break-words">
              {t(
                "La radio potrebbe essersi riavviata durante la copia. Prima di riprovare, controlla con «Rileva via USB» o sulla radio che la versione sia",
                "The radio may have restarted during the copy. Before retrying, use “Auto-detect USB” or check the radio for version",
              )}{" "}
              <strong>{status.uf2Version}</strong>.
            </p>
          </div>
        </div>
      ) : (
        status && (
          <p role="status" className={accent}>
            {status}
          </p>
        )
      )}
      {(serial || busy === "Monitor" || busy === "Flash" || !!log) && (
        <details className={card} ref={terminal}>
          <summary className="cursor-pointer font-semibold">
            <Terminal className="mr-2 inline size-5 text-[#85d1cf]" />
            {serial || busy === "Monitor"
              ? t("Monitor seriale", "Serial monitor") + " · 115200"
              : t("Registro seriale", "Serial log")}
          </summary>
          <div className="flex flex-wrap gap-2">
            {serial && (
              <button
                className={action}
                disabled={!usb || !!busy}
                onClick={() =>
                  void run("Monitor", async () => {
                    await listen(port.current ?? (await access.request()));
                  })
                }
              >
                {t("Apri porta", "Open port")}
              </button>
            )}
            {(serial || busy === "Monitor") && (
              <button
                className={action}
                disabled={busy !== "Monitor"}
                onClick={() => abort.current?.abort()}
              >
                Stop
              </button>
            )}
            <button className={action} onClick={() => setLog("")}>
              {t("Pulisci", "Clear")}
            </button>
            <button
              className={action}
              disabled={!log}
              onClick={() => save("serial.log", new TextEncoder().encode(log))}
            >
              {t("Salva log", "Save log")}
            </button>
          </div>
          <Output log={log} />
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        {[
          ["DarkMesh Firmware", "https://emp3r0r7.github.io/DarkMesh-Firmware/"],
          ["Meshtastic Firmware", "https://github.com/meshtastic/firmware/releases"],
          ["Meshtastic Web Flasher", officialUrl],
        ].map(([label, url]) => (
          <a className={action} key={url} href={url} target="_blank" rel="noopener noreferrer">
            {label}
            <ExternalLink size={14} />
          </a>
        ))}
      </div>
      <dialog
        ref={modal}
        onCancel={(e) => e.preventDefault()}
        className="m-auto w-[min(94vw,42rem)] space-y-3 rounded-xl bg-[#212329] p-6 text-white backdrop:bg-black/70"
      >
        <p>
          {t("Mantieni il cavo collegato", "Keep the cable connected")}{" "}
          {uf ? "" : "· " + progress + "%"}
        </p>
        <progress className="w-full" max={100} value={uf ? undefined : progress} />
        {!uf && (
          <>
            <p className={accent}>esptool · {t("Registro di scrittura", "Flash log")}</p>
            <Output log={log} />
          </>
        )}
      </dialog>
    </section>
  );
}
