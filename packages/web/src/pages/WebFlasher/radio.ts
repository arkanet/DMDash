import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { Protobuf, Utils } from "@meshtastic/core";

export type Radio = { num: number; target: string; hw: number; version: string };
const { Mesh, Admin, Portnums } = Protobuf;

function frame(payload: Protobuf.Mesh.ToRadio) {
  const b = toBinary(Mesh.ToRadioSchema, payload);
  return new Uint8Array([0x94, 0xc3, b.length >> 8, b.length & 255, ...b]);
}

// Request local configuration only. No nodes, channels or keys are persisted.
export async function identify(port: SerialPort, dfu?: Radio): Promise<Radio> {
  if (port.readable || port.writable) throw Error("USB busy");
  await port.open({ baudRate: 115200 });
  const stop = new AbortController();
  const timeout = setTimeout(() => stop.abort(), 10000);
  try {
    if (!port.readable || !port.writable) throw Error("USB");
    const pipe = Utils.fromDeviceStream();
    const done = (port.readable as ReadableStream<Uint8Array>)
      .pipeTo(pipe.writable, { signal: stop.signal })
      .catch(() => {});
    const reader = pipe.readable.getReader();
    const writer = (port.writable as WritableStream<Uint8Array>).getWriter();
    const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
    const radio: Radio = { num: 0, target: "", hw: 0, version: "" };
    try {
      await writer.write(
        frame(create(Mesh.ToRadioSchema, { payloadVariant: { case: "wantConfigId", value: id } })),
      );
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type !== "packet") continue;
        const p = fromBinary(Mesh.FromRadioSchema, value.data).payloadVariant;
        if (p.case === "myInfo") {
          radio.num = p.value.myNodeNum;
          radio.target = p.value.pioEnv;
        }
        if (p.case === "metadata") {
          radio.hw = p.value.hwModel;
          radio.version = p.value.firmwareVersion;
        }
        if (p.case === "nodeInfo" && p.value.num === radio.num && p.value.user)
          radio.hw ||= p.value.user.hwModel;
        if (p.case === "configCompleteId" && p.value === id) break;
        if (radio.num && radio.version && (radio.hw || radio.target)) break;
      }
      if (!radio.num || !(radio.hw || radio.target)) throw Error("USB · metadata");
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
                  id,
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
      stop.abort();
      writer.releaseLock();
      reader.releaseLock();
      await done;
    }
  } finally {
    clearTimeout(timeout);
    await port.close().catch(() => {});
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
