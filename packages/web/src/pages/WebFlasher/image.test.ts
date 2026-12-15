import { describe, it, expect } from "vitest";
import { zipSync } from "fflate";
import { catalog, extract } from "./catalog";
import { inspect, digest, updateAddress } from "./image";

const target = "heltec-v4-2.7.26.2871161";
const name = "firmware-" + target + ".bin";
async function fixture() {
  const bytes = new Uint8Array(336);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0xe9;
  bytes[1] = 1;
  bytes[12] = 9;
  bytes[23] = 1;
  view.setUint32(28, 256, true);
  view.setUint32(32, 0xabcd5432, true);
  bytes.set(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice(0, 304))), 304);
  return bytes;
}
describe("DarkMesh updates", () => {
  it("binds the GitHub digest to one release, ignores factory and filesystem images", async () => {
    const app = await fixture();
    const zip = new Uint8Array(
      zipSync({ [name]: app, [name.replace(".bin", ".factory.bin")]: app, "littlefs.bin": app }),
    );
    const assets = catalog([
      {
        tag_name: "v2.7.26.2871161",
        assets: [
          { name: target + ".zip", size: zip.length, digest: "sha256:" + (await digest(zip)) },
        ],
      },
    ]);
    expect(assets[0]?.target).toBe("heltec-v4");
    expect((await extract(zip, assets[0])).chip).toBe("ESP32-S3");
    await expect(extract(zip, { ...assets[0]!, name: "different.zip" })).rejects.toThrow();
    zip[5] = 12;
    await expect(extract(zip, assets[0])).rejects.toThrow("SHA-256");
  });
  it("rejects ambiguous bundles, bad magic, factory or corrupted binaries", async () => {
    const bytes = await fixture();
    await expect(
      extract(new Uint8Array(zipSync({ [name]: bytes, ["other/" + name]: bytes }))),
    ).rejects.toThrow();
    await expect(inspect(name.replace(".bin", ".factory.bin"), bytes)).rejects.toThrow();
    bytes[100] = 12;
    await expect(inspect(name, bytes)).rejects.toThrow("SHA-256");
    bytes[0] = 0;
    await expect(inspect(name, bytes)).rejects.toThrow();
  });
  it("requires a non-encrypted matching OTA_0 partition with adequate capacity", () => {
    const table = new Uint8Array(4096);
    const view = new DataView(table.buffer);
    view.setUint16(0, 0x50aa, true);
    table[3] = 16;
    view.setUint32(4, 0x10000, true);
    view.setUint32(8, 0x250000, true);
    expect(updateAddress(table, 0x210000)).toBe(0x10000);
    expect(() => updateAddress(table, 0x260000)).toThrow();
    table[28] = 1;
    expect(() => updateAddress(table, 4)).toThrow();
    table[28] = 0;
    table[3] = 17;
    expect(() => updateAddress(table, 4)).toThrow();
  });
});
describe("Erase device · Heltec V4", () => {
  async function bundle(bad = false) {
    const app = await fixture();
    const factory = new Uint8Array(0x10000 + app.length);
    factory.set(app);
    factory.set(app, 0x10000);
    const view = new DataView(factory.buffer);
    let offset = 0x8000;
    for (const [type, sub, start, size] of [
      [0, 16, 0x10000, 0x640000],
      [0, 17, 0x650000, 0x640000],
      [1, 130, bad ? 0x650000 : 0xc90000, 0x1000],
      [1, 3, 0xff0000, 0x10000],
    ] as const) {
      factory.set([0xaa, 0x50, type, sub], offset);
      view.setUint32(offset + 4, start, true);
      view.setUint32(offset + 8, size, true);
      offset += 32;
    }
    const zip = new Uint8Array(
      zipSync({
        [name]: app,
        [name.replace(".bin", ".factory.bin")]: factory,
        [name.replace("firmware", "littlefs")]: new Uint8Array(4096),
      }),
    );
    const asset = catalog([
      {
        tag_name: "v2.7.26.2871161",
        assets: [
          { name: target + ".zip", size: zip.length, digest: "sha256:" + (await digest(zip)) },
        ],
      },
    ])[0]!;
    return { zip, asset };
  }
  it("uses the merged factory image and embedded 16 MiB layout only on explicit erase", async () => {
    const { zip, asset } = await bundle();
    const clean = await extract(zip, asset, asset.target, true);
    expect(clean.install?.map((p) => p.address)).toEqual([0, 0xc90000]);
    expect(clean.flashBytes).toBe(0x1000000);
    expect((await extract(zip, asset, asset.target)).install).toBeUndefined();
    await expect(extract(zip, undefined, asset.target, true)).rejects.toThrow("SHA-256");
  });
  it("rejects overlapping partitions before erase", async () => {
    const { zip, asset } = await bundle(true);
    await expect(extract(zip, asset, asset.target, true)).rejects.toThrow("partition table");
  });
});
