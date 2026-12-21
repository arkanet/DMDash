import type { Protobuf } from "@meshtastic/core";
import type { ValidConfigType, ValidModuleConfigType } from "./changeRegistry.ts";

interface Dialogs {
  import: boolean;
  nodeImport: boolean;
  QR: boolean;
  shutdown: boolean;
  reboot: boolean;
  deviceName: boolean;
  nodeRemoval: boolean;
  pkiBackup: boolean;
  nodeDetails: boolean;
  unsafeRoles: boolean;
  refreshKeys: boolean;
  deleteMessages: boolean;
  managedMode: boolean;
  clientNotification: boolean;
  resetNodeDb: boolean;
  clearAllStores: boolean;
  factoryResetDevice: boolean;
  factoryResetConfig: boolean;
  batteryAlerts: boolean;
  meshStats: boolean;
  appInformation: boolean;
}

type DialogVariant = keyof Dialogs;

type Page = "dashboard" | "messages" | "map" | "settings" | "channels" | "nodes";

export type FactoryResetKind = "factoryResetConfig" | "factoryResetDevice";
export type ConnectionId = number;
export type ConnectionType = "http" | "tcp" | "bluetooth" | "serial";
export type BluetoothTransportMode = "web" | "native";
export type ConnectionStatus =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "disconnected"
  | "disconnecting"
  | "configuring"
  | "configured"
  | "online"
  | "error";

export type Connection = {
  id: ConnectionId;
  type: ConnectionType;
  name: string;
  createdAt: number;
  lastConnectedAt?: number;
  isDefault?: boolean;
  status: ConnectionStatus;
  error?: string;
  meshDeviceId?: number;
  expectedReconnectUntil?: number;
  expectedReconnectReason?: "device-reboot" | FactoryResetKind;
} & NewConnection;

export type NewConnection =
  | { type: "http"; name: string; url: string }
  | { type: "tcp"; name: string; host: string; port: number }
  | {
      type: "bluetooth";
      name: string;
      transport?: BluetoothTransportMode;
      deviceId?: string;
      deviceName?: string;
      gattServiceUUID?: string;
      rssi?: number;
    }
  | {
      type: "serial";
      name: string;
      usbVendorId?: number;
      usbProductId?: number;
    };

type WaypointWithMetadata = Protobuf.Mesh.Waypoint & {
  metadata: {
    channel: number; // Channel on which the waypoint was received
    created: Date; // Timestamp when the waypoint was received
    updated?: Date; // Timestamp when the waypoint was last updated
    from: number; // Node number of the device that sent the waypoint
  };
};

export type {
  Page,
  Dialogs,
  DialogVariant,
  ValidConfigType,
  ValidModuleConfigType,
  WaypointWithMetadata,
};
