import { describe, it, expect, vi } from "vitest";
import { zipSync } from "fflate";
import { extract, validateTarget } from "./catalog";
import { inspectUf2, checkDrive, driveInfo, driveCandidates, writeDrive } from "./uf2";

const name = "firmware-rak4631-2.7.26.2871161.uf2";
const info =
  "UF2 Bootloader 0.6.1\r\nModel: WisBlock\r\nBoard-ID: WisBlock-RAK4631-Board\r\nSoftDevice: S140 6.1.1\r\n";
function sample(family = 0xada52840, start = 0x26000) {
  const bytes = new Uint8Array(1024);
  const v = new DataView(bytes.buffer);
  for (let i = 0; i < 2; i++) {
    [0x0a324655, 0x9e5d5157, 0x2000, start + i * 256, 256, i, 2, family].forEach((n, j) =>
      v.setUint32(i * 512 + j * 4, n, true),
    );
    v.setUint32(i * 512 + 508, 0x0ab16f30, true);
  }
  return bytes;
}
describe("UF2 applications", () => {
  it("extracts only firmware, never maintenance or bootloader", async () => {
    const raw = sample();
    const zip = new Uint8Array(
      zipSync({ "dir/update-bootloader.uf2": raw, "factory_erase.uf2": raw, [name]: raw }),
    );
    const file = await extract(zip, undefined, "rak4631");
    expect(file.chip).toBe("nRF52840");
    expect(file.bytes).toEqual(raw);
    await expect(extract(zip, undefined, "t-echo")).rejects.toThrow();
    await expect(inspectUf2("nrf_erase2.uf2", raw)).rejects.toThrow();
  });
  it.each([0, 8, 16, 20, 24, 28, 508, 524, 532, 536, 540, 1020])(
    "rejects malformed block header or trailer at %i",
    async (i) => {
      const bytes = sample();
      new DataView(bytes.buffer).setUint32(i, 0xffffffff, true);
      await expect(inspectUf2(name, bytes)).rejects.toThrow();
    },
  );
  it("refuses overlapping addresses, out-of-range images and wrong file types", async () => {
    const bytes = sample();
    new DataView(bytes.buffer).setUint32(524, 0x26000, true);
    await expect(inspectUf2(name, bytes)).rejects.toThrow();
    await expect(inspectUf2(name, sample(0xada52840, 0))).rejects.toThrow();
    await expect(inspectUf2(name, sample().slice(0, 512))).rejects.toThrow();
    expect(() =>
      validateTarget({ target: "rak4631", chip: "ESP32" }, "rak4631", {
        architecture: "nrf52840",
      } as never),
    ).toThrow();
  });
  it("checks the Board-ID and SoftDevice before writing", async () => {
    const file = await inspectUf2(name, sample());
    const found = driveInfo(info);
    expect(found.version).toBe("0.6.1");
    expect(driveCandidates(found, ["rak4631", "rak4631_eink", "t-echo"])).toEqual([
      "rak4631",
      "rak4631_eink",
    ]);
    checkDrive(found, file);
    expect(() => checkDrive({ ...found, sd: "7.3.0" }, file)).toThrow("SoftDevice");
    expect(() => checkDrive({ ...found, id: "nRF52840-TEcho-v1" }, file)).toThrow();
    expect(() => driveInfo("Board description only")).toThrow();
  });
  it("distinguishes Heltec T096 and T114 bootloader volumes before copying UF2", async () => {
    const target = "heltec-mesh-node-t096";
    const other = "heltec-mesh-node-t114";
    const t096 = driveInfo("Board-ID: Heltec-T096-v1\r\nSoftDevice: S140 6.1.1");
    const t114 = driveInfo("Board-ID: HT-n5262");
    expect(driveCandidates(t096, [target, other])).toEqual([target]);
    expect(driveCandidates(t114, [target, other])).toEqual([other]);
    const image = await inspectUf2("firmware-" + target + "-2.7.26.2871161.uf2", sample());
    checkDrive(t096, image);
    expect(() => checkDrive(t114, image)).toThrow(target);
    expect(() => checkDrive(t096, { ...image, target: other })).toThrow(other);
  });
  it("checks RP2040 separately", async () => {
    const pico = await inspectUf2("firmware-pico-2.7.26.uf2", sample(0xe48bff56, 0x10000000));
    checkDrive(driveInfo("Board-ID: RPI-RP2"), pico);
    expect(() => checkDrive(driveInfo(info), pico)).toThrow();
  });
  it("rechecks the drive before creating any file and distinguishes a reset during close", async () => {
    const write = vi.fn(),
      close = vi.fn().mockRejectedValueOnce(Error("ejected"));
    const file = await inspectUf2(name, sample());
    const handle = {
      getFileHandle: async (n: string) =>
        n === "INFO_UF2.TXT"
          ? { getFile: async () => ({ size: info.length, text: async () => info }) }
          : { createWritable: async () => ({ write, close }) },
    } as unknown as FileSystemDirectoryHandle;
    await expect(
      writeDrive({ handle, info: { ...driveInfo(info), id: "other" } }, file),
    ).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(await writeDrive({ handle, info: driveInfo(info) }, file)).toBe(false);
    expect(write).toHaveBeenCalledWith(file.bytes);
    expect(await writeDrive({ handle, info: driveInfo(info) }, file)).toBe(true);
  });
});
