import { fromBinary } from "@bufbuild/protobuf";
import * as Protobuf from "@meshtastic/protobufs";
import { SimpleEventDispatcher } from "ste-simple-events";
import type { PacketError, QueueItem } from "../types.ts";
import { logger } from "./logger";

const nonBlockingWriteFailurePayloads = new Set(["heartbeat", "wantConfigId"]);

const routingErrorNames = new Map<number, string>(
  Object.entries(Protobuf.Mesh.Routing_Error)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([name, value]) => [value, name]),
);

export function getRoutingErrorName(error: Protobuf.Mesh.Routing_Error | number): string {
  const name = routingErrorNames.get(error);
  return name ? `${name} (${error})` : `UNKNOWN (${error})`;
}

function getToRadioPayloadCase(data: Uint8Array): string | undefined {
  try {
    return fromBinary(Protobuf.Mesh.ToRadioSchema, data).payloadVariant.case ?? undefined;
  } catch {
    return undefined;
  }
}

export class Queue {
  private queue: QueueItem[] = [];
  private lock = false;
  private ackNotifier = new SimpleEventDispatcher<number>();
  private errorNotifier = new SimpleEventDispatcher<PacketError>();
  private timeout: number;

  constructor() {
    this.timeout = 60000;
  }

  public getState(): QueueItem[] {
    return this.queue;
  }

  public clear(): void {
    this.queue = [];
  }

  public push(item: Omit<QueueItem, "promise" | "sent" | "added">): void {
    const waitForAck = item.waitForAck ?? true;
    const queueItem: QueueItem = {
      ...item,
      waitForAck,
      sent: false,
      added: new Date(),
      promise: new Promise<number>((resolve, reject) => {
        this.ackNotifier.subscribe((id) => {
          if (item.id === id) {
            this.remove(item.id);
            resolve(id);
          }
        });
        this.errorNotifier.subscribe((e) => {
          if (item.id === e.id) {
            this.remove(item.id);
            reject(e);
          }
        });
        setTimeout(() => {
          if (this.queue.findIndex((qi) => qi.id === item.id) !== -1) {
            this.remove(item.id);
            if (!waitForAck) {
              resolve(item.id);
              return;
            }

            const decoded = fromBinary(Protobuf.Mesh.ToRadioSchema, item.data);

            if (
              decoded.payloadVariant.case === "heartbeat" ||
              decoded.payloadVariant.case === "wantConfigId"
            ) {
              // heartbeat and wantConfigId packets are not acknowledged by the device, assume success after timeout
              resolve(item.id);
              return;
            }

            /*
             Silenced non-blocking packet timeout warning.
             Original line (commented):
             // console.warn(`Packet ${item.id} of type ${decoded.payloadVariant.case} timed out`);
            */
            logger.warn?.(`Packet ${item.id} of type ${decoded.payloadVariant.case} timed out`);

            reject({
              id: item.id,
              error: Protobuf.Mesh.Routing_Error.TIMEOUT,
            });
          }
        }, this.timeout);
      }),
    };
    this.queue.push(queueItem);
  }

  public remove(id: number): void {
    if (this.lock) {
      setTimeout(() => this.remove(id), 100);
      return;
    }
    this.queue = this.queue.filter((item) => item.id !== id);
  }

  public processAck(id: number): void {
    this.ackNotifier.dispatch(id);
  }

  public processError(e: PacketError): void {
    /*
     Transformed packet error to conditional logger.error. Original:
     // console.error(`Error received for packet ${e.id}: ${Protobuf.Mesh.Routing_Error[e.error]}`);
    */
    logger.error?.(`Error received for packet ${e.id}: ${getRoutingErrorName(e.error)}`);
    this.errorNotifier.dispatch(e);
  }

  public wait(id: number): Promise<number> {
    const queueItem = this.queue.find((qi) => qi.id === id);
    if (!queueItem) {
      throw new Error("Packet does not exist");
    }
    return queueItem.promise;
  }

  public async processQueue(outputStream: WritableStream<Uint8Array>): Promise<void> {
    if (this.lock) {
      return;
    }

    this.lock = true;
    const writer = outputStream.getWriter();

    try {
      while (this.queue.filter((p) => !p.sent).length > 0) {
        const item = this.queue.filter((p) => !p.sent)[0];
        if (item) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          // A disconnect may have cleared the queue during the pacing delay.
          if (!this.queue.includes(item)) {
            throw new Error("Packet removed before write");
          }
          try {
            await writer.write(item.data);
            item.sent = true;
            if (!item.waitForAck) {
              this.processAck(item.id);
            }
          } catch (error) {
            const payloadCase = getToRadioPayloadCase(item.data);
            if (!nonBlockingWriteFailurePayloads.has(payloadCase ?? "")) {
              logger.error?.(`Error sending packet ${item.id}`, error);
            }
            this.queue = this.queue.filter((queuedItem) => queuedItem.id !== item.id);
            throw error;
          }
        }
      }
    } finally {
      writer.releaseLock();
      this.lock = false;
    }
  }
}
