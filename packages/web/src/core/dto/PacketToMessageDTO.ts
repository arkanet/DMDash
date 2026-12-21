import { messageTimestamp } from "@core/utils/messageTime";
import { MessageState, MessageType } from "@core/stores";
import type { Message } from "@core/stores/messageStore/types.ts";
import type { Types } from "@meshtastic/core";

class PacketToMessageDTO {
  channel: Types.ChannelNumber;
  to: number;
  from: number;
  date: number; // (timestamp ms)
  messageId: number;
  state: MessageState;
  message: string;
  type: MessageType;
  replyId?: number;
  hopsAway?: number;
  compressed?: boolean;
  compressionMode?: Types.TextCompressionMode;
  savedBytes?: number;
  savedAirtimeMs?: number;

  constructor(data: Types.PacketMetadata<string>, nodeNum: number) {
    this.channel = data.channel;
    this.to = data.to;
    this.from = data.from;
    this.messageId = data.id;
    this.state = data.from !== nodeNum ? MessageState.Received : MessageState.Queued;
    this.message = data.data;
    this.type = data.type === "direct" ? MessageType.Direct : MessageType.Broadcast;
    this.replyId = data.replyId;
    this.hopsAway =
      typeof data.hopStart === "number" && typeof data.hopLimit === "number"
        ? Math.max(0, data.hopStart - data.hopLimit)
        : undefined;
    this.compressed = data.compressed;
    this.compressionMode = data.compressionMode;
    this.savedBytes = data.savedBytes;
    this.savedAirtimeMs = data.savedAirtimeMs;

    this.date = messageTimestamp(data.rxTime) ?? Date.now();
  }

  toMessage(): Message {
    return {
      channel: this.channel,
      to: this.to,
      from: this.from,
      date: this.date,
      messageId: this.messageId,
      state: this.state,
      message: this.message,
      type: this.type,
      replyId: this.replyId,
      hopsAway: this.hopsAway,
      compressed: this.compressed,
      compressionMode: this.compressionMode,
      savedBytes: this.savedBytes,
      savedAirtimeMs: this.savedAirtimeMs,
    };
  }
}

export default PacketToMessageDTO;
