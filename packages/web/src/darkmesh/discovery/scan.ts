import { create } from "@bufbuild/protobuf";
import { useAppStore, useDeviceStore, type Device } from "@core/stores";
import {
  markExpectedDeviceReconnect,
  isExpectedRebootDisconnectError,
} from "@core/utils/rebootReconnect";
import { Protobuf } from "@meshtastic/core";
import { create as store } from "zustand";
import { collector, type Result } from "./collect";

export const Preset = Protobuf.Config.Config_LoRaConfig_ModemPreset;
type LoRa = Protobuf.Config.Config_LoRaConfig;
export const options = [
  Preset.LONG_FAST,
  Preset.MEDIUM_FAST,
  Preset.MEDIUM_SLOW,
  Preset.SHORT_FAST,
  Preset.SHORT_SLOW,
  Preset.LONG_MODERATE,
  Preset.LONG_SLOW,
];
export type Session = { start: number; self: number; results: Result[]; stopped: boolean };
type State = {
  phase: "idle" | "listen" | "tune" | "restore";
  label: string;
  left: number;
  error: string;
  live?: Result;
  latest?: Session;
};
export const useScan = store<State>(() => ({ phase: "idle", label: "", left: 0, error: "" }));
const publish = useScan.setState;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// A failed commit leaves the old link with a stale snapshot. A fresh radio
// handshake is required before that snapshot can be trusted again.
const unverified = new WeakSet<NonNullable<Device["connection"]>>();
let stop = false;
export function cancel() {
  stop = true;
}
const key = (id: number) => "darkmesh.discovery.restore." + id;
export const historyKey = (id: number) => "darkmesh.discovery.history." + id;
type Home = Pick<LoRa, "modemPreset" | "txEnabled" | "channelNum" | "region">;
export function pending(id: number) {
  try {
    return localStorage.getItem(key(id)) !== null;
  } catch {
    return false;
  }
}
// DeviceStore reuses a saved device across reconnects. Require the current
// transport to have actually delivered the identity, CH0 and radio config.
type Link = NonNullable<Device["connection"]>;
const snapshots = new WeakMap<Link, { self?: number; primary?: boolean; lora?: boolean }>();
export function observeRadio(link: Link) {
  const snapshot: { self?: number; primary?: boolean; lora?: boolean } = {};
  snapshots.set(link, snapshot);
  link.events.onMyNodeInfo.subscribe((info) => {
    snapshot.self = info.myNodeNum;
  });
  link.events.onChannelPacket.subscribe((channel) => {
    if (channel.index === 0) snapshot.primary = true;
  });
  link.events.onConfigPacket.subscribe((config) => {
    if (config.payloadVariant.case === "lora") snapshot.lora = true;
  });
}
// A preset changes only the LoRa config. The firmware keeps the channel
// name and key and derives the automatic slot from the active CH0 name.
export function scanBlocker(d: Device) {
  const link = d.connection;
  if (!link || d.connectionId == null || !d.myNodeNum || d.connectionPhase !== "configured")
    return "offline";
  const snapshot = snapshots.get(link);
  if (unverified.has(link) || snapshot?.self !== d.myNodeNum) return "reconnect";
  const primary = d.channels.get(0);
  if (
    !snapshot.primary ||
    primary?.role !== Protobuf.Channel.Channel_Role.PRIMARY ||
    !primary.settings
  )
    return "primary";
  const lora = d.config.lora;
  if (!snapshot.lora || !lora) return "config";
  if (d.pendingSettingsChanges || d.changeRegistry.changes.size) return "changes";
  if (!lora.region) return "region";
  if (!lora.usePreset || !Preset[lora.modemPreset]) return "preset";
  if (lora.overrideFrequency) return "frequency";
  if (lora.channelNum > 255) return "slot";
  return undefined;
}

export function ready(d: Device) {
  return !scanBlocker(d);
}
function profile({ modemPreset, txEnabled, channelNum, region }: LoRa): Home {
  return { modemPreset, txEnabled, channelNum, region };
}
function matches(lora: LoRa, goal: Home) {
  return (
    lora.usePreset &&
    lora.modemPreset === goal.modemPreset &&
    lora.channelNum === goal.channelNum &&
    lora.txEnabled === goal.txEnabled &&
    lora.region === goal.region
  );
}
function current(self: number, connectionId: number) {
  const d = useDeviceStore.getState().getDevice(useAppStore.getState().selectedDeviceId);
  if (d?.connectionPhase !== "configured" || !d.connection || !d.config.lora) return;
  if (d.myNodeNum !== self || d.connectionId !== connectionId) throw Error("Radio ID");
  return { device: d, link: d.connection, lora: d.config.lora };
}
async function tune(self: number, id: number, goal: Home) {
  const before = current(self, id);
  if (before && unverified.has(before.link)) throw Error("Reconnect required");
  if (!before || !ready(before.device) || before.lora.region !== goal.region)
    throw Error("LoRa / CH0");
  if (matches(before.lora, goal)) return;
  unverified.add(before.link);
  const value = create(Protobuf.Config.Config_LoRaConfigSchema, { ...before.lora, ...goal });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      before.link.setConfig(
        create(Protobuf.Config.ConfigSchema, { payloadVariant: { case: "lora", value } }),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("Config timeout")), 20000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (current(self, id)?.link !== before.link) throw Error("Radio disconnected");
  markExpectedDeviceReconnect(id);
  let failure: unknown;
  void before.link.commitEditSettings().catch((e) => {
    if (!isExpectedRebootDisconnectError(e)) failure = e;
  });
  // Require a freshly configured connection, not a local optimistic config update.
  const deadline = Date.now() + 65000;
  while (Date.now() < deadline) {
    await sleep(500);
    if (failure) throw failure;
    const after = current(self, id);
    if (!after || after.link === before.link) continue;
    if (!ready(after.device)) continue;
    if (!matches(after.lora, goal)) throw Error("LoRa readback");
    return;
  }
  throw Error("Reconnect timeout");
}

