import { unzipSync } from "fflate";
import { digest, inspect } from "./image";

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

export async function extract(bytes: Uint8Array<ArrayBuffer>, asset?: Asset) {
  if (asset && (bytes.length !== asset.size || "sha256:" + (await digest(bytes)) !== asset.digest))
    throw Error("ZIP SHA-256");
  const expected = asset ? "firmware-" + asset.name.slice(0, -4) + ".bin" : undefined;
  let count = 0;
  const files = unzipSync(bytes, {
    filter: (entry) => {
      const name = entry.name.split("/").pop() ?? "";
      if (
        !/^firmware-.+\.bin$/i.test(name) ||
        /\.factory\.bin$/i.test(name) ||
        (expected && name !== expected)
      )
        return false;
      if (++count > 1 || entry.originalSize > 16 * 1024 * 1024) throw Error("ZIP / BIN");
      return true;
    },
  });
  const first = Object.entries(files)[0];
  if (!first) throw Error("ESP32 firmware-*.bin");
  return inspect(first[0].split("/").pop()!, new Uint8Array(first[1]));
}
