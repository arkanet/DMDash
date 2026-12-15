import { describe, it, expect, vi } from "vitest";
import { update, digest, probeEsp } from "./image";

const mock = vi.hoisted(() => ({
  chip: { CHIP_NAME: "ESP32-S3" },
  getFlashSize: vi.fn(),
  readFlash: vi.fn(),
  writeFlash: vi.fn(),
  disconnect: vi.fn(),
  setRTS: vi.fn(),
  setDTR: vi.fn(),
  flashMd5sum: vi.fn(),
}));
vi.mock("esptool-js", () => ({
  Transport: class {
    disconnect = mock.disconnect;
    setRTS = mock.setRTS;
    setDTR = mock.setDTR;
  },
  ESPLoader: class {
    main = vi.fn();
    IS_STUB = true;
    detectChip = vi.fn();
    constructor(options: { terminal: { writeLine: (v: string) => void } }) {
      options.terminal.writeLine("esptool-js");
    }
    chip = mock.chip;
    getFlashSize = mock.getFlashSize;
    flashMd5sum = mock.flashMd5sum;
    readFlash = mock.readFlash;
    writeFlash = mock.writeFlash;
  },
}));
async function image() {
  const bytes = new Uint8Array([0xe9, 255, 1, 0]);
  return { name: "demo.bin", target: "test", chip: "ESP32-S3", bytes, sha: await digest(bytes) };
}
function table() {
  const bytes = new Uint8Array(4096);
  bytes.set([0xaa, 0x50, 0, 16, 0, 0, 1, 0, 0, 0, 32]);
  return bytes;
}
describe("Web Serial", () => {
  it("refuses a different chip before writing and releases the port", async () => {
    await expect(
      update({} as SerialPort, { ...(await image()), chip: "ESP32" }, vi.fn()),
    ).rejects.toThrow("ESP32-S3");
    expect(mock.writeFlash).not.toHaveBeenCalled();
    expect(mock.disconnect).toHaveBeenCalledOnce();
  });
  it("does not reset or indicate success after bad readback", async () => {
    mock.readFlash.mockResolvedValueOnce(table()).mockResolvedValueOnce(new Uint8Array(4));
    const progress = vi.fn();
    await expect(update({} as SerialPort, await image(), progress)).rejects.toThrow("Readback");
    expect(mock.writeFlash).toHaveBeenCalledWith(
      expect.objectContaining({
        eraseAll: false,
        fileArray: [expect.objectContaining({ address: 65536 })],
      }),
    );
    expect(mock.setRTS).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalledWith(100);
    expect(mock.disconnect).toHaveBeenCalledOnce();
  });
  it("resets after verified readback", async () => {
    const file = await image(),
      progress = vi.fn();
    mock.readFlash.mockResolvedValueOnce(table()).mockResolvedValueOnce(file.bytes);
    await update({} as SerialPort, file, progress);
    expect(mock.setRTS.mock.calls).toEqual([[true], [false]]);
    expect(progress).toHaveBeenCalledWith(100);
    expect(mock.disconnect).toHaveBeenCalledOnce();
  });
  it("checks total flash size before full erase and verifies all installed parts", async () => {
    mock.writeFlash.mockClear();
    const app = await image();
    const install = [0, 0x650000, 0xc90000].map((address) => ({ ...app, address }));
    mock.getFlashSize.mockResolvedValueOnce(4096).mockResolvedValueOnce(16384);
    await expect(update({} as SerialPort, { ...app, install }, vi.fn())).rejects.toThrow(
      "capacity",
    );
    expect(mock.writeFlash).not.toHaveBeenCalled();
    mock.readFlash.mockClear().mockResolvedValue(app.bytes);
    await update({} as SerialPort, { ...app, install }, vi.fn());
    expect(mock.writeFlash).toHaveBeenCalledWith(expect.objectContaining({ eraseAll: true }));
    expect(mock.readFlash.mock.calls.map((args) => args[0])).toEqual([0, 0x650000, 0xc90000]);
  });
});
it("probes only the ESP chip and disconnects without erase or write", async () => {
  mock.writeFlash.mockClear();
  const append = vi.fn();
  expect(await probeEsp({} as SerialPort, append)).toBe("ESP32-S3");
  expect(append).toHaveBeenCalledWith("esptool-js\n");
  expect(mock.writeFlash).not.toHaveBeenCalled();
  expect(mock.disconnect).toHaveBeenCalledOnce();
});
it("prints the loader, erase plan and verification in order", async () => {
  const app = await image();
  mock.getFlashSize.mockResolvedValue(16384);
  mock.readFlash.mockResolvedValue(app.bytes);
  const lines: string[] = [];
  await update(
    {} as SerialPort,
    {
      ...app,
      install: [
        { ...app, address: 0 },
        { ...app, address: 0xc90000 },
      ],
    },
    vi.fn(),
    115200,
    (s) => lines.push(s),
  );
  expect(lines.join("")).toMatch(/esptool-js.*Erase device.*0xc90000.*SHA-256 OK.*Reset RTS/s);
});
describe("Heltec V4 · post-write checks", () => {
  it("releases BOOT, pulses reset and reports incomplete verification on a serial timeout", async () => {
    mock.readFlash
      .mockResolvedValueOnce(table())
      .mockRejectedValueOnce(Error("No serial data received."));
    const log: string[] = [];
    const progress = vi.fn();
    const result = await update({} as SerialPort, await image(), progress, 921600, (s) =>
      log.push(s),
    );
    expect(result).toBe("unverified");
    expect(progress).not.toHaveBeenCalledWith(100);
    expect(log.join("")).toContain("No serial data received.");
    expect(mock.setDTR).toHaveBeenCalledWith(false);
    expect(mock.setDTR.mock.invocationCallOrder[0]).toBeLessThan(
      mock.setRTS.mock.invocationCallOrder[0]!,
    );
    expect(mock.setRTS.mock.calls).toEqual([[true], [false]]);
    expect(mock.setRTS.mock.invocationCallOrder[1]).toBeLessThan(
      mock.disconnect.mock.invocationCallOrder[0]!,
    );
  });
  it("uses the chip checksum without reading back the application when SHA is off", async () => {
    mock.readFlash.mockResolvedValueOnce(table());
    mock.flashMd5sum.mockResolvedValueOnce("d98d2da75706de440be495162121d9aa");
    const result = await update({} as SerialPort, await image(), vi.fn(), 921600, vi.fn(), false);
    expect(result).toBe("MD5");
    expect(mock.readFlash.mock.calls).toEqual([[0x8000, 4096]]);
    expect(mock.flashMd5sum).toHaveBeenCalledWith(0x10000, 4);
    expect(mock.setRTS.mock.calls).toEqual([[true], [false]]);
  });
  it("checks all clean-install parts and blocks a confirmed checksum mismatch", async () => {
    const app = await image();
    const install = [0, 0xc90000].map((address) => ({ ...app, address }));
    mock.getFlashSize.mockResolvedValueOnce(16384);
    mock.flashMd5sum
      .mockResolvedValueOnce("d98d2da75706de440be495162121d9aa")
      .mockResolvedValueOnce("0".repeat(32));
    await expect(
      update({} as SerialPort, { ...app, install }, vi.fn(), 921600, vi.fn(), false),
    ).rejects.toThrow("MD5");
    expect(mock.flashMd5sum.mock.calls).toEqual([
      [0, 4],
      [0xc90000, 4],
    ]);
    expect(mock.readFlash).not.toHaveBeenCalled();
    expect(mock.setRTS).not.toHaveBeenCalled();
  });
  it("does not boot an interrupted write", async () => {
    mock.readFlash.mockResolvedValueOnce(table());
    mock.writeFlash.mockRejectedValueOnce(Error("interrupted"));
    await expect(update({} as SerialPort, await image(), vi.fn(), 921600)).rejects.toThrow(
      "interrupted",
    );
    expect(mock.setRTS).not.toHaveBeenCalled();
    expect(mock.disconnect).toHaveBeenCalledOnce();
  });
});
