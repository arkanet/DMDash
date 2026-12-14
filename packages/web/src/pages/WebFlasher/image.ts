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
  const target = /^firmware-(.+?)-\d+\.\d+\.\d+[^/]*\.bin$/i.exec(name)?.[1];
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

export type Firmware = Awaited<ReturnType<typeof inspect>>;

export async function update(port: SerialPort, image: Firmware, progress: (pct: number) => void) {
  const { Transport, ESPLoader } = await import("esptool-js");
  const transport = new Transport(port, true);
  try {
    const loader = new ESPLoader({
      transport,
      romBaudrate: 115200,
      baudrate: 115200,
      enableTracing: false,
    });
    await loader.main();
    if (loader.chip.CHIP_NAME !== image.chip)
      throw Error(loader.chip.CHIP_NAME + " ≠ " + image.chip);
    const address = updateAddress(await loader.readFlash(0x8000, 4096), image.bytes.length);
    let data = "";
    for (let i = 0; i < image.bytes.length; i += 8192)
      data += String.fromCharCode(...image.bytes.subarray(i, i + 8192));
    await loader.writeFlash({
      fileArray: [{ address, data }],
      flashSize: "keep",
      flashFreq: "keep",
      flashMode: "keep",
      compress: true,
      eraseAll: false,
      reportProgress: (_, done, total) => progress(Math.floor((done * 80) / total)),
    });
    const read = await loader.readFlash(address, image.bytes.length, (_, done, total) =>
      progress(80 + Math.floor((done * 19) / total)),
    );
    if ((await digest(new Uint8Array(read))) !== image.sha) throw Error("Readback SHA-256");
    await transport.setRTS(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await transport.setRTS(false);
    progress(100);
  } finally {
    await transport.disconnect();
  }
}
