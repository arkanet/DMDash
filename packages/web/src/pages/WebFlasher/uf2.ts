import { digest, type Firmware } from "./image";

export const picker =
  typeof window === "undefined"
    ? undefined
    : (
        window as Window & {
          showDirectoryPicker?: (options: {
            mode: "readwrite";
            id: string;
          }) => Promise<FileSystemDirectoryHandle>;
        }
      ).showDirectoryPicker?.bind(window);

export async function inspectUf2(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Firmware> {
  const target = /^firmware-([\w.-]+?)-\d+\.\d+\.\d+[\w.-]*\.uf2$/i.exec(name)?.[1];
  if (!target || !bytes.length || bytes.length % 512) throw Error("firmware-<target>-x.y.z.uf2");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u = (i: number) => v.getUint32(i, true);
  const family = u(28),
    start = u(12);
  const pico = family === 0xe48bff56 && start === 0x10000000;
  if (!pico && !(family === 0xada52840 && [0x26000, 0x27000].includes(start)))
    throw Error("UF2 family / offset");
  // Only application blocks. Refuse bootloader, non-flash, overlapping and truncated blocks.
  const limit = pico ? 0x11000000 : 0xf4000;
  let next = start;
  for (let i = 0; i < bytes.length; i += 512) {
    const len = u(i + 16);
    if (
      u(i) !== 0x0a324655 ||
      u(i + 4) !== 0x9e5d5157 ||
      u(i + 508) !== 0x0ab16f30 ||
      u(i + 8) !== 0x2000 ||
      u(i + 28) !== family ||
      u(i + 20) !== i / 512 ||
      u(i + 24) !== bytes.length / 512 ||
      !len ||
      len > 476 ||
      len % 4 ||
      u(i + 12) < next ||
      u(i + 12) + len > limit
    )
      throw Error("UF2 block " + i / 512);
    next = u(i + 12) + len;
  }
  return { name, target, chip: pico ? "RP2040" : "nRF52840", bytes, sha: await digest(bytes) };
}

export function driveInfo(text: string) {
  const id = /^Board-ID:[ \t]*(.+)$/im.exec(text)?.[1]?.trim();
  if (!id || id.length > 128) throw Error("INFO_UF2.TXT / Board-ID");
  const model = /^Model:[ \t]*(.+)$/im.exec(text)?.[1]?.trim();
  const version = /(?:UF2 Bootloader|Ver:)\s+([^\s]+)/i.exec(text)?.[1];
  const sd = /SoftDevice:\s*S140\s+([0-9.]+)/i.exec(text)?.[1];
  return { id, model, version, sd };
}
export type DriveInfo = ReturnType<typeof driveInfo>;
export type Drive = { handle: FileSystemDirectoryHandle; info: DriveInfo };
export async function readDrive(handle: FileSystemDirectoryHandle): Promise<Drive> {
  const f = await (await handle.getFileHandle("INFO_UF2.TXT")).getFile();
  if (f.size > 16384) throw Error("INFO_UF2.TXT");
  return { handle, info: driveInfo(await f.text()) };
}

const boardHints: [RegExp, RegExp][] = [
  [/rak4631/i, /^(rak4631|rak_wismeshtag)/i],
  [/rak3401/i, /^rak3401/i],
  [/xiao/i, /xiao.*nrf/i],
  [/techo/i, /^t-echo/i],
  [/t1000/i, /t1000/i],
  [/^Heltec-T096-v1$/i, /^heltec-mesh-node-t096$/i],
  [/ht-n5262\b/i, /t114/i],
  [/thinknode[-_ ]?m1\b/i, /thinknode_m1/i],
  [/tracker l1/i, /tracker_l1/i],
];
export function driveCandidates(info: DriveInfo, targets: string[]) {
  const hint = boardHints.find(([pattern]) => pattern.test(info.id));
  return hint ? targets.filter((t) => hint[1].test(t)) : [];
}

export function checkDrive(info: DriveInfo, file: Firmware) {
  const pico = /rp2|rpi-rp|pico/i.test(info.id + " " + info.model);
  if (pico && file.chip === "RP2040") return;
  if (
    pico ||
    file.chip !== "nRF52840" ||
    !(
      /nrf52/i.test(info.id + " " + info.model) ||
      info.sd ||
      boardHints.some(([id]) => id.test(info.id))
    )
  )
    throw Error("Board-ID / " + file.chip);
  const v = new DataView(file.bytes.buffer, file.bytes.byteOffset);
  if (info.sd && !(v.getUint32(12, true) === 0x26000 ? /^6\.1\./ : /^7\.3\./).test(info.sd))
    throw Error("SoftDevice S140 " + info.sd);
  if (boardHints.some(([id, target]) => id.test(info.id) && !target.test(file.target)))
    throw Error(info.id + " ≠ " + file.target);
}

// These errors can also occur on a mounted drive. Check the original volume
// before treating them as a possible reboot. Never retry a write automatically.
function mayBeDetached(error: unknown) {
  return (
    error instanceof DOMException &&
    ["InvalidStateError", "NotFoundError", "NotReadableError", "UnknownError"].includes(error.name)
  );
}

export async function writeDrive(drive: Drive, file: Firmware) {
  const { info } = await readDrive(drive.handle);
  if (info.id !== drive.info.id) throw Error("Board-ID");
  checkDrive(info, file);
  const h = await drive.handle.getFileHandle(file.name, { create: true });
  const writer = await h.createWritable();
  let phase = "write";
  try {
    await writer.write(file.bytes);
    phase = "close";
    await writer.close();
    return { state: "copied" } as const;
  } catch (error) {
    if (phase === "write") await writer.abort().catch(() => {});
    if (mayBeDetached(error)) {
      try {
        await readDrive(drive.handle);
      } catch (probeError) {
        if (mayBeDetached(probeError)) return { state: "disconnected", phase, error } as const;
      }
    }
    throw error;
  }
}
