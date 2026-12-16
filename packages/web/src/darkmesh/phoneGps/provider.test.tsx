import { act, renderHook } from "@testing-library/react";
import { create, fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { type Device, useNodeDBStore } from "@core/stores";
import { observeRadio, useScan } from "../discovery/scan";
import {
  clearRadio,
  gpsBlocker,
  ignorePhoneEcho,
  needsClear,
  startPhoneGps,
  stopPhoneGps,
  usePhoneGps,
  usePhoneGpsRuntime,
  validFix,
} from "./provider";

let device: Device;
const options = { interval: 30, accuracy: 50, highAccuracy: true, awake: false };
const watchPosition = vi.fn();
const clearWatch = vi.fn();
const getCurrentPosition = vi.fn();
function radio(node = 42) {
  const link = {
    events: {
      onMyNodeInfo: { subscribe: (fn: Function) => fn({ myNodeNum: node }) },
      onConfigPacket: { subscribe: (fn: Function) => fn({ payloadVariant: { case: "position" } }) },
      onChannelPacket: { subscribe: vi.fn() },
    },
    sendPacket: vi.fn().mockResolvedValue(1),
    removeFixedPosition: vi.fn().mockResolvedValue(2),
  };
  observeRadio(link as unknown as NonNullable<Device["connection"]>);
  return {
    id: 5,
    connection: link,
    myNodeNum: node,
    connectionPhase: "configured",
    channels: new Map(),
    changeRegistry: { changes: new Map() },
    config: { position: create(Protobuf.Config.Config_PositionConfigSchema) },
  } as unknown as Device;
}
function fix(age = 0, accuracy = 12) {
  return {
    timestamp: Date.now() - age,
    coords: { latitude: 41.1234567, longitude: -12.25, accuracy },
  } as GeolocationPosition;
}
function mount() {
  const result = renderHook(() =>
    usePhoneGpsRuntime(
      device,
      useScan((s) => s.phase !== "idle"),
    ),
  );
  act(() => startPhoneGps(device, options));
  return result;
}

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { watchPosition, clearWatch, getCurrentPosition },
  });
  watchPosition.mockReturnValue(0);
  device = radio();
  const db = useNodeDBStore.getState().addNodeDB(5);
  db.setNodeNum(42);
  db.addNode(create(Protobuf.Mesh.NodeInfoSchema, { num: 42 }));
});
afterEach(async () => {
  useScan.setState({ phase: "idle" });
  act(() => stopPhoneGps());
  await clearRadio(radio());
  act(() => {
    usePhoneGps.setState({ status: "off" }, true);
  });
  useNodeDBStore.getState().removeNodeDB(5);
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "geolocation");
});

