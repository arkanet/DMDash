import { BleClient } from "@capacitor-community/bluetooth-le";
import { afterEach, expect, it, vi } from "vitest";
import { TransportNativeBle as Native } from "./TransportNativeBle";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("subscribes after native service discovery and ignores an expired connection to the same radio", async () => {
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  vi.spyOn(BleClient, "initialize").mockResolvedValue(undefined);
  vi.spyOn(BleClient, "isEnabled").mockResolvedValue(true);
  const connect = vi.spyOn(BleClient, "connect").mockResolvedValue(undefined);
  const services = vi.spyOn(BleClient, "getServices").mockResolvedValue([
    {
      uuid: Native.ServiceUuid,
      characteristics: [Native.FromNumUuid, Native.FromRadioUuid, Native.ToRadioUuid].map(
        (uuid) => ({
          uuid,
          descriptors: [],
          properties: {
            read: true,
            write: true,
            notify: true,
            broadcast: false,
            writeWithoutResponse: false,
            indicate: false,
            authenticatedSignedWrites: false,
          },
        }),
      ),
    },
  ]);
  const start = vi.spyOn(BleClient, "startNotifications").mockResolvedValue(undefined);
  const stop = vi.spyOn(BleClient, "stopNotifications").mockResolvedValue(undefined);
  vi.spyOn(BleClient, "read").mockResolvedValue(new DataView(new ArrayBuffer(0)));
  const disconnect = vi.spyOn(BleClient, "disconnect").mockResolvedValue(undefined);
  let release!: () => void;
  connect.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const expired = Native.createFromDeviceId("test");
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
  expect(start).not.toHaveBeenCalled();
  const live = await Native.createFromDeviceId("test");
  expect(services).toHaveBeenCalledBefore(start);
  release();
  await expect(expired).rejects.toThrow("Superseded");
  expect(start).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  expect(disconnect).not.toHaveBeenCalled();
  await live.disconnect();
  expect(stop).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalledOnce();
});
