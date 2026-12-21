import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@core/stores/deviceStore/types.ts";
import {
  finishFactoryResetWait,
  markExpectedDeviceReconnect,
  clearExpectedDeviceReconnect,
} from "./rebootReconnect.ts";

const update = vi.fn();
vi.mock("@core/stores/deviceStore/index.ts", () => ({
  useDeviceStore: { getState: () => ({ updateSavedConnection: update }) },
}));

describe("factory reset restart watchdog", () => {
  afterEach(() => {
    vi.useRealTimers();
    update.mockReset();
  });

  function pending(type: "serial" | "bluetooth") {
    vi.useFakeTimers();
    const current = { id: 42, type } as Connection;
    update.mockImplementation((id, changes) => {
      if (id === current.id) Object.assign(current, changes);
    });
    markExpectedDeviceReconnect(42, 0, undefined, "factoryResetDevice");
    const deadline = current.expectedReconnectUntil!;
    const expire = () =>
      finishFactoryResetWait(current, "factoryResetDevice", deadline, type === "serial");
    return { current, expire };
  }

  it("warns once if USB stays open and allows a subsequent manual restart to reconnect", () => {
    const { current, expire } = pending("serial");
    vi.advanceTimersByTime(59999);
    expect(expire()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(expire()).toBe(true);
    expect(current.expectedReconnectReason).toBe("device-reboot");
    expect(current.expectedReconnectUntil).toBeGreaterThan(Date.now());
    expect(expire()).toBe(false);
  });

  it("ends the BLE wait instead of opening a new reconnect loop", () => {
    const { current, expire } = pending("bluetooth");
    vi.advanceTimersByTime(60000);
    expect(expire()).toBe(true);
    expect(current.expectedReconnectUntil).toBeUndefined();
    expect(expire()).toBe(false);
  });

  it("does not warn after successful configuration or consume a newer reset", () => {
    const { expire } = pending("serial");
    clearExpectedDeviceReconnect(42);
    vi.advanceTimersByTime(60000);
    expect(expire()).toBe(false);
    markExpectedDeviceReconnect(42, 0, undefined, "factoryResetConfig");
    vi.advanceTimersByTime(60000);
    expect(expire()).toBe(false);
  });
});
