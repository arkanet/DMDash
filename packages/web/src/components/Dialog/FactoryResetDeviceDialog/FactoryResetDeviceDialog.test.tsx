import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FactoryResetDeviceDialog } from "./FactoryResetDeviceDialog.tsx";

const mockFactoryResetDevice = vi.fn();
const mockRemoveDevice = vi.fn();
const mockRemoveMessageStore = vi.fn();
const mockRemoveNodeDB = vi.fn();
const mockToast = vi.fn();

const device = {
  myNodeNum: 42,
  metadata: new Map<number, { hwModel: number; firmwareVersion: string }>(),
  connectionPhase: "configured",
  connectionId: "test",
  config: { security: { isManaged: false } },
  connection: { factoryResetDevice: mockFactoryResetDevice },
};
const mark = vi.fn();
const clear = vi.fn();
vi.mock("@core/utils/rebootReconnect.ts", () => ({
  markExpectedDeviceReconnect: (...args: unknown[]) => mark(...args),
  clearExpectedDeviceReconnect: (id: string) => clear(id),
  isExpectedRebootDisconnectError: (error: Error) => error.message.includes("disconnect"),
}));
vi.mock("@core/stores", () => ({
  useDevice: () => device,
  useDeviceStore: { getState: () => ({ removeDevice: mockRemoveDevice }) },
  useMessageStore: { getState: () => ({ removeMessageStore: mockRemoveMessageStore }) },
  useNodeDBStore: { getState: () => ({ removeNodeDB: mockRemoveNodeDB }) },
}));

vi.mock("@core/hooks/useToast.ts", () => ({
  toast: (...args: unknown[]) => mockToast(...args),
}));

describe("FactoryResetDeviceDialog", () => {
  const mockOnOpenChange = vi.fn();

  beforeEach(() => {
    mark.mockClear();
    clear.mockClear();
    device.config.security.isManaged = false;
    device.myNodeNum = 42;
    device.metadata.clear();
    mockOnOpenChange.mockClear();
    mockFactoryResetDevice.mockReset();
    mockRemoveDevice.mockClear();
    mockRemoveMessageStore.mockClear();
    mockRemoveNodeDB.mockClear();
    mockToast.mockClear();
  });

  it("awaits the write without deleting local data or claiming completion", async () => {
    // Control the promise returned by factoryResetDevice
    let resolveReset: (() => void) | undefined;
    mockFactoryResetDevice.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveReset = resolve;
        }),
    );

    render(<FactoryResetDeviceDialog open onOpenChange={mockOnOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Factory Reset Device" }));

    expect(mockFactoryResetDevice).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith("test", 0, undefined, "factoryResetDevice");
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Factory Reset Device" })).toBeNull();
    expect(mockOnOpenChange).not.toHaveBeenCalled();
    resolveReset?.();
    await waitFor(() => expect(mockOnOpenChange).toHaveBeenCalledWith(false));
    expect(mockToast).toHaveBeenCalledWith({ title: expect.stringMatching(/^Command sent/) });
    expect(mockRemoveDevice).not.toHaveBeenCalled();
    expect(mockRemoveMessageStore).not.toHaveBeenCalled();
    expect(mockRemoveNodeDB).not.toHaveBeenCalled();
  });

  it.each([127, 36])("warns before resetting 2.7.26 on nRF model %i", (hwModel) => {
    device.metadata.set(0, { hwModel, firmwareVersion: "2.7.26.2871161" });
    render(<FactoryResetDeviceDialog open onOpenChange={mockOnOpenChange} />);
    expect(screen.getByText(/nRF52/).textContent).not.toMatch(/Heltec|T096/i);
    expect(mockFactoryResetDevice).not.toHaveBeenCalled();
  });

  it("blocks a reset after switching nodes", () => {
    const dialog = () => <FactoryResetDeviceDialog open onOpenChange={mockOnOpenChange} />;
    const view = render(dialog());
    expect(screen.getByText("!0000002a")).toBeTruthy();
    device.myNodeNum = 43;
    view.rerender(dialog());
    expect(screen.queryByRole("button", { name: "Factory Reset Device" })).toBeNull();
    expect(mockFactoryResetDevice).not.toHaveBeenCalled();
  });

  it("calls onOpenChange(false) and does not call factoryResetDevice when cancel is clicked", async () => {
    render(<FactoryResetDeviceDialog open onOpenChange={mockOnOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(mockOnOpenChange).toHaveBeenCalledTimes(1);
      expect(mockOnOpenChange).toHaveBeenCalledWith(false);
    });

    expect(mockFactoryResetDevice).not.toHaveBeenCalled();
    expect(mockRemoveDevice).not.toHaveBeenCalled();
    expect(mockRemoveMessageStore).not.toHaveBeenCalled();
    expect(mockRemoveNodeDB).not.toHaveBeenCalled();
  });
});
