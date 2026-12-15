import { Protobuf } from "@meshtastic/core";
import { inspectUf2 } from "./uf2";
import { unzipSync } from "fflate";
import { darkInstall, digest, inspect } from "./image";

type Release = { tag_name: string; assets: { name: string; digest: string; size: number }[] };
export function catalog(releases: Release[]) {
  return releases.flatMap(({ tag_name: tag, assets }) =>
    assets.flatMap(({ name, digest, size }) => {
      const suffix = "-" + tag.slice(1) + ".zip";
      if (
        !/^v\d+\.\d+\.\d+\.[0-9a-f]{7,40}$/.test(tag) ||
        !name.endsWith(suffix) ||
        !/^[-\w.]+$/.test(name) ||
        !/^sha256:[a-f0-9]{64}$/.test(digest)
      )
        return [];
      return [
        {
          tag,
          name,
          size,
          digest,
          target: name.slice(0, -suffix.length),
          url:
            "https://github.com/emp3r0r7/DarkMesh-Firmware/releases/download/" + tag + "/" + name,
        },
      ];
    }),
  );
}
export type Asset = ReturnType<typeof catalog>[number];

export async function extract(
  bytes: Uint8Array<ArrayBuffer>,
  asset?: Asset,
  target?: string,
  clean = false,
) {
  if (asset && (bytes.length !== asset.size || "sha256:" + (await digest(bytes)) !== asset.digest))
    throw Error("ZIP SHA-256");
  const expected = asset ? "firmware-" + asset.name.slice(0, -4) : undefined;
  let count = 0;
  const files = unzipSync(bytes, {
    filter: (entry) => {
      const name = entry.name.split("/").pop() ?? "";
      if (
        !/^firmware-.+\.(bin|uf2)$/i.test(name) ||
        /\.factory\.bin$/i.test(name) ||
        (expected && name.slice(0, -4) !== expected) ||
        (target && imageTarget(name) !== target)
      )
        return false;
      if (++count > 1 || entry.originalSize > 16 * 1024 * 1024) throw Error("ZIP / BIN");
      return true;
    },
  });
  const first = Object.entries(files)[0];
  if (!first) throw Error("ZIP · firmware-<target>-x.y.z.bin / .uf2");
  const name = first[0].split("/").pop()!;
  const app = await application(name, new Uint8Array(first[1]));
  if (!clean) return app;
  if (!asset || !app.chip.startsWith("ESP32")) throw Error("Erase device · DarkMesh ZIP SHA-256");
  async function part(path: string) {
    let found = false;
    const entries = unzipSync(bytes, {
      filter: (entry) => {
        if (entry.name.split("/").pop() !== path) return false;
        if (found || entry.originalSize > 16 * 1024 * 1024) throw Error("ZIP · " + path);
        found = true;
        return true;
      },
    });
    const value = Object.values(entries)[0];
    if (!value) throw Error("ZIP · " + path);
    const data = new Uint8Array(value);
    return { name: path, bytes: data, sha: await digest(data) };
  }
  const factory = await part(name.replace(/\.bin$/, ".factory.bin"));
  const fs = await part(name.replace(/^firmware-/, "littlefs-"));
  return darkInstall(app, { ...factory, address: 0 }, fs);
}

export function imageTarget(name: string) {
  return /^firmware-([\w.-]+?)-\d+\.\d+\.\d+[\w.-]*\.(bin|uf2)$/i.exec(name)?.[1];
}
export function application(name: string, bytes: Uint8Array<ArrayBuffer>) {
  return /\.uf2$/i.test(name) ? inspectUf2(name, bytes) : inspect(name, bytes);
}
export function baseBoard(target: string) {
  return target.replace(/-(inkhud|tft)$/i, "");
}
export type Hardware = {
  hwModel: number;
  platformioTarget: string;
  hwModelSlug: string;
  architecture: string;
  displayName: string;
  softDevice?: string;
};
export function candidates(list: Hardware[], { target, hw }: { target: string; hw: number }) {
  const model = Protobuf.Mesh.HardwareModel;
  // DarkMesh 2.7.26 declares T096 as 127 but can report NRF52_UNKNOWN
  // at runtime. Keep the original reading for the second USB check before DFU.
  if (hw === model.NRF52_UNKNOWN) {
    if (!target) return [];
    const registered = list.find((h) => h.platformioTarget === target);
    if (
      target === "heltec-mesh-node-t096" &&
      (!registered ||
        (registered.hwModel === model.HELTEC_MESH_NODE_T096 &&
          registered.architecture === "nrf52840"))
    )
      return [target];
    if (!registered) return [];
  }
  if (target) {
    const exact =
      list.find((h) => h.platformioTarget === target) ??
      list.find((h) => h.platformioTarget === baseBoard(target));
    if (exact && hw && exact.hwModel !== hw) throw Error(target + " ≠ hwModel " + hw);
    if (
      exact ||
      target === "heltec-v4" ||
      target === "heltec-v4-tft" ||
      !hw ||
      !list.some((h) => h.hwModel === hw)
    )
      return [target];
  }
  // Legacy nRF52840DK and T-Echo Plus both use 33. ID 128 changed
  // from Tracker T1000-E Pro to MeshTracker X1 across registries.
  if (hw === 33 || hw === 128) return [];
  if (hw === 110) return ["heltec-v4", "heltec-v4-tft"];
  return [...new Set(list.filter((h) => hw && h.hwModel === hw).map((h) => h.platformioTarget))];
}
export function validateTarget(
  file: { target: string; chip: string },
  board: string,
  hardware?: Hardware,
) {
  if (board && file.target !== board) throw Error(file.target + " ≠ " + board);
  if (
    hardware &&
    hardware.architecture.toLowerCase().replace("-", "") !==
      file.chip.toLowerCase().replace("-", "")
  )
    throw Error(file.chip + " ≠ " + hardware.architecture);
}
