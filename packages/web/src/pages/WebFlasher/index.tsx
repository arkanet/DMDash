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
import { update, type Firmware } from "./image";
import { checkDrive, driveCandidates, picker, readDrive, writeDrive, type Drive } from "./uf2";
import { identify, monitor, type Radio } from "./radio";
import {
  api,
  json,
  official,
  officialTargets,
  versions,
  preview,
  type Target,
  type VersionChoice,
} from "./official";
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
export default function WebFlasher() {
  const { i18n } = useTranslation();
  const t = (it: string, en: string) => (i18n.language.startsWith("it") ? it : en);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [hardware, setHardware] = useState<Hardware[]>([]);
  const [releases, setReleases] = useState<VersionChoice[]>([]);
  const [targets, setTargets] = useState<Target[]>([]);
  const [source, setSource] = useState("DarkMesh");
  const [version, setVersion] = useState("");
  const [board, setBoard] = useState("");
  const [search, setSearch] = useState("");
  const [family, setFamily] = useState("");
  const [file, setFile] = useState<Firmware>();
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [pr, setPr] = useState("");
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
  const [refresh, reload] = useState(0);
  const [warning, warn] = useState("");
  const port = useRef<SerialPort | undefined>(undefined);
  const abort = useRef<AbortController | undefined>(undefined);
  const modal = useRef<HTMLDialogElement>(null);
  const serialBusy = useDeviceStore((s) =>
    s.savedConnections.some(
      (c) => c.type === "serial" && !["disconnected", "online", "error"].includes(c.status),
    ),
  );
  const serial = window.isSecureContext && !!navigator.serial;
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
  const list = [...new Set(dark ? assets.map((a) => a.target) : targets.map((a) => a.board))]
    .filter(
      (b) =>
        allow(b) &&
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
    warn("");
    void Promise.allSettled([
      json<Hardware[]>(api + "/resource/deviceHardware"),
      json<Parameters<typeof catalog>[0]>(darkApi).then(catalog),
    ]).then(([h, a]) => {
      if (!active) return;
      if (h.status === "fulfilled") setHardware(h.value);
      if (a.status === "fulfilled") setAssets(a.value);
      warn(
        [
          h.status === "rejected" ? "Hardware API" : "",
          a.status === "rejected" || !a.value.length ? "DarkMesh API" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      );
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
  async function changeRelease(release: VersionChoice) {
    setTargets([]);
    setVersion(release.version);
    const next = await officialTargets(release);
    setTargets(next);
  }
  function changeSource(next: string) {
    reset();
    setSource(next);
    setTargets([]);
    setReleases([]);
    setSearch("");
    setFamily("");
    setVersion("");
    if (next === "Meshtastic")
      void run("Catalog", async () => {
        const all = await versions();
        setReleases(all);
        if (!all[0]) throw Error("Meshtastic API");
        await changeRelease(all[0]);
      });
  }
  function find() {
    clearDetection();
    void run("USB", async () => {
      const p = await navigator.serial.requestPort();
      const r = await identify(p);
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
      if (options.length === 1) select(options[0]!);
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
  function ready(image: Firmware, origin: string) {
    if (!allow(image.target)) throw Error("USB ≠ " + image.target);
    validateTarget(image, board, info(image.target));
    if (mounted) checkDrive(mounted.info, image);
    setBoard(image.target);
    setFile(image);
    setFrom(origin);
    setConfirmed(false);
    setErase("");
    setDrive(mounted);
    setProgress(0);
  }
  function local(files: FileList) {
    if (busy || !files.length) return;
    reset();
    const f = files[0]!;
    void run("File", async () => {
      if (files.length !== 1 || !f.size || f.size > 16 * 1024 * 1024)
        throw Error("1 × BIN / UF2 / ZIP · max 16 MiB");
      const bytes = new Uint8Array(await f.arrayBuffer());
      const matched = assets.find((a) => a.name === f.name);
      const image = /\.zip$/i.test(f.name)
        ? await extract(bytes, matched, board)
        : await application(f.name, bytes);
      ready(image, matched ? "DarkMesh · ZIP SHA-256" : t("File locale", "Local file"));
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
        ready(
          await extract(new Uint8Array(await r.arrayBuffer()), asset),
          "DarkMesh · ZIP SHA-256",
        );
      } else if (!dark && vh && target) {
        ready(
          await official(vh, target, clean),
          (vh.build ? vh.label : "Meshtastic") + " · Manifest MD5",
        );
      }
    });
  }
  function write() {
    if (!file || !confirmed || busy || serialBusy || (file.install && erase !== board)) return;
    void run("Flash", async () => {
      const prevent = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = true;
      };
      window.addEventListener("beforeunload", prevent);
      try {
        const uf = isUf2(file.chip);
        const p = uf ? null : (port.current ?? (await navigator.serial.requestPort()));
        modal.current?.showModal();
        setProgress(0);
        if (uf && drive) {
          const ok = await writeDrive(drive, file);
          setStatus(
            ok
              ? t(
                  "UF2 copiato. Verifica la versione dopo il riavvio.",
                  "UF2 copied. Verify firmware after reboot.",
                )
              : t(
                  "Unità disconnessa durante la chiusura. Verifica l’esito sulla radio.",
                  "Drive disconnected during close. Check the device.",
                ),
          );
          setDrive(undefined);
          setMounted(undefined);
        } else if (p) {
          if (radio) {
            const r = await identify(p);
            if (r.num !== radio.num || r.target !== radio.target || r.hw !== radio.hw)
              throw Error("Radio ID");
          }
          await update(p, file, setProgress, speed);
          setStatus(
            t(
              "Scrittura verificata con SHA-256. Controlla il riavvio.",
              "Write verified with SHA-256. Check reboot.",
            ),
          );
        }
      } finally {
        modal.current?.close();
        setConfirmed(false);
        setErase("");
        window.removeEventListener("beforeunload", prevent);
      }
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
  return (
    <section className="space-y-4 text-sm text-[#f2eff3]">
      <fieldset disabled={!!busy} className="min-w-0 space-y-4 disabled:opacity-80">
        <div className="grid gap-4 lg:grid-cols-2">
          <div className={card}>
            <Step number={1} title={t("Scegli la radio", "Choose device")} ok={!!board} />
            <div className="flex flex-wrap gap-2">
              <button className={primary} disabled={!usb} onClick={find}>
                <ScanLine size={17} />
                {t("Rileva via USB", "Auto-detect USB")}
              </button>
              {picker && (
                <button className={action} onClick={detectDrive}>
                  <HardDrive size={16} />
                  {t("Rileva unità UF2", "Detect UF2 drive")}
                </button>
              )}
              {(radio || board || mounted) && (
                <button className={action} onClick={clearDetection}>
                  {t("Cambia radio", "Change device")}
                </button>
              )}
            </div>
            {!serial ? (
              <p className={sub}>
                {t(
                  "Web Serial richiede Chrome o Edge desktop via HTTPS o localhost. Puoi comunque preparare e scaricare i file.",
                  "Use desktop Chrome or Edge over HTTPS or localhost for Web Serial. Files can still be prepared and downloaded.",
                )}
              </p>
            ) : serialBusy ? (
              <p role="alert">
                {t("Prima disconnetti la radio USB.", "Disconnect the USB device first.")}
              </p>
            ) : null}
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
              <p className={sub}>
                {t(
                  "Collega la radio accesa in modalità normale o seleziona il modello manualmente.",
                  "Connect a running radio in normal mode or select the board manually.",
                )}
              </p>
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
                disabled={dark && !choices.length}
                value={dark ? (asset?.tag ?? "") : version}
                onChange={(e) => {
                  reset();
                  if (dark) setVersion(e.target.value);
                  else
                    void run("Manifest", () =>
                      changeRelease(releases.find((r) => r.version === e.target.value)!),
                    );
                }}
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
                ) : (
                  releases.map((r) => (
                    <option key={r.label} value={r.version}>
                      {r.label}
                    </option>
                  ))
                )}
              </select>
            </label>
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
                        await changeRelease(build);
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
            {!dark && target?.platform.startsWith("esp32") && (
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={clean}
                  onChange={(e) => {
                    reset();
                    setClean(e.target.checked);
                  }}
                />
                {t(
                  "Installazione completa · cancella tutti i dati",
                  "Full installation · erases all data",
                )}
              </label>
            )}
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
              <code className="block break-all pt-1 text-[#85d1cf]">{expected}</code>
              {clean && <p>+ .factory.bin · OTA · LittleFS</p>}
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
            {format !== ".uf2" && (
              <span className="block">
                ESP32 · firmware-{board || "<target>"}-x.y.z.hash.bin · ESP-IDF 0xE9 · OTA_0 0x10000
              </span>
            )}
            {format !== ".bin" && (
              <span className="block">
                {arch(board) || "nRF52840 / RP2040"} · firmware-{board || "<target>"}-x.y.z.hash.uf2
              </span>
            )}
          </span>
          <span className="text-xs text-[#b8b7c1]">
            {t(
              "Anche ZIP con una sola immagine compatibile. Esclusi factory, LittleFS, OTA, erase e bootloader. Max 16 MiB.",
              "ZIP with a single matching application also accepted. No factory, LittleFS, OTA, erase or bootloader. Max 16 MiB.",
            )}
          </span>
          <input
            type="file"
            className="sr-only"
            aria-label="Firmware .bin .uf2 .zip"
            accept={
              format === ".bin" ? ".bin,.zip" : format === ".uf2" ? ".uf2,.zip" : ".bin,.uf2,.zip"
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
                    {file.chip === "nRF52840" && radio && port.current && (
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
              )}
              {file.install && (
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
              {(!uf || picker) && (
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
      {status && (
        <p role="status" className={accent}>
          {status}
        </p>
      )}
      <details className={card}>
        <summary className="cursor-pointer font-semibold">
          <Terminal className="mr-2 inline size-5 text-[#85d1cf]" />
          {t("Monitor seriale", "Serial monitor")} · 115200
        </summary>
        <div className="flex flex-wrap gap-2">
          <button
            className={action}
            disabled={!usb || !!busy}
            onClick={() =>
              void run("Monitor", async () => {
                const ctrl = new AbortController();
                abort.current = ctrl;
                const p = port.current ?? (await navigator.serial.requestPort());
                if (!ctrl.signal.aborted)
                  await monitor(p, ctrl.signal, (s) => setLog((v) => (v + s).slice(-65536)));
              })
            }
          >
            {t("Apri porta", "Open port")}
          </button>
          <button
            className={action}
            disabled={busy !== "Monitor"}
            onClick={() => abort.current?.abort()}
          >
            Stop
          </button>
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
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black p-3 text-xs text-[#85d1cf]">
          {log || "…"}
        </pre>
      </details>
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
        className="m-auto rounded-xl bg-[#212329] p-6 text-white backdrop:bg-black/70"
      >
        <p>
          {t("Mantieni il cavo collegato", "Keep the cable connected")}{" "}
          {uf ? "" : "· " + progress + "%"}
        </p>
        <progress max={100} value={uf ? undefined : progress} />
      </dialog>
    </section>
  );
}
