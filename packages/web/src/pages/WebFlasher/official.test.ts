import { afterEach, describe, it, expect, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { md5 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";
import { official, preview, officialTargets } from "./official";

const version = "2.8.4.abcdef1";
const prefix = "firmware-rak4631-" + version;
const target = { board: "rak4631", platform: "nrf52840" };
function setup(corrupt = false) {
  const bytes = new Uint8Array(512);
  const data = new DataView(bytes.buffer);
  [0x0a324655, 0x9e5d5157, 0x2000, 0x26000, 256, 0, 1, 0xada52840].forEach((n, j) =>
    data.setUint32(4 * j, n, true),
  );
  data.setUint32(508, 0x0ab16f30, true);
  const name = prefix + ".uf2";
  const manifest = {
    version,
    platformioTarget: "rak4631",
    files: [{ name, md5: bytesToHex(md5(bytes)), bytes: bytes.length }],
  };
  if (corrupt) bytes[120] = 1;
  const zip = zipSync({ [name]: bytes, [prefix + ".mt.json"]: strToU8(JSON.stringify(manifest)) });
  const build = {
    version,
    pr: { number: 123, head_sha: "abc", title: "Preview" },
    targets: [target],
    artifacts: [
      { arch: "nrf52840", artifact_id: 45, expires_at: "2099-01-01", size_in_bytes: zip.length },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("45/download") ? new Response(new Uint8Array(zip)) : Response.json(build),
    ),
  );
}
describe("Meshtastic build artifacts", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("binds a test build, board and artifact to its application manifest", async () => {
    setup();
    const choice = await preview("123");
    expect(await officialTargets(choice)).toEqual([target]);
    expect((await official(choice, target, false)).chip).toBe("nRF52840");
    await expect(preview("124")).rejects.toThrow("PR");
  });
  it("rejects an artifact with a mismatched manifest checksum", async () => {
    setup(true);
    await expect(official(await preview("123"), target, false)).rejects.toThrow("MD5");
  });
});
