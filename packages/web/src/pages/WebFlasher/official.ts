import { unzipSync } from "fflate";
import { md5 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";
import { application } from "./catalog";
import { digest, fullInstall, type Firmware } from "./image";

export const api = "https://api.meshtastic.org";
function releaseFile(choice: VersionChoice, asset: string) {
  return (
    "/api/firmware?" +
    new URLSearchParams({
      source: choice.nightly ? "nightly" : "release",
      tag: choice.version,
      asset,
    })
  );
}
export async function json<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Error("HTTP " + r.status + " · " + url);
  return r.json();
}
type Version = { id: string; title: string; release_notes?: string };
type Build = {
  pr: { number: number; head_sha: string; title: string };
  version: string;
  targets: Target[];
  artifacts: { arch: string; artifact_id: number; expires_at: string; size_in_bytes: number }[];
};
export type VersionChoice = {
  build?: Build;
  version: string;
  label: string;
  notes?: string;
  nightly?: boolean;
};
export async function versions() {
  const [all, dev] = await Promise.all([
    json<{ releases: { stable: Version[]; alpha: Version[] } }>(api + "/github/firmware/list"),
    json<Version>("/api/firmware?source=nightly&asset=index.json").catch(() => undefined),
  ]);
  const choices: VersionChoice[] = [];
  for (const [channel, items] of [
    ["Stable", all.releases.stable],
    ["Alpha", all.releases.alpha],
    ["Nightly", dev ? [dev] : []],
  ] as const) {
    for (const item of items) {
      const version = item.id.replace(/^v/, "");
      if (/^\d+\.\d+\.\d+\.[\da-f]+$/.test(version))
        choices.push({
          version,
          label: channel + " · " + version,
          notes: item.release_notes,
          nightly: channel === "Nightly",
        });
    }
  }
  return choices;
}
type Entry = { name: string; bytes: number; md5: string; part_name?: string };
type Manifest = {
  version: string;
  platformioTarget: string;
  files: Entry[];
  part?: { name: string; offset: string }[];
};
export type Target = { board: string; platform: string };
export async function preview(number: string): Promise<VersionChoice> {
  if (!/^[1-9]\d{0,7}$/.test(number)) throw Error("PR #");
  const build = await json<Build>(api + "/github/firmware/pr/" + number);
  if (
    build.pr.number !== Number(number) ||
    !/^[\w.-]+$/.test(build.version) ||
    !build.targets.length
  )
    throw Error("PR #" + number);
  return {
    version: build.version,
    label: "PR #" + number + " · " + build.version,
    notes: build.pr.title + " · " + build.pr.head_sha,
    build,
  };
}
async function archive(build: Build, platform: string) {
  const item = build.artifacts.find((a) => a.arch === platform);
  if (
    !item ||
    !Number.isSafeInteger(item.artifact_id) ||
    Date.parse(item.expires_at) <= Date.now() ||
    item.size_in_bytes > 256 * 1024 * 1024
  )
    throw Error("PR · " + platform);
  const response = await fetch(
    api + "/github/firmware/artifact/" + item.artifact_id + "/download",
    { signal: AbortSignal.timeout(90000) },
  );
  if (!response.ok) throw Error("HTTP " + response.status + " · PR");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== item.size_in_bytes) throw Error("PR · ZIP");
  return (name: string) => {
    let found = false;
    const files = unzipSync(bytes, {
      filter: (entry) => {
        if (entry.name.split("/").pop() !== name) return false;
        if (found || entry.originalSize > 16 * 1024 * 1024) throw Error("ZIP · " + name);
        found = true;
        return true;
      },
    });
    const data = Object.values(files)[0];
    if (!data) throw Error("ZIP · " + name);
    return new Uint8Array(data);
  };
}
export function supportedPlatform(name: string) {
  return /^(esp32(s[23]|c[36])?|nrf52840|rp2040)$/.test(name.toLowerCase().replace("-", ""));
}

export async function officialTargets(choice: VersionChoice) {
  const { version, build } = choice;
  const manifest =
    build ??
    (await json<{ targets: Target[]; version: string }>(
      releaseFile(choice, "firmware-" + version + ".json"),
    ));
  if (manifest.version !== version) throw Error("Release");
  const targets = manifest.targets
    .filter((t) => t.board && supportedPlatform(t.platform))
    .map((t) => ({ board: t.board, platform: t.platform.toLowerCase().replace("-", "") }));
  if (!targets.length) throw Error("Meshtastic · no supported targets");
  return targets;
}
export async function official(
  choice: VersionChoice,
  target: Target,
  clean: boolean,
): Promise<Firmware> {
  const { version, build } = choice;
  const prefix = "firmware-" + target.board + "-" + version;
  const entryFromZip = build ? await archive(build, target.platform) : undefined;
  const manifest: Manifest = entryFromZip
    ? JSON.parse(new TextDecoder().decode(entryFromZip(prefix + ".mt.json")))
    : await json<Manifest>(releaseFile(choice, prefix + ".mt.json"));
  if (manifest.version !== version || manifest.platformioTarget !== target.board)
    throw Error("Manifest · " + prefix);
  async function get(entry?: Entry) {
    if (!entry || !/^[\w.-]+\.(bin|uf2)$/.test(entry.name) || entry.bytes > 16 * 1024 * 1024)
      throw Error("Manifest · BIN / UF2");
    let bytes: Uint8Array<ArrayBuffer>;
    if (entryFromZip) bytes = entryFromZip(entry.name);
    else {
      const r = await fetch(releaseFile(choice, entry.name), {
        signal: AbortSignal.timeout(45000),
      });
      if (!r.ok) throw Error("HTTP " + r.status + " · " + entry.name);
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    if (bytes.length !== entry.bytes || bytesToHex(md5(bytes)) !== entry.md5)
      throw Error("MD5 · " + entry.name);
    const address = Number(manifest.part?.find((p) => p.name === entry.part_name)?.offset ?? 0);
    return { bytes, address, name: entry.name, sha: await digest(bytes) };
  }
  const name = prefix + (target.platform.startsWith("esp32") ? ".bin" : ".uf2");
  const file = await application(
    name,
    (await get(manifest.files.find((f) => f.name === name))).bytes,
  );
  if (file.chip.toLowerCase().replace("-", "") !== target.platform) throw Error(target.platform);
  if (!clean) return file;
  const [factory, ota, fs] = await Promise.all([
    get(manifest.files.find((f) => f.name === prefix + ".factory.bin")),
    get(manifest.files.find((f) => f.part_name === "app1")),
    get(manifest.files.find((f) => f.part_name === "spiffs")),
  ]);
  return fullInstall(file, factory, ota, fs);
}
