import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FactoryResetConfigDialog } from "./FactoryResetConfigDialog.tsx";

const mockFactoryReset = vi.fn();
const mockToast = vi.fn();

const device = {
  myNodeNum: 42,
  metadata: new Map<number, { hwModel: number; firmwareVersion: string }>(),
  connectionPhase: "configured",
  connectionId: "test",
  config: { security: { isManaged: false } },
  connection: { factoryResetConfig: mockFactoryReset },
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
}));

vi.mock("@core/hooks/useToast.ts", () => ({
  toast: (...args: unknown[]) => mockToast(...args),
}));

describe("FactoryResetConfigDialog", () => {
  const mockOnOpenChange = vi.fn();

  beforeEach(() => {
    mark.mockClear();
    clear.mockClear();
    device.config.security.isManaged = false;
    device.myNodeNum = 42;
    device.metadata.clear();
    mockOnOpenChange.mockClear();
    mockFactoryReset.mockReset();
    mockToast.mockClear();
    mockFactoryReset.mockResolvedValue(undefined);
  });

  it("calls factoryResetConfig and then closes the dialog on confirm", async () => {
    render(<FactoryResetConfigDialog open onOpenChange={mockOnOpenChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Factory Reset Config" }));

    expect(mockFactoryReset).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(mockOnOpenChange).toHaveBeenCalledTimes(1);
      expect(mockOnOpenChange).toHaveBeenCalledWith(false);
    });

    expect(mockToast).toHaveBeenCalledWith({ title: expect.stringMatching(/^Command sent/) });
    expect(mark).toHaveBeenCalledWith("test", 0, undefined, "factoryResetConfig");
  });

  it("reports uncertainty on write failure without repeating the request", async () => {
    mockFactoryReset.mockRejectedValueOnce(new Error("write failed"));
    render(<FactoryResetConfigDialog open onOpenChange={mockOnOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Factory Reset Config" }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith({
        variant: "destructive",
        title: expect.stringMatching(/^Delivery unconfirmed/),
      }),
    );
    expect(clear).toHaveBeenCalledWith("test");
    expect(mockFactoryReset).toHaveBeenCalledTimes(1);
  });

  it("shows a model-neutral nRF52 warning on affected firmware", () => {
    device.metadata.set(0, { hwModel: 127, firmwareVersion: "2.7.26.2871161" });
    render(<FactoryResetConfigDialog open onOpenChange={mockOnOpenChange} />);
    expect(screen.getByText(/nRF52/).textContent).not.toMatch(/Heltec|T096/i);
  });

  it("explains why managed devices cannot be reset locally", () => {
    device.config.security.isManaged = true;
    render(<FactoryResetConfigDialog open onOpenChange={mockOnOpenChange} />);
    expect(screen.getByText(/Managed mode blocks/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Factory Reset Config" })).toBeNull();
    expect(mockFactoryReset).not.toHaveBeenCalled();
  });

  it("calls onOpenChange(false) and does not call factoryResetConfig when cancel is clicked", async () => {
    render(<FactoryResetConfigDialog open onOpenChange={mockOnOpenChange} />);

    expect(screen.queryByText(/nRF52/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(mockOnOpenChange).toHaveBeenCalledTimes(1);
      expect(mockOnOpenChange).toHaveBeenCalledWith(false);
    });

    expect(mockFactoryReset).not.toHaveBeenCalled();
  });
});
