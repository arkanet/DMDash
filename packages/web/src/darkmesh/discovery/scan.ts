import { isAtLeastVersion } from "@core/utils/settingsCapabilities";
import { loraPresets, presetRegion } from "@core/utils/loraPresets";
import { DISCOVERY_RECONNECT_MS } from "@core/constants/connection";
import { clone, create, toBinary, fromBinary, equals } from "@bufbuild/protobuf";
import { useAppStore, useDeviceStore, type Device } from "@core/stores";
import {
  clearExpectedDeviceReconnect,
  markExpectedDeviceReconnect,
  isExpectedRebootDisconnectError,
} from "@core/utils/rebootReconnect";
import { Protobuf } from "@meshtastic/core";
import { create as store } from "zustand";
import { collector, type Result } from "./collect";

export const Preset = Protobuf.Config.Config_LoRaConfig_ModemPreset;
type LoRa = Protobuf.Config.Config_LoRaConfig;
export function scanOptions(d: Device, region = d.config.lora?.region) {
  if (!region) return [];
  return loraPresets(region, d.metadata?.get(0)?.firmwareVersion, d.regionPresets).presets;
}
// Include only timings and fixed event codes, never BLE identifiers or payloads.
export type BleEvent =
  | "lora-write"
  | "live-verified"
  | "boot-wait"
  | "open"
  | "open-polling"
  | "device-listed"
  | "device-missing"
  | "list-unavailable"
  | "watch-start"
  | "watch-unavailable"
  | "watch-failed"
  | "watch-timeout"
  | "advertisement"
  | "gatt-connecting"
  | "gatt-connected"
  | "gatt-ready"
  | "out-of-range"
  | "open-timeout"
  | "open-failed"
  | "config-started"
  | "config-stalled"
  | "config-incomplete"
  | "configured"
  | "picker-requested"
  | "picker-dismissed"
  | "open-interrupted"
  | "page-reload"
  | "picker-timeout"
  | "picker-cancelled"
  | "picker-blocked"
  | "picker-failed"
  | "picker-mismatch"
  | "cached-retry"
  | "manual"
  | "paused"
  | "timeout"
  | "disconnected";
type BleTrace = {
  preset: string;
  phase: "tune" | "restore" | "listen";
  events: { ms: number; event: BleEvent }[];
};
export type Session = {
  start: number;
  self: number;
  results: Result[];
  stopped: boolean;
  listeningComplete?: boolean;
  bluetooth?: BleTrace[];
  restore?: {
    expectedTx: boolean;
    observedTx?: boolean;
    verified: boolean;
    retried: boolean;
    recovery?: "late" | "manual";
  };
};
function trace(session: Session, phase: BleTrace["phase"], preset: string) {
  const started = Date.now();
  const entry: BleTrace = { preset, phase, events: [] };
  (session.bluetooth ??= []).push(entry);
  function record(event: BleEvent) {
    if (event === "picker-requested") record.requiresChoice = true;
    if (event === "manual" || event === "cached-retry") record.requiresChoice = false;
    if (entry.events.length === 80) entry.events.splice(1, 1);
    entry.events.push({ ms: Date.now() - started, event });
    if (event === "out-of-range" || event === "advertisement" || event === "gatt-ready")
      publish({ outOfRange: event === "out-of-range" });
  }
  record.requiresChoice = false;
  return record;
}
type State = {
  phase: "idle" | "listen" | "tune" | "restore";
  label: string;
  left: number;
  error: string;
  live?: Result;
  latest?: Session;
  step?: string;
  waiting?: { id: number; self: number; record?: (event: BleEvent) => void };
  paused?: (until?: number) => void;
  pausedSession?: Session;
  stopping?: boolean;
  retryTx?: boolean;
  outOfRange?: boolean;
  restored?: Home & { self: number; manual: boolean };
};
export const useScan = store<State>(() => ({ phase: "idle", label: "", left: 0, error: "" }));
const publish = useScan.setState;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// A failed commit leaves the old link with a stale snapshot. A fresh radio
// handshake is required before that snapshot can be trusted again.
const unverified = new WeakSet<NonNullable<Device["connection"]>>();
let stop = false;
export function cancel() {
  const { paused } = useScan.getState();
  if (paused) {
    paused();
    return;
  }
  stop = true;
  publish({ stopping: true });
}
const key = (id: number) => "darkmesh.discovery.restore." + id;
export const historyKey = (id: number) => "darkmesh.discovery.history." + id;
type Home = Pick<LoRa, "modemPreset" | "txEnabled" | "channelNum" | "region"> & {
  snapshot?: number[];
};
const schema = Protobuf.Config.Config_LoRaConfigSchema;
function settings(base: LoRa, goal: Home) {
  const { snapshot, ...fields } = goal;
  const config = snapshot ? fromBinary(schema, Uint8Array.from(snapshot)) : clone(schema, base);
  return Object.assign(config, fields);
}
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
const snapshots = new WeakMap<
  Link,
  { self?: number; primary?: boolean; lora?: boolean; position?: boolean }
