import { create, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { useDeviceStore, useAppStore, type Device } from "@core/stores";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { collector, median, rank } from "./collect";
import {
  Preset,
  historyKey,
  observeRadio,
  verifyLateRestore,
  expectedTx,
  cancel,
  scan,
  pending,
  resumable,
  ready,
  scanBlocker,
  useScan,
} from "./scan";

const packet = (from: number, id: number, extra = {}) =>
  create(Protobuf.Mesh.MeshPacketSchema, {
    from,
    id,
    rxRssi: -89,
    payloadVariant: {
      case: "decoded",
      value: { portnum: Protobuf.Portnums.PortNum.TEXT_MESSAGE_APP },
    },
    ...extra,
  });
it("counts RF only, deduplicates per source and keeps missing readings distinct", () => {
  const c = collector(1, true);
  [
    packet(1, 1),
    packet(2, 1, { viaMqtt: true }),
    packet(2, 1, { channel: 1 }),
    packet(2, 1),
    packet(2, 1),
    packet(3, 1, { rxRssi: 0 }),
  ].forEach(c.receive);
  expect(c.result("test", 10)).toMatchObject({
    heard: 2,
    packets: 2,
    duplicates: 1,
    snr: 0,
    rssi: -89,
  });
  expect(median([-8, 0, 1, 3])).toBe(0.5);
  expect(median([])).toBeUndefined();
});
it("promotes a reported neighbor on reception and ranks unique nodes first", () => {
  const c = collector(1, false);
  const payload = toBinary(
    Protobuf.Mesh.NeighborInfoSchema,
    create(Protobuf.Mesh.NeighborInfoSchema, { neighbors: [{ nodeId: 3 }, { nodeId: 1 }] }),
  );
  c.receive(
    packet(2, 1, {
      payloadVariant: {
        case: "decoded",
        value: { portnum: Protobuf.Portnums.PortNum.NEIGHBORINFO_APP, payload },
      },
    }),
  );
  expect(c.result("A", 10)).toMatchObject({ heard: 1, reported: 1 });
  c.receive(packet(3, 2));
  const r = c.result("B", 10);
  expect(r).toMatchObject({ heard: 2, reported: 0 });
  expect([collector(1, true).result("C", 10), r].sort(rank)[0]).toBe(r);
});
let d: Device;
let writes: Protobuf.Config.Config_LoRaConfig[];
let reconnect: boolean;
const unsub = vi.fn();
function link() {
  const instance = {
    events: {
      onMeshPacket: { subscribe: () => unsub },
      onMyNodeInfo: { subscribe: (fn: Function) => fn({ myNodeNum: 42 }) },
      onChannelPacket: { subscribe: (fn: Function) => fn({ index: 0 }) },
      onConfigPacket: { subscribe: (fn: Function) => fn({ payloadVariant: { case: "lora" } }) },
    },
    setConfig: async (c: Protobuf.Config.Config) => {
      if (c.payloadVariant.case === "lora") writes.push(c.payloadVariant.value);
      return 1;
    },
    commitEditSettings: async () => {
      if (reconnect) d = { ...d, config: { ...d.config, lora: writes.at(-1) }, connection: link() };
      return 1;
    },
  } as unknown as NonNullable<Device["connection"]>;
  observeRadio(instance);
  return instance;
}
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  writes = [];
  reconnect = true;
  d = {
    myNodeNum: 42,
    connectionId: 7,
    connectionPhase: "configured",
    connection: link(),
    config: {
      lora: create(Protobuf.Config.Config_LoRaConfigSchema, {
        usePreset: true,
        region: 3,
        channelNum: 8,
        hopLimit: 4,
        txEnabled: true,
      }),
    },
    changeRegistry: { changes: new Map() },
    channels: new Map([[0, { role: 1, settings: { name: "", psk: new Uint8Array([1]) } }]]),
  } as unknown as Device;
  vi.spyOn(useAppStore, "getState").mockReturnValue({ selectedDeviceId: 2 } as ReturnType<
    typeof useAppStore.getState
  >);
  vi.spyOn(useDeviceStore, "getState").mockReturnValue({
    getDevice: () => d,
    updateSavedConnection: vi.fn(),
  } as unknown as ReturnType<typeof useDeviceStore.getState>);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it("requires consent for a custom primary and listens without writes", async () => {
  d.channels.get(0)!.settings!.name = "private";
  expect(ready(d)).toBe(true);
  await scan(d, [4], 10);
  expect(writes).toHaveLength(0);
  const job = scan(d, [], 10);
  await vi.advanceTimersByTimeAsync(11000);
  await job;
  expect(writes).toHaveLength(0);
  expect(unsub).toHaveBeenCalledOnce();
});
it("restores preset, slot and TX on stop and keeps unrelated settings", async () => {
  const job = scan(d, [4, 5], 10);
  await vi.advanceTimersByTimeAsync(2000);
  cancel();
  await vi.advanceTimersByTimeAsync(2000);
  await job;
  expect(writes).toMatchObject([
    { modemPreset: 4, channelNum: 0, txEnabled: false, hopLimit: 4 },
    { modemPreset: 0, channelNum: 8, txEnabled: true, hopLimit: 4 },
  ]);
  expect(pending(42)).toBe(false);
});
it("rejects stale config after timeout and allows recovery on a fresh connection", async () => {
  reconnect = false;
  const job = scan(d, [4], 10);
  await vi.advanceTimersByTimeAsync(185000);
  await job;
  expect(pending(42)).toBe(true);
  expect(useScan.getState().error).toContain("Reconnect");
  d = { ...d, config: { ...d.config, lora: writes[0] }, connection: link() };
  reconnect = true;
  const restore = scan(d, [], 0, { recover: true });
  await vi.advanceTimersByTimeAsync(1000);
  await restore;
  expect(pending(42)).toBe(false);
  expect(writes.at(-1)?.txEnabled).toBe(true);
});
it("completes two presets and restores after the second reconnect", async () => {
  const job = scan(d, [4, 5], 10);
  await vi.advanceTimersByTimeAsync(23000);
  await job;
  expect(writes.map((item) => item.modemPreset)).toEqual([4, 5, 0]);
  expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([10, 10]);
  expect(pending(42)).toBe(false);
});
it("never restores to a different radio on the same connection", async () => {
  const job = scan(d, [4], 10);
  await vi.advanceTimersByTimeAsync(1500);
  d = { ...d, myNodeNum: 999, connection: link() };
  await vi.advanceTimersByTimeAsync(1500);
  await job;
  expect(writes).toHaveLength(1);
  expect(pending(42)).toBe(true);
  expect(pending(999)).toBe(false);
});

it("scans with a confirmed custom CH0 and restores MEDIUM_FAST slot 1 without editing channels", async () => {
  const ch = d.channels.get(0)!.settings!;
  ch.name = "Test";
  ch.psk = new Uint8Array(32).fill(7);
  const original = { name: ch.name, psk: ch.psk.slice() };
  const medium = Protobuf.Config.Config_LoRaConfig_ModemPreset.MEDIUM_FAST;
  Object.assign(d.config.lora!, { modemPreset: medium, channelNum: 1 });
  const job = scan(d, [0, medium], 30, { allowCustomPrimary: true });
  await vi.advanceTimersByTimeAsync(63000);
  await job;
  expect(writes).toMatchObject([
    { modemPreset: 0, channelNum: 0, txEnabled: false },
    { modemPreset: medium, channelNum: 0, txEnabled: false },
    { modemPreset: medium, channelNum: 1, txEnabled: true },
  ]);
  expect(ch).toMatchObject(original);
  expect(pending(42)).toBe(false);
  expect(useScan.getState().error).toBe("");
});

it("reports why retuning is unavailable and never commits when blocked", async () => {
  const lora = d.config.lora!;
  lora.overrideFrequency = 868;
  expect(scanBlocker(d)).toBe("frequency");
  await scan(d, [0], 30, { allowCustomPrimary: true });
  lora.overrideFrequency = 0;
  lora.usePreset = false;
  expect(scanBlocker(d)).toBe("preset");
  lora.usePreset = true;
  lora.region = 0;
  expect(scanBlocker(d)).toBe("region");
  lora.region = 3;
  d.pendingSettingsChanges = true;
  expect(scanBlocker(d)).toBe("changes");
  await scan(d, [0], 30, { allowCustomPrimary: true });
  d.pendingSettingsChanges = false;
  d.channels.clear();
  expect(scanBlocker(d)).toBe("primary");
  await scan(d, [0], 30, { allowCustomPrimary: true });
  expect(writes).toHaveLength(0);
  expect(pending(42)).toBe(false);
});

it("keeps all four 60s windows after a slow reboot and checkpoints completed presets", async () => {
  const targets = [Preset.LONG_FAST, Preset.MEDIUM_FAST, Preset.MEDIUM_SLOW, Preset.SHORT_SLOW];
  Object.assign(d.config.lora!, { modemPreset: Preset.MEDIUM_FAST, channelNum: 1 });
  vi.spyOn(d.connection!, "commitEditSettings").mockImplementationOnce(async () => {
    d = { ...d, connectionPhase: "disconnected" };
    setTimeout(() => {
      d = {
        ...d,
        connection: link(),
        connectionPhase: "configured",
        config: { ...d.config, lora: writes[0] },
      };
    }, 52000);
    return 1;
  });
  const task = scan(d, targets, 60);
  await vi.advanceTimersByTimeAsync(46000);
  expect(useScan.getState()).toMatchObject({
    phase: "tune",
    step: "1/4",
    waiting: { id: 7, self: 42 },
  });
  expect(useDeviceStore.getState().updateSavedConnection).toHaveBeenCalledWith(
    7,
    expect.objectContaining({ expectedReconnectUntil: Date.now() + 14000 }),
  );
  await vi.advanceTimersByTimeAsync(70000);
  const history = () => JSON.parse(localStorage.getItem(historyKey(42))!);
  expect(history()[0]).toMatchObject({
    stopped: true,
    results: [{ label: "LONG_FAST", seconds: 60 }],
  });
  await vi.advanceTimersByTimeAsync(180000);
  await task;
  expect(writes.map((item) => item.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
  expect(writes.slice(0, 4).every((item) => !item.txEnabled && !item.channelNum)).toBe(true);
  expect(history()).toHaveLength(1);
  expect(history()[0].stopped).toBe(false);
  expect(history()[0].results.map((r: { seconds: number }) => r.seconds)).toEqual([60, 60, 60, 60]);
  expect(useScan.getState()).toMatchObject({
    phase: "idle",
    error: "",
    restored: {
      self: 42,
      modemPreset: Preset.MEDIUM_FAST,
      channelNum: 1,
      txEnabled: true,
      manual: false,
    },
  });
  expect(pending(42)).toBe(false);
});

it.each([true, false])(
  "retains the backup if a recovery reports incorrect TX (mismatch %s)",
  async (mismatch) => {
    const home = { modemPreset: Preset.MEDIUM_FAST, channelNum: 1, region: 3, txEnabled: false };
    localStorage.setItem("darkmesh.discovery.restore.42", JSON.stringify(home));
    Object.assign(d.config.lora!, {
      modemPreset: Preset.LONG_FAST,
      channelNum: 0,
      txEnabled: false,
    });
    vi.spyOn(d.connection!, "commitEditSettings").mockImplementationOnce(async () => {
      d = {
        ...d,
        config: { ...d.config, lora: { ...writes[0]!, txEnabled: mismatch } },
        connection: link(),
      };
      return 1;
    });
    const restore = scan(d, [], 0, { recover: true });
    await vi.advanceTimersByTimeAsync(1000);
    await restore;
    expect(pending(42)).toBe(mismatch);
    expect(localStorage.getItem(historyKey(42))).toBeNull();
    expect(writes).toMatchObject([home]);
    if (mismatch) {
      expect(useScan.getState().restored).toBeUndefined();
      expect(useScan.getState().error).toContain("LoRa readback");
    } else {
      expect(useScan.getState().restored).toMatchObject({ ...home, manual: true });
    }
  },
);

it.each([300, 47])("resumes 2/4 with %i seconds per preset", async (seconds) => {
  const targets = [Preset.LONG_FAST, Preset.MEDIUM_FAST, Preset.MEDIUM_SLOW, Preset.SHORT_SLOW];
  Object.assign(d.config.lora!, { modemPreset: Preset.MEDIUM_FAST, channelNum: 1 });
  const first = scan(d, targets, seconds);
  await vi.advanceTimersByTimeAsync(1000);
  reconnect = false;
  await vi.advanceTimersByTimeAsync(480000);
  await first;
  expect(writes).toHaveLength(2);
  expect(pending(42)).toBe(true);
  expect(resumable(d)).toBeUndefined();
  const start = useScan.getState().latest!.start;
  useScan.setState({ latest: undefined, error: "" });
  reconnect = true;
  d = { ...d, connectionId: 8, connection: link(), config: { ...d.config, lora: writes[1] } };
  const { plan } = resumable(d)!;
  expect(plan).toMatchObject({ next: 1, targets, seconds, start });
  const resumed = scan(d, [], 0, { resume: plan });
  await vi.advanceTimersByTimeAsync(500);
  expect(useScan.getState()).toMatchObject({
    phase: "listen",
    step: "2/4",
    label: "MEDIUM_FAST",
  });
  expect(writes).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(seconds * 3000 + 2000);
  await resumed;
  expect(writes.map((r) => r.modemPreset)).toEqual([...targets, Preset.MEDIUM_FAST]);
  expect(writes.at(-1)).toMatchObject({ channelNum: 1, txEnabled: true });
  expect(useScan.getState().restored).toMatchObject({
    self: 42,
    channelNum: 1,
    txEnabled: true,
    manual: false,
  });
  expect(pending(42)).toBe(false);
  const history = JSON.parse(localStorage.getItem(historyKey(42))!);
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({
    start,
    stopped: false,
    results: targets.map((t) => ({ label: Preset[t], seconds })),
  });
});

it("repeats only the incomplete listen window after a disconnect during reception", async () => {
  const first = scan(d, [Preset.LONG_FAST, Preset.SHORT_SLOW], 30);
  await vi.advanceTimersByTimeAsync(35000);
  d = { ...d, connectionPhase: "disconnected" };
  await vi.advanceTimersByTimeAsync(62000);
  await first;
  d = { ...d, connectionPhase: "configured", connection: link() };
  const saved = resumable(d)!;
  expect(saved.plan.next).toBe(1);
  expect(saved.results).toHaveLength(1);
  const next = scan(d, [], 0, { resume: saved.plan });
  await vi.advanceTimersByTimeAsync(31000);
  await next;
  expect(useScan.getState().latest?.results.map((r) => r.seconds)).toEqual([30, 30]);
  expect(pending(42)).toBe(false);
});

it("refuses stale, malformed, missing or different-radio plans and permits explicit restore", async () => {
  const key = "darkmesh.discovery.restore.42";
  const home = { channelNum: 1, modemPreset: Preset.MEDIUM_FAST, region: 3, txEnabled: true };
  const plan = {
    self: 42,
    start: Date.now(),
    next: 0,
    targets: [Preset.LONG_FAST, Preset.MEDIUM_FAST],
    seconds: 300,
  };
  Object.assign(d.config.lora!, { channelNum: 0, txEnabled: false });
  for (const record of [
    undefined,
    { ...plan, targets: [99] },
    { ...plan, seconds: 0 },
    { ...plan, self: 43 },
    { ...plan, next: 1 },
    { ...plan, next: -1 },
  ]) {
    localStorage.setItem(key, JSON.stringify({ ...home, plan: record }));
    expect(resumable(d)).toBeUndefined();
    await scan(d, [], 0, { resume: plan });
    expect(writes).toHaveLength(0);
    expect(pending(42)).toBe(true);
  }
  localStorage.setItem(key, JSON.stringify({ ...home, plan }));
  expect(resumable(d)).toBeDefined();
  d.config.lora!.txEnabled = true;
  expect(resumable(d)).toBeUndefined();
  d.config.lora!.txEnabled = false;
  d.channels.get(0)!.settings!.name = "private";
  await scan(d, [], 0, { resume: plan });
  expect(writes).toHaveLength(0);
  const restore = scan(d, [], 0, { recover: true });
  await vi.advanceTimersByTimeAsync(1000);
  await restore;
  expect(writes).toMatchObject([home]);
  expect(pending(42)).toBe(false);
});

it("pauses the dwell clock during a link drop and restores the entire saved radio config", async () => {
  const task = scan(d, [Preset.SHORT_FAST], 30);
  await vi.advanceTimersByTimeAsync(11000);
  d = { ...d, connectionPhase: "disconnected" };
  await vi.advanceTimersByTimeAsync(20000);
  expect(useScan.getState().waiting?.id).toBe(7);
  d = {
    ...d,
    connectionPhase: "configured",
    connection: link(),
    config: { ...d.config, lora: { ...d.config.lora!, hopLimit: 1 } },
  };
  await vi.advanceTimersByTimeAsync(17000);
  expect(useScan.getState().phase).toBe("listen");
  expect(writes).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(6000);
  await task;
  expect(writes.at(-1)).toMatchObject({ hopLimit: 4, channelNum: 8, txEnabled: true });
  expect(useScan.getState().latest?.results[0]?.seconds).toBe(30);
  expect(pending(42)).toBe(false);
});

it("halts before another preset if the temporary TX flag changes", async () => {
  const task = scan(d, [Preset.SHORT_FAST, Preset.MEDIUM_FAST], 30);
  await vi.advanceTimersByTimeAsync(3000);
  d = { ...d, config: { ...d.config, lora: { ...d.config.lora!, txEnabled: true } } };
  await vi.advanceTimersByTimeAsync(2000);
  await task;
  expect(useScan.getState().error).toContain("Radio / preset");
  expect(writes.map((l) => l.modemPreset)).toEqual([Preset.SHORT_FAST, Preset.LONG_FAST]);
  expect(useScan.getState().latest?.stopped).toBe(true);
});

it.each(["once", "always", "other field", "original off"])(
  "verifies the TX state after a restore (%s)",
  async (mode) => {
    Object.assign(d.config.lora!, {
      modemPreset: Preset.MEDIUM_FAST,
      channelNum: 1,
      txEnabled: mode !== "original off",
    });
    const job = scan(d, [Preset.SHORT_FAST], 10);
    await vi.advanceTimersByTimeAsync(1500);
    expect(expectedTx(d)).toBe(mode !== "original off");
    const failTx = async () => {
      const fresh = link();
      if (mode === "always" && writes.length === 2)
        vi.spyOn(fresh, "commitEditSettings").mockImplementationOnce(failTx);
      d = {
        ...d,
        connection: fresh,
        config: {
          ...d.config,
          lora: { ...writes.at(-1)!, txEnabled: false, hopLimit: mode === "other field" ? 2 : 4 },
        },
      };
      return 1;
    };
    vi.spyOn(d.connection!, "commitEditSettings").mockImplementationOnce(failTx);
    await vi.advanceTimersByTimeAsync(20000);
    await job;
    const retry = mode === "once" || mode === "always";
    const failed = mode === "always" || mode === "other field";
    expect(writes).toHaveLength(retry ? 3 : 2);
    expect(writes.slice(1).every((w) => w.txEnabled === (mode !== "original off"))).toBe(true);
    expect(pending(42)).toBe(failed);
    expect(useScan.getState().latest?.restore).toMatchObject({
      expectedTx: mode !== "original off",
      observedTx: mode === "once",
      verified: !failed,
      retried: retry,
    });
    expect(!!useScan.getState().restored).toBe(!failed);
  },
);

it("accepts a delayed final reboot without rewriting TX or losing a mismatching backup", async () => {
  const home = d.config.lora!;
  const job = scan(d, [Preset.SHORT_FAST], 10);
  await vi.advanceTimersByTimeAsync(2000);
  reconnect = false;
  await vi.advanceTimersByTimeAsync(73000);
  await job;
  expect(pending(42)).toBe(true);
  d = { ...d, connection: link(), config: { ...d.config, lora: { ...home, txEnabled: false } } };
  await verifyLateRestore(d);
  expect(pending(42)).toBe(true);
  d = { ...d, connection: link(), config: { ...d.config, lora: home } };
  await verifyLateRestore(d);
  expect(pending(42)).toBe(false);
  expect(writes).toHaveLength(2);
  expect(useScan.getState().restored?.txEnabled).toBe(true);
  expect(JSON.parse(localStorage.getItem(historyKey(42))!)).toMatchObject([
    {
      stopped: false,
      listeningComplete: true,
      restore: { verified: true, observedTx: true, recovery: "late" },
    },
  ]);
});

it("updates only the matching interrupted session after a manual TX restore", async () => {
  const home = d.config.lora!;
  const job = scan(d, [Preset.SHORT_FAST], 10);
  await vi.advanceTimersByTimeAsync(2000);
  reconnect = false;
  await vi.advanceTimersByTimeAsync(73000);
  await job;
  const [previous] = JSON.parse(localStorage.getItem(historyKey(42))!);
  const other = { ...previous, start: previous.start - 1 };
  localStorage.setItem(historyKey(42), JSON.stringify([previous, other]));
  useScan.setState({ latest: undefined });
  d = { ...d, connection: link(), config: { ...d.config, lora: { ...home, txEnabled: false } } };
  reconnect = true;
  const restore = scan(d, [], 0, { recover: true });
  await vi.advanceTimersByTimeAsync(1000);
  await restore;
  const history = JSON.parse(localStorage.getItem(historyKey(42))!);
  expect(history).toHaveLength(2);
  expect(history[0]).toMatchObject({
    start: previous.start,
    stopped: false,
    results: previous.results,
    restore: { expectedTx: true, observedTx: true, verified: true, recovery: "manual" },
  });
  expect(history[1]).toEqual(other);
  expect(writes).toHaveLength(3);
});

it("checks each EU sibling on readback and restores the original region, slot and TX", async () => {
  d.metadata = new Map([
    [0, create(Protobuf.Mesh.DeviceMetadataSchema, { firmwareVersion: "2.8.3.65961e2" })],
  ]);
  const original = d.config.lora!;
  const job = scan(d, [Preset.LITE_FAST, Preset.NARROW_SLOW], 10);
  await vi.advanceTimersByTimeAsync(1500);
  expect(resumable(d)?.plan.next).toBe(0);
  await vi.advanceTimersByTimeAsync(11000);
  expect(resumable(d)?.plan.next).toBe(1);
  await vi.advanceTimersByTimeAsync(11000);
  await job;
  expect(writes).toMatchObject([
    { region: 29, modemPreset: 10, channelNum: 0, txEnabled: false },
    { region: 32, modemPreset: 13, channelNum: 0, txEnabled: false },
    original,
  ]);
  expect(useScan.getState().latest?.restore?.verified).toBe(true);
  expect(pending(42)).toBe(false);
});

it("rejects a stale plan before any write and leaves passive listening available", async () => {
  await scan(d, [Preset.LITE_FAST], 10);
  expect(writes).toHaveLength(0);
  expect(pending(42)).toBe(false);
  expect(useScan.getState().error).toContain("Scan settings");
  const job = scan(d, [], 10);
  await vi.advanceTimersByTimeAsync(11000);
  await job;
  expect(writes).toHaveLength(0);
});

it("can restore across an interrupted EU swap but refuses unrelated region edits", async () => {
  d.metadata = new Map([
    [0, create(Protobuf.Mesh.DeviceMetadataSchema, { firmwareVersion: "2.8.3" })],
  ]);
  reconnect = false;
  const job = scan(d, [Preset.LITE_FAST, Preset.NARROW_FAST], 10);
  await vi.advanceTimersByTimeAsync(480000);
  await job;
  const reattach = (region: number) => {
    d = { ...d, connection: link(), config: { ...d.config, lora: { ...writes[0]!, region } } };
  };
  reconnect = true;
  reattach(1);
  await scan(d, [], 0, { recover: true });
  expect(pending(42)).toBe(true);
  expect(writes).toHaveLength(1);
  reattach(29);
  expect(resumable(d)?.plan.next).toBe(0);
  d.regionPresets = create(Protobuf.Mesh.LoRaRegionPresetMapSchema, {
    regionGroups: [{ region: 29 }],
    groups: [{ presets: [Preset.LITE_FAST] }],
  });
  expect(resumable(d)).toBeUndefined();
  const recovery = scan(d, [], 0, { recover: true });
  await vi.advanceTimersByTimeAsync(2000);
  await recovery;
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({
    region: 3,
    channelNum: 8,
    txEnabled: true,
    modemPreset: Preset.LONG_FAST,
  });
  expect(pending(42)).toBe(false);
});
