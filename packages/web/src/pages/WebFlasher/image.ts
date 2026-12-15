import { md5 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";

const chips = new Map([
  [0, "ESP32"],
  [2, "ESP32-S2"],
  [5, "ESP32-C3"],
  [9, "ESP32-S3"],
  [13, "ESP32-C6"],
]);

export async function digest(data: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export async function inspect(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  // Espressif app image: 24 byte header, segment header, esp_app_desc_t.
  const target = /^firmware-([\w.-]+?)-\d+\.\d+\.\d+[\w.-]*\.bin$/i.exec(name)?.[1];
  if (
    !target ||
    /\.factory\.bin$/i.test(name) ||
    bytes.length < 288 ||
    bytes[0] !== 0xe9 ||
    view.getUint32(32, true) !== 0xabcd5432
  )
    throw Error("firmware-<target>-x.y.z.bin");
  const chip = chips.get(view.getUint16(12, true));
  if (!chip || bytes[23] !== 1 || !bytes[1] || bytes[1] > 16) throw Error("ESP-IDF / SHA-256");
  let end = 24;
  for (let i = 0; i < bytes[1]; i++) {
    if (end + 8 > bytes.length) throw Error("ESP segment");
    end += 8 + view.getUint32(end + 4, true);
  }
  const signedLength = Math.ceil((end + 1) / 16) * 16;
  if (
    signedLength + 32 !== bytes.length ||
    (await digest(bytes.slice(0, signedLength))) !==
      Array.from(bytes.slice(signedLength), (n) => n.toString(16).padStart(2, "0")).join("")
  )
    throw Error("SHA-256");
  return { name, target, chip, bytes, sha: await digest(bytes) };
}

export function updateAddress(table: Uint8Array, length: number) {
  const data = new DataView(table.buffer, table.byteOffset, table.byteLength);
  for (let i = 0; i + 32 <= table.length && data.getUint16(i, true) === 0x50aa; i += 32) {
    if (table[i + 2] !== 0 || table[i + 3] !== 0x10) continue;
    const offset = data.getUint32(i + 4, true);
    const size = data.getUint32(i + 8, true);
    if (
      offset === 0x10000 &&
      length > 0 &&
      length <= size &&
      size <= 0x1000000 &&
      !(data.getUint32(i + 28, true) & 1)
    )
      return offset;
    break;
  }
  throw Error("OTA_0 / 0x10000");
}

export type Part = { address: number; bytes: Uint8Array<ArrayBuffer>; sha: string; name: string };
export type Firmware = Awaited<ReturnType<typeof inspect>> & {
  install?: Part[];
  flashBytes?: number;
};

export async function fullInstall(
  app: Firmware,
  factory: Part,
  ota: Part,
  fs: Part,
): Promise<Firmware> {
  if (
    factory.bytes.length !== 0x10000 + app.bytes.length ||
    (await digest(factory.bytes.slice(0x10000))) !== app.sha ||
    factory.address !== 0
  )
    throw Error("Factory / app0");
  const table = factory.bytes.subarray(0x8000, 0x9000);
  updateAddress(table, app.bytes.length);
  const data = new DataView(table.buffer, table.byteOffset, table.byteLength);
  function check(part: Part, type: number, sub: number) {
    for (let i = 0; i < table.length && data.getUint16(i, true) === 0x50aa; i += 32) {
      if (
        table[i + 2] === type &&
        table[i + 3] === sub &&
        part.address === data.getUint32(i + 4, true) &&
        !(part.address % 4096) &&
        part.bytes.length &&
        part.bytes.length <= data.getUint32(i + 8, true) &&
        !data.getUint32(i + 28, true)
      )
        return;
    }
    throw Error("Partition " + part.name);
  }
  check(ota, 0, 17);
  check(fs, 1, 0x82);
  if (
    ota.address < factory.bytes.length ||
    fs.address < ota.address + ota.bytes.length ||
    (await inspect(app.name, ota.bytes)).chip !== app.chip
  )
    throw Error("OTA / filesystem");
  return { ...app, install: [factory, ota, fs] };
}

export async function darkInstall(
  app: Firmware,
  factory: Part,
  fs: Omit<Part, "address">,
): Promise<Firmware> {
  // DarkMesh publishes the merged bootloader + partition table + app, and
  // LittleFS. Derive the writable range from that very image, never by model.
  const bytes = factory.bytes;
  const boot = app.chip === "ESP32" || app.chip === "ESP32-S2" ? 0x1000 : 0;
  if (
    bytes.length !== 0x10000 + app.bytes.length ||
    bytes[boot] !== 0xe9 ||
    bytes[boot + 12] !== app.bytes[12] ||
    bytes[boot + 13] !== app.bytes[13] ||
    (await digest(bytes.slice(0x10000))) !== app.sha ||
    factory.address !== 0
  )
    throw Error("Factory / bootloader / app0");
  const table = bytes.subarray(0x8000, 0x9000);
  updateAddress(table, app.bytes.length);
  const data = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let address = 0;
  let end = 0x9000;
  for (let i = 0; i < table.length && data.getUint16(i, true) === 0x50aa; i += 32) {
    const start = data.getUint32(i + 4, true);
    const size = data.getUint32(i + 8, true);
    if (start < end || !size || start % 4096 || size % 4096 || data.getUint32(i + 28, true))
      throw Error("Factory partition table");
    end = start + size;
    if (table[i + 2] === 1 && table[i + 3] === 0x82) {
      if (address || size !== fs.bytes.length || start < bytes.length) throw Error("LittleFS");
      address = start;
    }
  }
  if (!address) throw Error("LittleFS partition");
  return { ...app, install: [factory, { ...fs, address }], flashBytes: end };
}

function terminal(append: (text: string) => void) {
  return { clean() {}, write: append, writeLine: (line: string) => append(line + "\n") };
}
async function reboot(transport: import("esptool-js").Transport) {
  // Keep GPIO0 released while EN is pulsed, so the ESP starts the application.
  await transport.setDTR(false);
  await transport.setRTS(true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await transport.setRTS(false);
}

// Read the ROM chip type on explicit request. USB bridge IDs are not board IDs.
export async function probeEsp(port: SerialPort, append: (text: string) => void) {
  const { Transport, ESPLoader } = await import("esptool-js");
  const transport = new Transport(port);
  try {
    const loader = new ESPLoader({
      transport,
      romBaudrate: 115200,
      baudrate: 115200,
      terminal: terminal(append),
    });
    await loader.detectChip();
    const chip = loader.chip.CHIP_NAME;
    await reboot(transport);
    return chip;
  } finally {
    await transport.disconnect();
  }
}

export async function update(
  port: SerialPort,
  image: Firmware,
  progress: (pct: number) => void,
  baudrate = 115200,
  append: (text: string) => void = () => {},
  readback = true,
): Promise<"SHA-256" | "MD5" | "unverified"> {
  const { Transport, ESPLoader } = await import("esptool-js");
  // esptool-js formats and retains every received packet even with tracing
  // disabled. Avoid building multi-megabyte hex dumps during fast readback.
  class FlashTransport extends Transport {
    override trace() {}
    override hexConvert() {
      return "";
    }
  }
  const transport = new FlashTransport(port);
  try {
    const loader = new ESPLoader({
      transport,
      romBaudrate: 115200,
      baudrate,
      serialOptions: { baudRate: baudrate, bufferSize: 256 * 1024 },
      enableTracing: false,
      terminal: terminal(append),
    });
    await loader.main();
    loader.FLASH_READ_TIMEOUT = 6000;
    if (loader.chip.CHIP_NAME !== image.chip)
      throw Error(loader.chip.CHIP_NAME + " ≠ " + image.chip);
    const parts = image.install ?? [
      {
        ...image,
        address: updateAddress(await loader.readFlash(0x8000, 4096), image.bytes.length),
      },
    ];
    if (image.install) {
      if (!loader.IS_STUB) throw Error("Erase device · ESP stub");
      const size = (await loader.getFlashSize()) * 1024;
      if (
        !size ||
        size < (image.flashBytes ?? 0) ||
        parts.some((p) => p.address + p.bytes.length > size)
      )
        throw Error("Flash capacity");
    }
    const fileArray = parts.map(({ address, bytes }) => {
      let data = "";
      for (let i = 0; i < bytes.length; i += 8192)
        data += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { address, data };
    });
    append(image.install ? "Erase device + flash\n" : "Update OTA_0\n");
    for (const part of parts) append(part.name + " @ 0x" + part.address.toString(16) + "\n");
    await loader.writeFlash({
      fileArray,
      flashSize: "keep",
      flashFreq: "keep",
      flashMode: "keep",
      compress: true,
      eraseAll: !!image.install,
      reportProgress: (index, done, total) =>
        progress(Math.floor(((readback ? 80 : 95) * (index + done / total)) / parts.length)),
    });
    const method = readback ? "SHA-256" : "MD5";
    let verified = true;
    for (const [i, p] of parts.entries()) {
      append(method + " · " + p.name + "…\n");
      const expected = readback ? p.sha : bytesToHex(md5(p.bytes));
      let actual: string;
      try {
        if (readback) {
          const read = await loader.readFlash(p.address, p.bytes.length, (_, done, total) =>
            progress(80 + Math.floor((19 * (i + done / total)) / parts.length)),
          );
          actual = await digest(new Uint8Array(read));
        } else {
          actual = await loader.flashMd5sum(p.address, p.bytes.length);
        }
      } catch (error) {
        // A missing response after a completed write is not a hash mismatch.
        // Leave the loader even if no verification result could be obtained.
        verified = false;
        append(method + " · " + String(error) + "\n");
        break;
      }
      if (actual !== expected) throw Error("Readback " + method + " ≠ " + p.name);
    }
    append(method + (verified ? " OK" : " ?") + " · Reset RTS\n");
    await reboot(transport);
    if (!verified) return "unverified";
    progress(100);
    return method;
  } finally {
    await transport.disconnect();
  }
}
