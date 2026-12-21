import { toast } from "@core/hooks/useToast.ts";
import { useDevice } from "@core/stores";
import {
  clearExpectedDeviceReconnect,
  isExpectedRebootDisconnectError,
  markExpectedDeviceReconnect,
} from "@core/utils/rebootReconnect.ts";
import type { FactoryResetKind } from "@core/stores/deviceStore/types.ts";
import { Protobuf } from "@meshtastic/core";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DialogWrapper } from "./DialogWrapper.tsx";

export interface FactoryResetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const FactoryResetDialog = ({
  open,
  onOpenChange,
  kind,
}: FactoryResetDialogProps & { kind: FactoryResetKind }) => {
  const { t } = useTranslation("dialog");
  const { connection, connectionId, connectionPhase, myNodeNum, config, metadata } = useDevice();
  const local = metadata.get(0);
  // Some T096 builds report NRF52_UNKNOWN instead of the board model.
  const warnNrf =
    local &&
    /^2[.]7[.]26(?:$|[.+-])/.test(local.firmwareVersion) &&
    (local.hwModel === Protobuf.Mesh.HardwareModel.HELTEC_MESH_NODE_T096 ||
      local.hwModel === Protobuf.Mesh.HardwareModel.NRF52_UNKNOWN);
  const target = useRef({ connection, myNodeNum });
  const [sending, setSending] = useState(false);
  const ready =
    connection &&
    myNodeNum &&
    connectionPhase === "configured" &&
    connection === target.current.connection &&
    myNodeNum === target.current.myNodeNum;
  const blocked = config.security?.isManaged
    ? t("factoryReset.managed")
    : !ready
      ? t("factoryReset.unavailable")
      : undefined;

  const confirm = async () => {
    if (sending || blocked || !connection) return;
    setSending(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (connectionId != null) markExpectedDeviceReconnect(connectionId, 0, undefined, kind);
      // A stalled browser write can outlive the dialog. Never retry a reset.
      await Promise.race([
        connection[kind](),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Reset write timeout")), 15000);
        }),
      ]);
      toast({ title: t("factoryReset.sent") });
    } catch (error) {
      if (connectionId != null && !isExpectedRebootDisconnectError(error))
        clearExpectedDeviceReconnect(connectionId);
      console.warn("Local reset delivery uncertain", error);
      toast({ title: t("factoryReset.uncertain"), variant: "destructive" });
    } finally {
      clearTimeout(timer);
      setSending(false);
    }
  };

  return (
    <DialogWrapper
      open={open}
      onOpenChange={(next) => {
        if (!sending) onOpenChange(next);
      }}
      type={blocked ? "alert" : "confirm"}
      variant="destructive"
      title={t(`${kind}.title`)}
      description={blocked ?? t(`${kind}.description`)}
      confirmText={t(`${kind}.confirm`)}
      showFooter={!sending}
      onConfirm={confirm}
    >
      {!blocked && warnNrf && (
        <p className="text-sm font-semibold text-amber-700 dark:text-amber-300">
          {t("factoryReset.nrfWarning")}
        </p>
      )}
      {sending ? (
        <p role="status">{t("factoryReset.sending")}</p>
      ) : (
        !blocked && <p className="font-mono">!{myNodeNum?.toString(16).padStart(8, "0")}</p>
      )}
    </DialogWrapper>
  );
};
