import { Types, Utils } from "@meshtastic/core";

/**
 * Provides Web Serial transport for Meshtastic devices.
 *
 * Implements the {@link Types.Transport} contract using the Web Serial API.
 * Use {@link TransportWebSerial.create} or {@link TransportWebSerial.createFromPort}
 * to construct an instance.
 */
export class TransportWebSerial implements Types.Transport {
  private _toDevice!: WritableStream<Uint8Array>;
  private _fromDevice!: ReadableStream<Types.DeviceOutput>;
  private closing?: Promise<void>;
  private stop!: (reason: string) => Promise<void>;

  /**
   * Create a new TransportWebSerial instance using a serial port.
   */
  public static async create(baudRate?: number): Promise<TransportWebSerial> {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: baudRate || 115200 });
    return new TransportWebSerial(port);
  }

  /**
   * Creates a new TransportWebSerial instance from an existing, provided {@link SerialPort}.
   * Opens it if not already open.
   */
  public static async createFromPort(
    port: SerialPort,
    baudRate?: number,
  ): Promise<TransportWebSerial> {
    if (!port.readable || !port.writable) {
      await port.open({ baudRate: baudRate || 115200 });
    }
    return new TransportWebSerial(port);
  }

  /**
   * Constructs a transport around a given {@link SerialPort}.
   * @throws If the port lacks readable or writable streams.
   */
  constructor(private readonly connection: SerialPort) {
    this.start();
  }

  private start() {
    const port = this.connection;
    if (!port.readable || !port.writable || port.readable.locked || port.writable.locked) {
      throw new Error("Serial streams unavailable or busy");
    }
    const controller = new AbortController();
    const { signal } = controller;
    const outgoing = Utils.toDeviceStream();
    const incoming = Utils.fromDeviceStream();
    this._toDevice = outgoing.writable;
    let output!: ReadableStreamDefaultController<Types.DeviceOutput>;
    this._fromDevice = new ReadableStream({
      start(ctrl) {
        output = ctrl;
      },
      cancel: () => this.disconnect(),
    });
    const emit = (status: Types.DeviceStatusEnum, reason?: string) =>
      output.enqueue({ type: "status", data: { status, reason } });
    emit(Types.DeviceStatusEnum.DeviceConnecting);

    const drop = (reason: string) => {
      if (!signal.aborted) void this.stop(reason);
    };
    const onDisconnect = (event: Event) => {
      const target = (event as Event & { port?: SerialPort }).port ?? event.target;
      if (target === port) drop("serial-disconnected");
    };
    navigator.serial.addEventListener("disconnect", onDisconnect);

    // Keep both port pipes so close() runs only after their locks are released.
    const writes = outgoing.readable
      .pipeTo(port.writable, { signal })
      .catch(() => drop("write-error"));
    const reads = port.readable
      .pipeTo(incoming.writable, { signal })
      .catch(() => drop("read-error"));
    const packets = incoming.readable
      .pipeTo(
        new WritableStream<Types.DeviceOutput>({
          write(packet) {
            if (!signal.aborted) output.enqueue(packet);
          },
        }),
        { signal },
      )
      .then(
        () => drop("serial-disconnected"),
        () => drop("read-error"),
      );

    this.stop = (reason) => {
      if (this.closing) return this.closing;
      navigator.serial.removeEventListener("disconnect", onDisconnect);
      this.closing = Promise.allSettled([reads, writes, packets]).then(async () => {
        try {
          await port.close();
        } catch {
          // A USB reset may already have removed the port.
        }
      });
      controller.abort();
      // Closing, rather than erroring, preserves the queued disconnect status
      // for MeshDevice even when the OS event and the stream error race.
      try {
        emit(Types.DeviceStatusEnum.DeviceDisconnected, reason);
        output.close();
      } catch {
        // The downstream reader already cancelled.
      }
      return this.closing;
    };
    emit(Types.DeviceStatusEnum.DeviceConnected);
  }

  public get toDevice(): WritableStream<Uint8Array> {
    return this._toDevice;
  }

  public get fromDevice(): ReadableStream<Types.DeviceOutput> {
    return this._fromDevice;
  }

  public disconnect(): Promise<void> {
    return this.stop("user");
  }

  /** Rebuild both streams after the caller reopens the port. */
  public async reconnect() {
    if (!this.closing) return;
    await this.closing;
    this.closing = undefined;
    this.start();
  }
}
