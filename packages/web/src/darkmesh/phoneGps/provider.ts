import { create, toBinary } from "@bufbuild/protobuf";
import { type Device, useNodeDBStore } from "@core/stores";
import { Protobuf, Types } from "@meshtastic/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create as store } from "zustand";
import { hasPositionSnapshot, pending, useScan } from "../discovery/scan";

export type Options = { interval: number; accuracy: number; highAccuracy: boolean; awake: boolean };
type Session = Options & { node: number };
type Status = "off" | "waiting" | "paused" | "live" | "inaccurate" | "failed" | "denied";
type State = {
  session?: Session;
  status: Status;
  sentAt?: number;
  last?: { time: number; accuracy: number };
  clearing?: number;
  error?: number;
  wakeFailed?: boolean;
};
export const usePhoneGps = store<State>(() => ({ status: "off" }));
const update = usePhoneGps.setState;
const current = usePhoneGps.getState;
const external = Protobuf.Mesh.Position_LocSource.LOC_EXTERNAL;
const gps = Protobuf.Config.Config_PositionConfig_GpsMode;
const dirty = new Set<number>();
const cleared = new WeakSet<NonNullable<Device["connection"]>>();

// The tab remembers cleanup obligations across reloads, never coordinates or permission to resume.
const key = (node: number) => "darkmesh.phoneGps.clear." + node;
export function needsClear(node: number) {
  try {
    return dirty.has(node) || sessionStorage.getItem(key(node)) === "1";
  } catch {
    return dirty.has(node);
  }
}
function mark(node: number, value: boolean) {
  if (value) dirty.add(node);
  else dirty.delete(node);
  try {
    if (value) sessionStorage.setItem(key(node), "1");
    else sessionStorage.removeItem(key(node));
  } catch {
    // Private browsing may allow in-memory cleanup only.
  }
}

export function ignorePhoneEcho(
  link: NonNullable<Device["connection"]>,
  node: number,
  position?: Protobuf.Mesh.Position,
) {
  return (
    position?.locationSource === external &&
    current().session?.node !== node &&
    (cleared.has(link) || needsClear(node))
  );
}

export function gpsBlocker(device?: Device) {
  const node = device?.myNodeNum;
  if (
    !node ||
    !device?.connection ||
    device.connectionPhase !== "configured" ||
    !hasPositionSnapshot(device.connection, node) ||
    !device.config.position
  )
    return "offline";
  const config = device.config.position;
  if (config.fixedPosition) return "fixed";
  if (config.gpsMode !== gps.DISABLED && config.gpsMode !== gps.NOT_PRESENT) return "internal";
  if (
    pending(node) ||
    useScan.getState().phase !== "idle" ||
    device.pendingSettingsChanges ||
    device.changeRegistry.changes.size
  )
    return "busy";
  return undefined;
}

export function startPhoneGps(device: Device, options: Options) {
  const node = device.myNodeNum;
  if (
    !node ||
    !device.connection ||
    gpsBlocker(device) ||
    needsClear(node) ||
    current().session ||
    !Number.isInteger(options.interval) ||
    options.interval < 10 ||
    options.interval > 3600 ||
    !Number.isInteger(options.accuracy) ||
    options.accuracy < 1 ||
    options.accuracy > 1000
  )
    return;
  cleared.delete(device.connection);
  update({
    session: { ...options, node },
    status: "waiting",
    last: undefined,
    sentAt: undefined,
    wakeFailed: false,
  });
}

function forget(node: number) {
  for (const db of useNodeDBStore.getState().getNodeDBs()) {
    if (db.myNodeNum === node) db.clearPhonePosition();
  }
}
export function stopPhoneGps(status: "off" | "denied" = "off") {
  const session = current().session;
  if (!session) return;
  update({ session: undefined, status, last: undefined, sentAt: undefined, wakeFailed: false });
  if (needsClear(session.node)) forget(session.node);
}

export async function clearRadio(device: Device) {
  const node = device.myNodeNum;
  const link = device.connection;
  if (
    !node ||
    !link ||
    !needsClear(node) ||
    current().clearing ||
    current().session?.node === node ||
    gpsBlocker(device)
  )
    return;
  cleared.add(link);
  update({ clearing: node, error: undefined });
  forget(node);
  try {
    // The local ADMIN_APP command also disables fixed mode. Never send it to a fixed node.
    await link.removeFixedPosition();
    mark(node, false);
  } catch {
    update({ error: node });
  } finally {
    update({ clearing: undefined });
  }
}