export function usesCustomPrimary(d: Device) {
  const ch = d.channels.get(0)?.settings;
  return !ch || ch.name !== "" || ch.psk.length !== 1 || ch.psk[0] !== 1 || !!ch.$unknown?.length;
}

export async function scan(
  d: Device,
  targets: number[],
  seconds: number,
  { recover, allowCustomPrimary }: { recover?: boolean; allowCustomPrimary?: boolean } = {},
) {
  if (useScan.getState().phase !== "idle" || !d.myNodeNum || d.connectionId == null) return;
  const self = d.myNodeNum,
    id = d.connectionId;
  const session: Session = { self, start: Date.now(), results: [], stopped: false };
  const protect = (e: BeforeUnloadEvent) => {
    e.preventDefault();
    e.returnValue = true;
  };
  let home: Home | undefined;
  let error = "";
  stop = false;
  publish({ phase: "tune", label: "", error: "", live: undefined });
  window.addEventListener("beforeunload", protect);
  try {
    const start = current(self, id);
    if (!start) throw Error("Radio offline");
    if (recover) {
      if (start.link !== d.connection || !ready(start.device)) throw Error("CH0 / LoRa");
      const saved: Home = JSON.parse(localStorage.getItem(key(self)) ?? "null");
      if (
        !saved ||
        !Number.isInteger(saved.modemPreset) ||
        !Preset[saved.modemPreset] ||
        typeof saved.txEnabled !== "boolean" ||
        !Number.isInteger(saved.channelNum) ||
        saved.channelNum < 0 ||
        saved.channelNum > 255 ||
        saved.region !== start.lora.region
      )
        throw Error("Backup");
      home = profile({ ...start.lora, ...saved });
      return;
    }
    if (
      !Number.isInteger(seconds) ||
      seconds < 10 ||
      seconds > 3600 ||
      targets.some((t) => !options.includes(t)) ||
      pending(self)
    )
      throw Error("Scan settings");
    if (targets.length) {
      if (start.link !== d.connection || !ready(start.device)) throw Error("CH0 / LoRa");
      if (usesCustomPrimary(start.device) && !allowCustomPrimary) throw Error("Confirm CH0");
      const original = profile(start.lora);
      localStorage.setItem(key(self), JSON.stringify(original));
      home = original;
    }
    for (const preset of targets.length ? targets : [start.lora.modemPreset]) {
      if (stop) break;
      const label = !home && !start.lora.usePreset ? "Custom" : (Preset[preset] ?? String(preset));
      publish({ phase: "tune", label, live: undefined });
      if (home)
        await tune(self, id, { ...home, modemPreset: preset, channelNum: 0, txEnabled: false });
      if (stop) break;
      const radio = current(self, id);
      if (!radio) throw Error("Radio offline");
      const data = collector(self, !!home);
      const started = Date.now();
      const unsubscribe = radio.link.events.onMeshPacket.subscribe(data.receive);
      try {
        while (!stop) {
          const active = current(self, id);
          if (
            active?.link !== radio.link ||
            active.lora.modemPreset !== preset ||
            active.lora.channelNum !== radio.lora.channelNum
          )
            throw Error("Radio / preset");
          const elapsed = Math.floor((Date.now() - started) / 1000);
          if (elapsed >= seconds) break;
          publish({ phase: "listen", left: seconds - elapsed, live: data.result(label, elapsed) });
          await sleep(500);
        }
      } finally {
        unsubscribe();
        session.results.push(data.result(label, Math.floor((Date.now() - started) / 1000)));
      }
    }
  } catch (e) {
    error = String(e);
  } finally {
    if (home) {
      publish({ phase: "restore", label: Preset[home.modemPreset] ?? "", live: undefined });
      try {
        await tune(self, id, home);
        localStorage.removeItem(key(self));
      } catch (e) {
        error = "Restore · " + String(e);
      }
    }
    window.removeEventListener("beforeunload", protect);
    session.stopped = stop || !!error;
    if (session.results.length) {
      try {
        const previous: Session[] = JSON.parse(localStorage.getItem(historyKey(self)) ?? "[]");
        localStorage.setItem(historyKey(self), JSON.stringify([session, ...previous].slice(0, 10)));
      } catch {
        error += " · History unavailable";
      }
      publish({ latest: session });
    }
    publish({ phase: "idle", error, live: undefined });
  }
}
