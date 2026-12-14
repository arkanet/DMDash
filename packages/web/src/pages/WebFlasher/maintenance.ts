import { api, json } from "./official";
import { baseBoard } from "./catalog";
import { digest } from "./image";
import type { DriveInfo } from "./uf2";

type Asset = { fileName: string; sha256: string };
type Entry = { otafixBoardSlug: string; sha256: string };
type Maintenance = {
  erase: { nrf52: Record<string, Asset>; rp2040: Asset };
  otafixReleaseTag: string;
  otafixSupportedTargets: string[];
  otafixByBoardId: Record<string, Entry & { targetOverrides?: Record<string, Entry> }>;
};
const base = api + "/resource/maintenanceUf2";
export async function maintenance(
  info: DriveInfo,
  target: string,
  chip: string,
  bootloader: boolean,
) {
  const data = await json<Maintenance>(base);
  const board = baseBoard(target);
  if (bootloader) {
    const tag = data.otafixReleaseTag;
    const row = Object.hasOwn(data.otafixByBoardId, info.id) ? data.otafixByBoardId[info.id] : null;
    if (
      !row ||
      !data.otafixSupportedTargets.includes(board) ||
      !info.version ||
      !/^\d+\.\d+\.\d+$/.test(tag)
    )
      throw Error("Bootloader · " + info.id);
    if (info.version.localeCompare(tag, undefined, { numeric: true }) >= 0)
      throw Error(info.version + " ≥ " + tag);
    const entry = row.targetOverrides?.[board] ?? row;
    const fileName = "update-" + entry.otafixBoardSlug + "_bootloader-" + tag + "_nosd.uf2";
    return { fileName, sha256: entry.sha256, route: "otafix" };
  }
  const asset =
    chip === "RP2040" ? data.erase.rp2040 : info.sd ? data.erase.nrf52[info.sd] : undefined;
  if (!asset?.sha256) throw Error("SoftDevice S140 · " + info.sd);
  return { ...asset, route: "asset" };
}
export async function verifiedTool(asset: Awaited<ReturnType<typeof maintenance>>) {
  if (!/^[\w.-]+\.uf2$/.test(asset.fileName)) throw Error("UF2");
  const res = await fetch(base + "/" + asset.route + "/" + asset.fileName, {
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Error("HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if ((await digest(bytes)) !== asset.sha256) throw Error("SHA-256");
  return bytes;
}