export function validFix(fix: GeolocationPosition, accuracy: number) {
  const { latitude, longitude, accuracy: radius } = fix.coords;
  const age = Date.now() - fix.timestamp;
  return (
    age >= -1000 &&
    age <= 30000 &&
    radius > 0 &&
    radius <= accuracy &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !!(latitude || longitude)
  );
}

function watch(device: Device, session: Session, latest: { current: Device | undefined }) {
  const link = device.connection!;
  const node = session.node;
  let alive = true;
  let busy = false;
  let lock: WakeLockSentinel | undefined;
  const active = () =>
    alive &&
    current().session === session &&
    !document.hidden &&
    latest.current?.connection === link &&
    latest.current?.myNodeNum === node &&
    !gpsBlocker(latest.current);
  update({ status: "waiting", wakeFailed: false });
  if (session.awake) {
    void (async () => {
      try {
        lock = await navigator.wakeLock.request("screen");
        if (!alive) await lock.release();
      } catch {
        if (active()) update({ wakeFailed: true });
      }
    })();
  }
  async function send(fix: GeolocationPosition) {
    if (!active() || busy) return;
    if (!validFix(fix, session.accuracy)) {
      update({ status: "inaccurate" });
      return;
    }
    // Visibility changes, Discovery and BLE reconnects replace the watcher, not the session.
    const now = performance.now();
    const previous = current().sentAt;
    if (previous !== undefined && now - previous < session.interval * 1000) return;
    busy = true;
    update({ sentAt: now });
    const data = create(Protobuf.Mesh.PositionSchema, {
      latitudeI: Math.round(fix.coords.latitude * 1e7),
      longitudeI: Math.round(fix.coords.longitude * 1e7),
      time: Math.floor(fix.timestamp / 1000),
      locationSource: external,
    });
    // Queue before cleanup, even if the transport drops before acknowledging the write.
    mark(node, true);
    try {
      await link.sendPacket(
        toBinary(Protobuf.Mesh.PositionSchema, data),
        Protobuf.Portnums.PortNum.POSITION_APP,
        "self",
        Types.ChannelNumber.Primary,
        false,
        false,
      );
      if (!active()) return;
      const db = useNodeDBStore.getState().getNodeDB(device.id);
      if (db?.myNodeNum === node) {
        db.addPosition({
          id: 0,
          rxTime: new Date(),
          type: "direct",
          from: node,
          to: node,
          channel: Types.ChannelNumber.Primary,
          data,
        });
      }
      update({ status: "live", last: { time: fix.timestamp, accuracy: fix.coords.accuracy } });
    } catch {
      if (active()) update({ status: "failed" });
    } finally {
      busy = false;
    }
  }
  let id: number | undefined;
  try {
    id = navigator.geolocation.watchPosition(
      send,
      (event) => {
        if (!active()) return;
        if (event.code === 1) stopPhoneGps("denied");
        else update({ status: "failed" });
      },
      { enableHighAccuracy: session.highAccuracy, maximumAge: 0, timeout: 20000 },
    );
  } catch {
    stopPhoneGps("denied");
  }
  return () => {
    alive = false;
    if (id !== undefined) navigator.geolocation.clearWatch(id);
    void lock?.release().catch(() => {});
  };
}

// Mounted above the router so navigating away from Settings doesn't stop tracking.
export function usePhoneGpsRuntime(device: Device | undefined, scanning: boolean) {
  const latest = useRef(device);
  useLayoutEffect(() => {
    latest.current = device;
  }, [device]);
  const [visible, setVisible] = useState(!document.hidden);
  const session = usePhoneGps((s) => s.session);
  const node = device?.myNodeNum;
  const link = device?.connection;
  const block = scanning ? "busy" : gpsBlocker(device);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    const device = latest.current;
    if (session && ((node && node !== session.node) || block === "fixed" || block === "internal")) {
      stopPhoneGps();
      return;
    }
    if (!session) {
      if (device && node && !block && needsClear(node)) void clearRadio(device);
      return;
    }
    if (!device || !visible || block || node !== session.node) {
      update({ status: "paused" });
      return;
    }
    return watch(device, session, latest);
    // DeviceStore replaces the device on every packet. Only restart for a new transport or gate.
  }, [node, link, block, session, visible]);
}