>();
export function hasPositionSnapshot(link: Link, node: number) {
  const snapshot = snapshots.get(link);
  return snapshot?.self === node && snapshot.position === true;
}
export function hasRadioSnapshot(link: Link) {
  const snapshot = snapshots.get(link);
  return !!(snapshot?.self && snapshot.primary && snapshot.lora);
}
type ReconnectHandler = (
  until: number,
  reboot: boolean,
  record: (event: BleEvent) => void,
) => void | (() => void);
const handlers = new WeakMap<Link, ReconnectHandler>();
const serialRecovery = new WeakMap<Link, () => void>();
function liveSerial(d: Device, link: Link) {
  return isAtLeastVersion(d.metadata?.get(0)?.firmwareVersion, [2, 8, 3])
    ? serialRecovery.get(link)
    : undefined;
}
const watchSupport = new WeakMap<Link, boolean>();
const retryStalled = new WeakMap<Link, () => Promise<boolean>>();
export function bluetoothWatchSupport(link: Device["connection"]) {
  return link ? watchSupport.get(link) : undefined;
}
export function observeRadio(
  link: Link,
  reconnect?: ReconnectHandler,
  watchAvailable?: boolean,
  retry?: () => Promise<boolean>,
  reopenSerial?: () => void,
) {
  if (reopenSerial) serialRecovery.set(link, reopenSerial);
  if (retry) retryStalled.set(link, retry);
  if (reconnect && watchAvailable !== undefined) watchSupport.set(link, watchAvailable);
  if (reconnect) handlers.set(link, reconnect);
  const snapshot: { self?: number; primary?: boolean; lora?: boolean; position?: boolean } = {};
  snapshots.set(link, snapshot);
  link.events.onMyNodeInfo.subscribe((info) => {
    snapshot.self = info.myNodeNum;
  });
  link.events.onChannelPacket.subscribe((channel) => {
    if (channel.index === 0) snapshot.primary = true;
  });
  link.events.onConfigPacket.subscribe((config) => {
    if (config.payloadVariant.case === "lora") snapshot.lora = true;
    if (config.payloadVariant.case === "position") snapshot.position = true;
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
function profile(lora: LoRa): Home {
  const { modemPreset, txEnabled, channelNum, region } = lora;
  return {
    modemPreset,
    txEnabled,
    channelNum,
    region,
    snapshot: Array.from(toBinary(schema, lora)),
  };
}
export function matches(lora: LoRa, goal: Home) {
  return (
    lora.usePreset &&
    !lora.overrideFrequency &&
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
class ClosedPause extends Error {
  constructor(readonly timedOutAt: number) {
    super("Reconnect timeout");
  }
}

// A user may already be choosing a radio. Bound that grace period too:
// a missing peripheral must never leave Discovery running indefinitely.
const RECOVERY_GRACE_MS = 45000;
function pauseForBluetooth(
  session: Session,
  id: number,
  link: Link,
  record?: (event: BleEvent) => void,
) {
  if (!record) throw Error("Reconnect timeout");
  const conn = useDeviceStore
    .getState()
    .getSavedConnections()
    .find((c) => c.id === id);
  if (
    conn?.type !== "bluetooth" ||
    !conn.deviceId ||
    conn.transport === "native" ||
    !navigator.bluetooth?.requestDevice ||
    conn.status !== "error" ||
    !pending(session.self)
  )
    throw Error("Reconnect timeout");
  record("paused");
  const timedOutAt = Date.now();
  // Manual restores have their own trace but belong to the existing session.
  if (!session.restore || session.results.length) saveSession({ ...session, stopped: true });
  return new Promise<number>((resolve, reject) => {
    const paused = (until?: number) => {
      if (useScan.getState().paused !== paused) return;
      clearInterval(countdown);
      publish({
        paused: undefined,
        pausedSession: undefined,
        left: until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0,
      });
      if (until) resolve(until);
      else reject(new ClosedPause(timedOutAt));
    };
    const countdown = setInterval(() => {
      const remaining = RECOVERY_GRACE_MS - (Date.now() - timedOutAt);
      if (remaining <= 0) paused();
      else publish({ left: Math.ceil(remaining / 1000) });
    }, 1000);
    publish({ paused, pausedSession: session, left: RECOVERY_GRACE_MS / 1000 });
    // The manager consumes a stalled grant at most once per reboot. It
    // wakes the scan synchronously before opening a fresh GATT session.
    void retryStalled
      .get(link)?.()
      .catch(() => {
        /* The deadline still applies. */
      });
  });
}

async function tune(session: Session, id: number, goal: Home) {
  const self = session.self;
  const before = current(self, id);
  if (before && unverified.has(before.link)) throw Error("Reconnect required");
  if (!before || !ready(before.device)) throw Error("LoRa / CH0");
  const restored = useScan.getState().phase === "restore";
  if (!restored && !scanOptions(before.device).includes(goal.modemPreset))
    throw Error("Unsupported preset");
  if (before.lora.region !== goal.region) {
    // Only the EU sibling switch recorded in this node's backup may cross regions.
    const { original } = readBackup(before.lora, self);
    if (!original.snapshot || presetRegion(original.region, goal.modemPreset) !== goal.region)
      throw Error("LoRa / region");
  }
  const value = settings(before.lora, goal);
  if (matches(before.lora, goal) && (!restored || equals(schema, before.lora, value))) {
    return;
  }
  unverified.add(before.link);

  const config = create(Protobuf.Config.ConfigSchema, { payloadVariant: { case: "lora", value } });
  const handler = handlers.get(before.link);
  const reopen = liveSerial(before.device, before.link);
  const direct = !!handler || !!reopen;
  if (!direct) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        before.link.setConfig(config),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("Config timeout")), 20000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (current(self, id)?.link !== before.link) throw Error("Radio disconnected");
  }
  markExpectedDeviceReconnect(id, 0, DISCOVERY_RECONNECT_MS);
  let deadline = Date.now() + DISCOVERY_RECONNECT_MS;
  const record =
    handler && trace(session, restored ? "restore" : "tune", Preset[goal.modemPreset] ?? "");
  const cleanup = handler && record ? handler(deadline, true, record) : undefined;
  // A commit forces a reboot even when the firmware can retune LoRa live.
  // If USB misses the reply, reopen once for a fresh handshake, without
  // sending the write again. A real disconnect retires the old callback.
  const watchdog = reopen ? setTimeout(reopen, 12000) : undefined;
  let failure: unknown;
  let live: LoRa | undefined;
  if (direct) {
    record?.("lora-write");
    const payload = toBinary(
      Protobuf.Admin.AdminMessageSchema,
      create(Protobuf.Admin.AdminMessageSchema, {
        payloadVariant: { case: "setConfig", value: config },
      }),
    );
    void before.link
      .sendPacket(payload, Protobuf.Portnums.PortNum.ADMIN_APP, "self", undefined, false, false)
      .then(() => confirmLocalLoRa(self, id, before.link, true))
      .then((reply) => {
        live = reply;
      })
      .catch(() => {
        /* A reboot can interrupt either write or read. Require a fresh handshake below. */
      });
  } else {
    void before.link.commitEditSettings().catch((e) => {
      if (!isExpectedRebootDisconnectError(e)) failure = e;
    });
  }

  publish({ waiting: { self, id, record }, left: DISCOVERY_RECONNECT_MS / 1000 });
  try {
    while (true) {
      await sleep(500);
      if (failure) throw failure;
      const after = current(self, id);
      if (live && after?.link === before.link && equals(schema, live, after.lora)) {
        unverified.delete(before.link);
        clearExpectedDeviceReconnect(id);
        if (!ready(after.device) || (!restored && !matches(live, goal)))
          throw Error("LoRa readback");
        record?.("live-verified");
        return;
      }
      if (after && after.link !== before.link && ready(after.device)) {
        if (!restored && !matches(after.lora, goal)) throw Error("LoRa readback");
        return;
      }
      if (record?.requiresChoice || Date.now() >= deadline)
        deadline = await pauseForBluetooth(session, id, before.link, record);
      publish({ left: Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) });
    }
  } finally {
    clearTimeout(watchdog);
    cleanup?.();
    publish({ outOfRange: false, waiting: undefined, left: 0 });
  }
}

export function usesCustomPrimary(d: Device) {
  const ch = d.channels.get(0)?.settings;
  return !ch || ch.name !== "" || ch.psk.length !== 1 || ch.psk[0] !== 1 || !!ch.$unknown?.length;
}

// Replace this run on every checkpoint so a refresh keeps completed presets.
function saveSession(session: Session) {
  try {
    const key = historyKey(session.self);
    const previous: Session[] = JSON.parse(localStorage.getItem(key) ?? "[]");
    localStorage.setItem(
      key,
      JSON.stringify([session, ...previous.filter((s) => s.start !== session.start)].slice(0, 10)),
    );
    return true;
  } catch {
    return false;
  }
}

function protect(e: BeforeUnloadEvent) {
  e.preventDefault();
  e.returnValue = true;
}

// The new document must ask for a fresh click. Store only a pointer to a
// verified local checkpoint, never a permission to change radio settings.
const reloadKey = "darkmesh.discovery.reconnect";
export function savedDiscoveryReconnect() {
  try {
    const { id, self, start } = JSON.parse(sessionStorage.getItem(reloadKey) ?? "null");
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(self) || !Number.isSafeInteger(start))
      return;
    const saved: Backup = JSON.parse(localStorage.getItem(key(self)) ?? "null");
    if ((saved.plan?.start ?? saved.sessionStart) !== start) return;
    return { id: Number(id), self: Number(self) };
  } catch {
    return;
  }
}

export function reloadDiscovery(navigate = () => window.location.replace("/connections")) {
  const { waiting, paused, pausedSession: session } = useScan.getState();
  if (!paused || !session || !waiting?.record || waiting.self !== session.self) return false;
  try {
    const { id, self } = waiting;
    const saved: Backup = JSON.parse(localStorage.getItem(key(self)) ?? "null");
    const start = saved.plan?.start ?? saved.sessionStart;
    const manual = !!session.restore && !session.results.length;
    if (!Number.isSafeInteger(start) || (!manual && start !== session.start)) return false;
    if (saved.plan && (saved.plan.self !== self || saved.plan.next !== session.results.length))
      return false;
    waiting.record("page-reload");
    if (!manual && !saveSession({ ...session, stopped: true })) return false;
    sessionStorage.setItem(reloadKey, JSON.stringify({ id, self, start }));
    if (savedDiscoveryReconnect()?.id !== id) return false;
    window.removeEventListener("beforeunload", protect);
    navigate();
    return true;
  } catch {
    window.addEventListener("beforeunload", protect);
    return false;
  }
}

type Plan = { self: number; start: number; targets: number[]; seconds: number; next: number };
type Backup = Home & { plan?: Plan; sessionStart?: number; temporaryPreset?: number };

function temporaryProfile(home: Home, modemPreset: number): Home {
  return {
    ...home,
    region: presetRegion(home.region, modemPreset),
    modemPreset,
    channelNum: 0,
    txEnabled: false,
  };
}

// Recovery can finish after the scan has already been exported or after a
// reload. Patch only the exact saved session. Older backups have no such ID.
function updateRecovery(
  self: number,
  start: number | undefined,
  result: Session["restore"],
  traces?: BleTrace[],
) {
  if (start === undefined || !result) return;
  try {
    const key = historyKey(self);
    const history: Session[] = JSON.parse(localStorage.getItem(key) ?? "[]");
    const entry = history.find((s) => s.self === self && s.start === start);
    if (!entry || (entry.restore && entry.restore.expectedTx !== result.expectedTx)) return;
    entry.restore = { ...result, retried: result.retried || !!entry.restore?.retried };
    if (result.verified && entry.listeningComplete) entry.stopped = false;
    if (traces?.length) entry.bluetooth = [...(entry.bluetooth ?? []), ...traces].slice(-32);
    localStorage.setItem(key, JSON.stringify(history));
    publish({ latest: entry });
  } catch {
    // Unavailable history must not cause another radio write.
  }
}

function readBackup(lora: LoRa, self: number) {
  const saved: Backup = JSON.parse(localStorage.getItem(key(self)) ?? "null");
  const next = saved?.plan?.next;
  const planned = next == null ? undefined : saved.plan?.targets?.[next];
  if (
    !saved ||
    !Number.isInteger(saved.modemPreset) ||
    !Preset[saved.modemPreset] ||
    typeof saved.txEnabled !== "boolean" ||
    !Number.isInteger(saved.channelNum) ||
    saved.channelNum < 0 ||
    saved.channelNum > 255 ||
    (saved.region !== lora.region &&
      (!saved.snapshot ||
        (saved.temporaryPreset !== lora.modemPreset && planned !== lora.modemPreset) ||
        !matches(lora, temporaryProfile(saved, lora.modemPreset))))
  )
    throw Error("Backup");
  const { modemPreset, channelNum, region, txEnabled, snapshot } = saved;
  if (snapshot !== undefined) {
    if (
      !Array.isArray(snapshot) ||
      !snapshot.length ||
      snapshot.length > 8192 ||
      !snapshot.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    )
      throw Error("Backup");
    const config = fromBinary(schema, Uint8Array.from(snapshot));
    if (!matches(config, saved)) throw Error("Backup");
  }
  return {
    original: { modemPreset, channelNum, region, txEnabled, snapshot },
    plan: saved.plan,
    sessionStart: saved.plan?.start ?? saved.sessionStart,
  };
}

// Confirm a BLE restore with an independent, local-only LoRa request. A cached
// config, another node's reply or an ACK alone cannot verify the transmitter.
const checkedLinks = new WeakSet<Link>();
async function confirmLocalLoRa(self: number, id: number, link: Link, liveWrite = false) {
  if (!liveWrite) checkedLinks.add(link);
  await sleep(1500);
  if (current(self, id)?.link !== link || snapshots.get(link)?.self !== self)
    throw Error("Radio disconnected");
  const payload = toBinary(
    Protobuf.Admin.AdminMessageSchema,
    create(Protobuf.Admin.AdminMessageSchema, {
      payloadVariant: {
        case: "getConfigRequest",
        value: Protobuf.Admin.AdminMessage_ConfigType.LORA_CONFIG,
      },
    }),
  );
  const port = Protobuf.Portnums.PortNum.ADMIN_APP;
  const replies = new Map<number, LoRa>();
  const off = link.events.onMeshPacket.subscribe((packet) => {
    const data = packet.payloadVariant;
    if (
      packet.from !== self ||
      packet.to !== self ||
      data.case !== "decoded" ||
      data.value.portnum !== port
    )
      return;
    try {
      const response = fromBinary(
        Protobuf.Admin.AdminMessageSchema,
        data.value.payload,
      ).payloadVariant;
      if (response.case === "getConfigResponse" && response.value.payloadVariant.case === "lora")
        replies.set(data.value.requestId, response.value.payloadVariant.value);
    } catch {
      /* Wait for the requested LoRa response. */
    }
  });
  try {
    let requestId: number | undefined;
    let failed = false;
    void link.sendPacket(payload, port, "self", undefined, false, true).then(
      (id) => {
        requestId = id;
      },
      () => {
        failed = true;
      },
    );
    const until = Date.now() + 8000;
    while (!failed && Date.now() < until) {
      await sleep(100);
      const radio = current(self, id);
      if (radio?.link !== link || (!liveWrite && !ready(radio.device)))
        throw Error("Radio disconnected");
      const reply = requestId === undefined ? undefined : replies.get(requestId);
      if (reply && equals(schema, reply, radio.lora)) return reply;
    }
    throw Error("LoRa verification timeout");
  } finally {
    off();
  }
}

async function restoreHome(session: Session, id: number, home: Home, retry = false) {
  session.restore = { expectedTx: home.txEnabled, verified: false, retried: retry };
  for (let attempt = 0; attempt < 2; attempt++) {
    await tune(session, id, home);
    const radio = current(session.self, id);
    if (!radio || !ready(radio.device)) throw Error("Radio disconnected");
    session.restore.observedTx = undefined;
    const observed =
      handlers.has(radio.link) || liveSerial(radio.device, radio.link)
        ? await confirmLocalLoRa(session.self, id, radio.link)
        : radio.lora;
    const value = settings(radio.lora, home);
    session.restore.observedTx = observed.txEnabled;
    if (matches(observed, home) && equals(schema, observed, value)) {
      session.restore.verified = true;
      return;
    }
    // Only the original TX ON bit may be missing, and only on this radio.
    if (
      !home.snapshot ||
      !home.txEnabled ||
      observed.txEnabled ||
      !equals(schema, observed, { ...value, txEnabled: false }) ||
      !equals(schema, value, settings(observed, readBackup(observed, session.self).original))
    )
      throw Error("LoRa readback");
    if (attempt || retry) throw Error("LoRa readback: TX OFF");
    session.restore.retried = true;
    publish({ retryTx: true });
  }
}

// A single repair may continue a timed-out final BLE restore in this tab.
// A reload, a different connection or a later session cannot authorize TX.
let lateTx: { self: number; id: number; start: number; home: Home; until: number } | undefined;

export async function verifyLateRestore(device: Device) {
  const self = device.myNodeNum,
    lora = device.config.lora,
    id = device.connectionId;
  if (
    !self ||
    !lora ||
    id == null ||
    !pending(self) ||
    !ready(device) ||
    useScan.getState().phase !== "idle"
  )
    return;
  try {
    const { original, plan, sessionStart } = readBackup(lora, self);
    if (plan || !original.snapshot) return;
    const link = device.connection;
    if (!link || checkedLinks.has(link) || current(self, id)?.link !== link) return;
    const expected = settings(lora, original);
    const txMissing =
      original.txEnabled &&
      !lora.txEnabled &&
      equals(schema, lora, { ...expected, txEnabled: false });
    if (!txMissing && !equals(schema, lora, expected)) return;
    const backup = localStorage.getItem(key(self));
    const ble = handlers.has(link);
    if (txMissing && !ble) return;
    const observed = ble ? await confirmLocalLoRa(self, id, link) : lora;
    if (
      !equals(schema, lora, observed) ||
      useScan.getState().phase !== "idle" ||
      backup !== localStorage.getItem(key(self)) ||
      current(self, id)?.link !== link
    )
      return;
    updateRecovery(self, sessionStart, {
      expectedTx: original.txEnabled,
      observedTx: observed.txEnabled,
      verified: !txMissing,
      retried: false,
      recovery: "late",
    });
    if (txMissing) {
      const permit = lateTx;
      if (
        permit &&
        permit.self === self &&
        permit.id === id &&
        permit.start === sessionStart &&
        Date.now() < permit.until &&
        equals(schema, expected, settings(lora, permit.home))
      ) {
        await runScan(device, [], 0, { recover: true }, permit);
      }
      return;
    }
    lateTx = undefined;
    localStorage.removeItem(key(self));
    publish({ restored: { self, ...original, manual: false }, error: "" });
  } catch {
    // Invalid or unavailable backups still require explicit intervention.
  }
}

export function expectedTx(device: Device) {
  if (!device.myNodeNum || !device.config.lora) return;
  try {
    return readBackup(device.config.lora, device.myNodeNum).original.txEnabled;
  } catch {
    return;
  }
}

export const minSeconds = 10;
export const maxSeconds = 3600;
export function validSeconds(seconds: number) {
  return Number.isInteger(seconds) && seconds >= minSeconds && seconds <= maxSeconds;
}

function validPlan(d: Device, targets: number[], seconds: number) {
  const options = scanOptions(d);
  return (
    validSeconds(seconds) &&
    Array.isArray(targets) &&
    targets.length <= options.length &&
    new Set(targets).size === targets.length &&
    targets.every((t) => options.includes(t))
  );
}

// Accept only an interrupted temporary profile on the same node. A manual
// restore, an unrelated LoRa edit or a legacy backup never authorizes a scan.
export function resumable(d: Device) {
  const self = d.myNodeNum,
    lora = d.config.lora;
  if (!self || !lora || !ready(d) || lora.txEnabled || lora.channelNum !== 0) return;
  try {
    const { plan, original } = readBackup(lora, self);
    if (
      !plan ||
      plan.self !== self ||
      !validPlan(d, plan.targets, plan.seconds) ||
      !Number.isSafeInteger(plan.start) ||
      !Number.isInteger(plan.next) ||
      plan.next < 0 ||
      plan.next >= plan.targets.length ||
      (lora.modemPreset !== plan.targets[plan.next] &&
        lora.modemPreset !== plan.targets[plan.next - 1])
    )
      return;
    const history: Session[] = JSON.parse(localStorage.getItem(historyKey(self)) ?? "[]");
    const previous = history.find((s) => s.self === self && s.start === plan.start);
    const results = previous?.results.slice(0, plan.next) ?? [];
    if (
      results.length !== plan.next ||
      results.some(
        (r, i) =>
          r.label !== Preset[plan.targets[i]!] ||
          !Number.isFinite(r.seconds) ||
          r.seconds < plan.seconds,
      )
    )
      return;
    return { plan, original, results, bluetooth: previous?.bluetooth };
  } catch {
    return;
  }
}

type ScanOptions = { recover?: boolean; allowCustomPrimary?: boolean; resume?: Plan };

export function scan(d: Device, targets: number[], seconds: number, options: ScanOptions = {}) {
  return runScan(d, targets, seconds, options);
}

async function runScan(
  d: Device,
  targets: number[],
  seconds: number,
  { recover, allowCustomPrimary, resume }: ScanOptions,
  repair?: NonNullable<typeof lateTx>,
) {
  if (useScan.getState().phase !== "idle" || !d.myNodeNum || d.connectionId == null) return;
  const self = d.myNodeNum,
    id = d.connectionId;
  if (repair && repair !== lateTx) return;
  lateTx = undefined;
  let recoveryStart: number | undefined;
  const session: Session = { self, start: Date.now(), results: [], stopped: false };
  let home: Home | undefined;
  let temporaryPreset: number | undefined;
  let error = "";
  stop = false;
  publish({
    phase: "tune",
    label: "",
    error: "",
    live: undefined,
    step: undefined,
    restored: undefined,
    stopping: false,
    retryTx: !!repair,
    outOfRange: false,
  });
  window.addEventListener("beforeunload", protect);
  try {
    const start = current(self, id);
    if (!start) throw Error("Radio offline");
    if (recover) {
      if (start.link !== d.connection || !ready(start.device)) throw Error("CH0 / LoRa");
      const saved = readBackup(start.lora, self);
      home = saved.original;
      temporaryPreset = start.lora.modemPreset;
      recoveryStart = saved.sessionStart;
      return;
    }
    if (resume) {
      const saved = resumable(start.device);
      if (
        !saved ||
        start.link !== d.connection ||
        saved.plan.start !== resume.start ||
        saved.plan.next !== resume.next ||
        saved.plan.seconds !== resume.seconds ||
        saved.plan.targets.join() !== resume.targets.join()
      )
        throw Error("Scan changed");
      if (usesCustomPrimary(start.device) && !allowCustomPrimary) throw Error("Confirm CH0");
      session.start = saved.plan.start;
      session.results = saved.results;
      if (Array.isArray(saved.bluetooth)) session.bluetooth = saved.bluetooth.slice(-32);
      targets = saved.plan.targets;
      seconds = saved.plan.seconds;
      home = saved.original;
    } else {
      if (!validPlan(start.device, targets, seconds) || pending(self)) throw Error("Scan settings");
      if (targets.length) {
        if (start.link !== d.connection || !ready(start.device)) throw Error("CH0 / LoRa");
        if (usesCustomPrimary(start.device) && !allowCustomPrimary) throw Error("Confirm CH0");
        const original = profile(start.lora);
        localStorage.setItem(
          key(self),
          JSON.stringify({
            ...original,
            plan: { self, start: session.start, targets, seconds, next: 0 },
          }),
        );
        home = original;
      }
    }
    const plan = targets.length ? targets : [start.lora.modemPreset];
    for (let index = session.results.length; index < plan.length; index++) {
      const preset = plan[index]!;
      if (stop) break;
      const label = !home && !start.lora.usePreset ? "Custom" : (Preset[preset] ?? String(preset));
      publish({
        phase: "tune",
        label,
        live: undefined,
        step: targets.length ? `${index + 1}/${plan.length}` : undefined,
      });
      const temporary = home && temporaryProfile(home, preset);
      if (temporary) {
        temporaryPreset = preset;
        await tune(session, id, temporary);
      }
      if (stop) break;
      let radio = current(self, id);
      if (!radio) throw Error("Radio offline");
      const data = collector(self, !!home);
      let elapsedMs = 0;
      let since = Date.now();
      let complete = false;
      let unsubscribe = radio.link.events.onMeshPacket.subscribe(data.receive);
      try {
        while (!stop) {
          const active = current(self, id);
          if (active?.link !== radio.link) {
            unsubscribe();
            unsubscribe = () => {};
            if (!temporary) throw Error("Radio / preset");
            // Keep the collector, but do not count offline seconds or subscribe
            // to a new transport until the node and RX-only profile are verified.
            let deadline = Date.now() + DISCOVERY_RECONNECT_MS;
            const handler = !active ? handlers.get(radio.link) : undefined;
            const record = handler && trace(session, "listen", label);
            const cleanup = handler && record ? handler(deadline, false, record) : undefined;
            if (!active) markExpectedDeviceReconnect(id, 0, DISCOVERY_RECONNECT_MS);
            try {
              while (true) {
                const next = current(self, id);
                if (next && ready(next.device)) {
                  if (!matches(next.lora, temporary)) throw Error("LoRa readback");
                  radio = next;
                  unsubscribe = radio.link.events.onMeshPacket.subscribe(data.receive);
                  since = Date.now();
                  break;
                }
                if (record?.requiresChoice || Date.now() >= deadline)
                  deadline = await pauseForBluetooth(session, id, radio.link, record);
                publish({
                  phase: "tune",
                  waiting: { id, self, record },
                  left: Math.ceil((deadline - Date.now()) / 1000),
                  live: undefined,
                });
                await sleep(500);
              }
            } finally {
              cleanup?.();
              publish({ outOfRange: false, waiting: undefined });
            }
            continue;
          }
          if (
            active.lora.modemPreset !== preset ||
            active.lora.channelNum !== radio.lora.channelNum ||
            (temporary && !matches(active.lora, temporary))
          )
            throw Error("Radio / preset");
          elapsedMs += Math.max(0, Date.now() - since);
          since = Date.now();
          const elapsed = Math.floor(elapsedMs / 1000);
          if (elapsed >= seconds) {
            complete = true;
            break;
          }
          publish({ phase: "listen", left: seconds - elapsed, live: data.result(label, elapsed) });
          await sleep(500);
        }
      } finally {
        unsubscribe();
        session.results.push(data.result(label, Math.min(seconds, Math.floor(elapsedMs / 1000))));
        session.listeningComplete = complete && index + 1 === plan.length;
        if (
          home &&
          complete &&
          !session.listeningComplete &&
          saveSession({ ...session, stopped: true })
        ) {
          const next = index + 1;
          localStorage.setItem(
            key(self),
            JSON.stringify({
              ...home,
              temporaryPreset: preset,
              plan: { self, start: session.start, targets, seconds, next },
            }),
          );
        }
      }
    }
  } catch (e) {
    error = String(e);
  } finally {
    if (home) {
      publish({
        phase: "restore",
        step: undefined,
        label: Preset[home.modemPreset] ?? "",
        live: undefined,
      });
      if (session.listeningComplete)
        saveSession({
          ...session,
          stopped: true,
          restore: { expectedTx: home.txEnabled, verified: false, retried: false },
        });
      if (recover || stop || session.listeningComplete) {
        // An explicit stop or restore retires the plan even if the reboot fails.
        try {
          localStorage.setItem(
            key(self),
            JSON.stringify({
              ...home,
              temporaryPreset,
              sessionStart: recover ? recoveryStart : session.start,
            }),
          );
        } catch {
          // Keep the existing backup and still attempt to restore the radio.
        }
      }
      try {
        await restoreHome(session, id, home, !!repair);
        localStorage.removeItem(key(self));
        publish({ restored: { self, ...home, manual: !!recover && !repair } });
      } catch (e) {
        error = [error, "Restore · " + String(e)].filter(Boolean).join(" · ");
        const last = session.bluetooth?.at(-1);
        if (
          !recover &&
          session.listeningComplete &&
          home.txEnabled &&
          home.snapshot &&
          !session.restore?.retried &&
          last?.phase === "restore" &&
          (last.events.at(-1)?.event === "timeout" || last.events.at(-1)?.event === "paused")
        ) {
          const timedOutAt = e instanceof ClosedPause ? e.timedOutAt : Date.now();
          lateTx = { self, id, start: session.start, home, until: timedOutAt + 300000 };
        }
      }
      if (recover && session.restore) {
        session.restore.recovery = repair ? "late" : "manual";
        updateRecovery(self, recoveryStart, session.restore, session.bluetooth);
      }
    }
    window.removeEventListener("beforeunload", protect);
    session.stopped = stop || !!error;
    if (session.results.length || (session.bluetooth?.length && !recover)) {
      if (!saveSession(session)) error += " · History unavailable";
      publish({ latest: session });
    }
    publish({ phase: "idle", error, live: undefined, retryTx: false });
  }
}
