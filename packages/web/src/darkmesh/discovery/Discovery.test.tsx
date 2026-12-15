import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import type { Device } from "@core/stores";
import Discovery from "./Discovery";
import { observeRadio, Preset } from "./scan";

let radio: Device;
vi.mock("@core/stores", () => ({ useDevice: () => radio, useNodeDB: () => ({}) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

it("lets users choose all seven presets before the radio is ready, and checks consent again if the selection changes", () => {
  const link = {
    events: {
      onMyNodeInfo: { subscribe: (fn: Function) => fn({ myNodeNum: 42 }) },
      onChannelPacket: { subscribe: (fn: Function) => fn({ index: 0 }) },
      onConfigPacket: { subscribe: (fn: Function) => fn({ payloadVariant: { case: "lora" } }) },
    },
    setConfig: vi.fn(),
  };
  observeRadio(link as unknown as NonNullable<Device["connection"]>);
  radio = {
    connection: link,
    connectionId: 7,
    connectionPhase: "configured",
    myNodeNum: 42,
    changeRegistry: { changes: new Map() },
    config: {
      lora: create(Protobuf.Config.Config_LoRaConfigSchema, {
        region: 3,
        usePreset: true,
        modemPreset: Preset.MEDIUM_FAST,
        channelNum: 1,
      }),
    },
    channels: new Map([[0, { role: 1, settings: { name: "Test", psk: new Uint8Array(16) } }]]),
    pendingSettingsChanges: true,
  } as unknown as Device;
  const { rerender } = render(<Discovery />);
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(7);
  for (const box of boxes) {
    fireEvent.click(box);
    expect(box).toBeChecked();
  }
  expect(screen.getByText(/Save or discard pending changes/)).toBeVisible();
  const start = screen.getByRole("button", { name: "Start scan" });
  expect(start).toBeDisabled();
  radio.pendingSettingsChanges = false;
  rerender(<Discovery />);
  expect(screen.getByText(/Custom CH0/)).toBeVisible();
  expect(start).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Allow temporary/ }));
  expect(start).toBeEnabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "MEDIUM_FAST" }));
  expect(start).toBeDisabled();
  expect(link.setConfig).not.toHaveBeenCalled();
});