it("sends a fresh, signed external fix to self without RF broadcast, ack or reply, then clears both caches", async () => {
  mount();
  const link = device.connection!;
  const send = watchPosition.mock.calls[0][0];
  const sample = fix();
  await act(async () => {
    await send(sample);
    await send(fix());
  });
  expect(link.sendPacket).toHaveBeenCalledTimes(1);
  expect(link.sendPacket).toHaveBeenCalledWith(
    expect.any(Uint8Array),
    Protobuf.Portnums.PortNum.POSITION_APP,
    "self",
    0,
    false,
    false,
  );
  const position = fromBinary(
    Protobuf.Mesh.PositionSchema,
    vi.mocked(link.sendPacket).mock.calls[0][0],
  );
  expect(position).toMatchObject({
    latitudeI: 411234567,
    longitudeI: -122500000,
    locationSource: 3,
    time: Math.floor(sample.timestamp / 1000),
  });
  const db = useNodeDBStore.getState().getNodeDB(5)!;
  expect(db.getNode(42)?.position?.latitudeI).toBe(411234567);
  await act(async () => stopPhoneGps());
  expect(clearWatch).toHaveBeenCalledWith(0);
  expect(link.removeFixedPosition).toHaveBeenCalledTimes(1);
  expect(db.getNode(42)?.position).toBeUndefined();
  expect(ignorePhoneEcho(link, 42, position)).toBe(true);
  await send(fix());
  expect(link.sendPacket).toHaveBeenCalledTimes(1);
  expect(needsClear(42)).toBe(false);
});
it("never authorizes a stale identity, fixed position, internal GPS or invalid interval", () => {
  expect(gpsBlocker({ ...device, myNodeNum: 76 })).toBe("offline");
  device.config.position!.fixedPosition = true;
  expect(gpsBlocker(device)).toBe("fixed");
  device.config.position!.fixedPosition = false;
  device.config.position!.gpsMode = 1;
  expect(gpsBlocker(device)).toBe("internal");
  device.config.position!.gpsMode = 2;
  for (const interval of [0, 9, 10.2, 3601]) startPhoneGps(device, { ...options, interval });
  expect(usePhoneGps.getState().session).toBeUndefined();
});
it("rejects stale and inaccurate fixes and never clears unrelated data on initial permission refusal", async () => {
  mount();
  expect(validFix(fix(30001), 50)).toBe(false);
  await act(async () => {
    await watchPosition.mock.calls[0][0](fix(0, 51));
    watchPosition.mock.calls[0][1]({ code: 1 });
  });
  expect(usePhoneGps.getState().status).toBe("denied");
  expect(device.connection!.sendPacket).not.toHaveBeenCalled();
  expect(device.connection!.removeFixedPosition).not.toHaveBeenCalled();
});
it("pauses during discovery, resumes on the same radio and rejects late callbacks after switching", async () => {
  const { rerender } = mount();
  const old = watchPosition.mock.calls[0][0];
  act(() => {
    useScan.setState({ phase: "tune" });
  });
  await old(fix());
  expect(device.connection!.sendPacket).not.toHaveBeenCalled();
  device = radio();
  act(() => {
    useScan.setState({ phase: "idle" });
  });
  expect(watchPosition).toHaveBeenCalledTimes(2);
  const send = watchPosition.mock.calls[1][0];
  await act(async () => send(fix()));
  expect(device.connection!.sendPacket).toHaveBeenCalledTimes(1);
  device = radio(73);
  rerender();
  await send(fix());
  expect(usePhoneGps.getState().session).toBeUndefined();
  expect(device.connection!.sendPacket).not.toHaveBeenCalled();
  expect(device.connection!.removeFixedPosition).not.toHaveBeenCalled();
  device = radio();
  await act(async () => rerender());
  expect(device.connection!.removeFixedPosition).toHaveBeenCalledOnce();
});
it("clears immediately on offline stop, waits for reconnection and permits retry after a failed clear", async () => {
  const { rerender } = mount();
  await act(async () => watchPosition.mock.calls[0][0](fix()));
  device = { ...device, connectionPhase: "disconnected" };
  rerender();
  act(() => stopPhoneGps());
  expect(useNodeDBStore.getState().getNodeDB(5)?.getNode(42)?.position).toBeUndefined();
  expect(needsClear(42)).toBe(true);
  device = radio();
  vi.mocked(device.connection!.removeFixedPosition).mockRejectedValueOnce(new Error("lost"));
  await act(async () => rerender());
  expect(usePhoneGps.getState().error).toBe(42);
  expect(needsClear(42)).toBe(true);
  await act(async () => clearRadio(device));
  expect(needsClear(42)).toBe(false);
});
it("ignores an in-flight write that resolves after Stop", async () => {
  mount();
  let resolve!: (v: number) => void;
  vi.mocked(device.connection!.sendPacket).mockReturnValueOnce(
    new Promise<number>((done) => {
      resolve = done;
    }),
  );
  const writing = watchPosition.mock.calls[0][0](fix());
  await act(async () => stopPhoneGps());
  resolve(1);
  await writing;
  expect(useNodeDBStore.getState().getNodeDB(5)?.getNode(42)?.position).toBeUndefined();
  expect(usePhoneGps.getState().last).toBeUndefined();
});
it("pauses when hidden and releases the wake lock on stop", async () => {
  const release = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn().mockResolvedValue({ release });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  try {
    renderHook(() => usePhoneGpsRuntime(device, false));
    await act(async () => startPhoneGps(device, { ...options, awake: true }));
    expect(request).toHaveBeenCalledWith("screen");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(release).toHaveBeenCalledOnce();
    expect(clearWatch).toHaveBeenCalledOnce();
    await watchPosition.mock.calls[0][0](fix());
    expect(device.connection!.sendPacket).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(watchPosition).toHaveBeenCalledTimes(2);
    act(() => stopPhoneGps());
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    Reflect.deleteProperty(navigator, "wakeLock");
  }
});
it("recovers a cleanup marker on reload without resuming sharing or erasing a fixed point", async () => {
  sessionStorage.setItem("darkmesh.phoneGps.clear.42", "1");
  device.config.position!.fixedPosition = true;
  const { rerender } = renderHook(() => usePhoneGpsRuntime(device, false));
  expect(device.connection!.removeFixedPosition).not.toHaveBeenCalled();
  device = radio();
  await act(async () => rerender());
  expect(device.connection!.removeFixedPosition).toHaveBeenCalledOnce();
  expect(needsClear(42)).toBe(false);
  expect(watchPosition).not.toHaveBeenCalled();
});
it("preserves the send interval through Discovery and a new connection to the same node", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const { rerender } = mount();
  await act(async () => watchPosition.mock.calls[0][0](fix()));
  expect(device.connection!.sendPacket).toHaveBeenCalledOnce();
  act(() => {
    useScan.setState({ phase: "listen" });
  });
  clock.mockReturnValue(3000);
  act(() => {
    useScan.setState({ phase: "idle" });
  });
  await act(async () => watchPosition.mock.calls[1][0](fix()));
  expect(device.connection!.sendPacket).toHaveBeenCalledOnce();
  device = radio();
  rerender();
  const next = watchPosition.mock.calls[2][0];
  clock.mockReturnValue(30999);
  await act(async () => next(fix()));
  expect(device.connection!.sendPacket).not.toHaveBeenCalled();
  clock.mockReturnValue(31000);
  await act(async () => next(fix()));
  expect(device.connection!.sendPacket).toHaveBeenCalledOnce();
  clock.mockRestore();
});
