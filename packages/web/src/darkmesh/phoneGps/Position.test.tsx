import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { create } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import {
  CurrentDeviceContext,
  useDeviceStore,
  useNodeDBStore,
  useDevice,
  type Device,
} from "@core/stores";
import { Position } from "@components/PageComponents/Settings/Position";
import { afterEach, expect, it, vi } from "vitest";
import { usePhoneGpsRuntime } from "./provider";
import { observeRadio } from "../discovery/scan";

function Body() {
  usePhoneGpsRuntime(useDevice(), false);
  return <Position onFormInit={() => {}} />;
}
const sample = () => ({
  timestamp: Date.now(),
  coords: { latitude: 41.1234567, longitude: 12.1234567, accuracy: 7 },
});
function setup(fixedPosition = false) {
  vi.stubGlobal("isSecureContext", true);
  const watch = vi.fn((_send: PositionCallback) => 9);
  const clear = vi.fn();
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      watchPosition: watch,
      clearWatch: clear,
      getCurrentPosition: (f: Function) => f(sample()),
    },
  });
  const position = create(Protobuf.Config.Config_PositionConfigSchema, { fixedPosition });
  const device = useDeviceStore.getState().addDevice(17);
  const db = useNodeDBStore.getState().addNodeDB(17);
  const hardware = create(Protobuf.Mesh.MyNodeInfoSchema, { myNodeNum: 42 });
  const link = {
    events: {
      onMyNodeInfo: { subscribe: (f: Function) => f(hardware) },
      onConfigPacket: { subscribe: (f: Function) => f({ payloadVariant: { case: "position" } }) },
      onChannelPacket: { subscribe: vi.fn() },
    },
    sendPacket: vi.fn().mockResolvedValue(1),
    removeFixedPosition: vi.fn().mockResolvedValue(2),
  } as unknown as NonNullable<Device["connection"]>;
  observeRadio(link);
  device.addConnection(link);
  device.setHardware(hardware);
  db.setNodeNum(42);
  db.addNode(create(Protobuf.Mesh.NodeInfoSchema, { num: 42 }));
  device.setConnectionPhase("configured");
  device.setConfig(
    create(Protobuf.Config.ConfigSchema, { payloadVariant: { case: "position", value: position } }),
  );
  render(
    <CurrentDeviceContext.Provider value={{ deviceId: 17 }}>
      <Body />
    </CurrentDeviceContext.Provider>,
  );
  return { watch, clear, device, db, link };
}
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "geolocation");
});
it("starts and stops from the actual Position settings without queuing a permanent change", async () => {
  const { watch, clear, device, db, link } = setup();
  const start = screen.getByRole("button", { name: "Use phone GPS for this radio" });
  fireEvent.change(screen.getByLabelText(/Minimum interval \(10/), { target: { value: "0" } });
  expect(start).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Minimum interval \(10/), { target: { value: "15" } });
  fireEvent.click(start);
  expect(watch).toHaveBeenCalledOnce();
  await act(async () => watch.mock.calls[0][0](sample()));
  expect(db.getNode(42)?.position?.latitudeI).toBe(411234567);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop and clear position" }));
  });
  expect(clear).toHaveBeenCalledWith(9);
  expect(link.removeFixedPosition).toHaveBeenCalledOnce();
  expect(db.getNode(42)?.position).toBeUndefined();
  expect(device.getAllQueuedAdminMessages()).toHaveLength(0);
});
it("queues a fixed point for review, leaving the radio alone until Save", async () => {
  const { device, link, watch } = setup(true);
  fireEvent.click(screen.getByRole("button", { name: "Use my current position" }));
  await waitFor(() =>
    expect(device.getAllQueuedAdminMessages()[0]?.payloadVariant).toMatchObject({
      case: "setFixedPosition",
      value: { latitudeI: 411234567, longitudeI: 121234567 },
    }),
  );
  expect(watch).not.toHaveBeenCalled();
  expect(link.sendPacket).not.toHaveBeenCalled();
  expect(link.removeFixedPosition).not.toHaveBeenCalled();
});
