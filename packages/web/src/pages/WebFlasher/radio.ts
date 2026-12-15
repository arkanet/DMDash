import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";

export type Radio = { num: number; target: string; hw: number; version: string };
const { Mesh, Admin, Portnums } = Protobuf;

function frame(payload: Protobuf.Mesh.ToRadio) {
  const b = toBinary(Mesh.ToRadioSchema, payload);
  return new Uint8Array([0x94, 0xc3, b.length >> 8, b.length & 255, ...b]);
}

// Serial boot messages and binary packets share the same stream. A header can
// straddle two USB transfers, and payloads can contain the sync bytes as data.
function packets() {
  let tail = new Uint8Array();
  return function* (chunk: Uint8Array) {
    const data = new Uint8Array(tail.length + chunk.length);
    data.set(tail);
    data.set(chunk, tail.length);
    let i = 0;
    while (i < data.length) {
      if (data[i] !== 0x94 || (i + 1 < data.length && data[i + 1] !== 0xc3)) {
        i++;
        continue;
      }
      if (i + 4 > data.length) break;
      const length = data[i + 2]! * 256 + data[i + 3]!;
      if (!length || length > 512) {
        i++;
        continue;
      }
      if (i + 4 + length > data.length) break;
      try {
        yield fromBinary(Mesh.FromRadioSchema, data.subarray(i + 4, i + 4 + length)).payloadVariant;
        i += 4 + length;
      } catch {
        i++;
      }
    }
    tail = data.slice(i);
  };
}

// SPECIAL_NONCE_ONLY_CONFIG skips the remote node database.
export async function identify(
  port: SerialPort,
  dfu?: Radio,
  attempt?: (n: number) => void,
): Promise<Radio> {
  if (port.readable || port.writable) throw Error("USB busy");
  await port.open({ baudRate: 115200 });
  try {
    if (!port.readable || !port.writable) throw Error("USB");
    // Release reset on USB-UART bridges. Native USB CDC devices need DTR.
    const vendor = port.getInfo?.().usbVendorId;
    const native = vendor !== 0x10c4 && vendor !== 0x1a86;
    await port.setSignals?.({ requestToSend: false, dataTerminalReady: native }).catch(() => {});
    const reader = (port.readable as ReadableStream<Uint8Array>).getReader();
    const writer = (port.writable as WritableStream<Uint8Array>).getWriter();
    const configId = 69420;
    const radio: Radio = { num: 0, target: "", hw: 0, version: "" };
    let receivedMetadata = false;
    const decode = packets();
    const request = frame(
      create(Mesh.ToRadioSchema, { payloadVariant: { case: "wantConfigId", value: configId } }),
    );
    let failure: unknown;
    const cancel = () => reader.cancel().catch(() => {});
    const timeout = setTimeout(cancel, 10000);
    // Opening the port can reboot an ESP. Retry while the application starts.
    const retries = [1600, 4200, 7200].map((delay, i) =>
      setTimeout(() => {
        if (radio.num || radio.hw || radio.target) return;
        attempt?.(i + 2);
        void writer.write(request).catch((e) => {
          failure = e;
          void cancel();
        });
      }, delay),
    );
    try {
      attempt?.(1);
      await writer.write(request);
      receive: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const p of decode(value)) {
          if (p.case === "myInfo") {
            radio.num = p.value.myNodeNum;
            radio.target = p.value.pioEnv.trim().toLowerCase();
            if (receivedMetadata && (radio.hw || radio.target)) break receive;
          }
          if (p.case === "metadata") {
            radio.hw = p.value.hwModel || radio.hw;
            radio.version = p.value.firmwareVersion;
            receivedMetadata = true;
            // A generic nRF52 model needs myInfo.pioEnv, even if metadata came first.
            if (
              radio.target ||
              (radio.hw && (radio.num || radio.hw !== Mesh.HardwareModel.NRF52_UNKNOWN))
            )
              break receive;
          }
          if (p.case === "nodeInfo" && radio.num && p.value.num === radio.num && p.value.user)
            radio.hw ||= p.value.user.hwModel;
          if (p.case === "configCompleteId" && p.value === configId) break receive;
        }
      }
      if (failure) throw failure;
      if (!(radio.hw || radio.target)) throw Error("USB · metadata");
      if (dfu) {
        if (!dfu.num || radio.num !== dfu.num || radio.hw !== dfu.hw || radio.target !== dfu.target)
          throw Error("Radio ID");
        const payload = toBinary(
          Admin.AdminMessageSchema,
          create(Admin.AdminMessageSchema, {
            payloadVariant: { case: "enterDfuModeRequest", value: true },
          }),
        );
        await writer.write(
          frame(
            create(Mesh.ToRadioSchema, {
              payloadVariant: {
                case: "packet",
                value: {
                  id: crypto.getRandomValues(new Uint32Array(1))[0] || 1,
                  from: radio.num,
                  to: radio.num,
                  payloadVariant: {
                    case: "decoded",
                    value: { portnum: Portnums.PortNum.ADMIN_APP, payload },
                  },
                },
              },
            }),
          ),
        );
      }
      return radio;
    } finally {
      clearTimeout(timeout);
      retries.forEach(clearTimeout);
      await cancel();
      writer.releaseLock();
      reader.releaseLock();
    }
  } finally {
    await port.close();
  }
}

export async function monitor(
  port: SerialPort,
  signal: AbortSignal,
  append: (text: string) => void,
) {
  if (port.readable || port.writable) throw Error("USB busy");
  await port.open({ baudRate: 115200 });
  try {
    if (!port.readable) throw Error("USB");
    const decoder = new TextDecoder();
    await (port.readable as ReadableStream<Uint8Array>).pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          append(decoder.decode(chunk, { stream: true }));
        },
      }),
      { signal },
    );
  } catch (e) {
    if (!signal.aborted) throw e;
  } finally {
    await port.close().catch(() => {});
  }
}
