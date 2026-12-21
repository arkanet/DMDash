import { toast } from "@core/hooks/useToast.ts";
import { useDevice } from "@core/stores";
import {
  clearExpectedDeviceReconnect,
  isExpectedRebootDisconnectError,
  markExpectedDeviceReconnect,
} from "@core/utils/rebootReconnect.ts";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DialogWrapper } from "./DialogWrapper.tsx";

export interface FactoryResetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type ResetKind = "factoryResetConfig" | "factoryResetDevice";

export const FactoryResetDialog = ({
  open,
  onOpenChange,
  kind,
}: FactoryResetDialogProps & { kind: ResetKind }) => {
  const { t } = useTranslation("dialog");
  const { connection, connectionId, connectionPhase, myNodeNum, config } = useDevice();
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
      if (connectionId) markExpectedDeviceReconnect(connectionId);
      // A stalled browser write can outlive the dialog. Never retry a reset.
      await Promise.race([
        connection[kind](),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Reset write timeout")), 15000);
        }),
      ]);
      toast({ title: t("factoryReset.sent") });
    } catch (error) {
      if (connectionId && !isExpectedRebootDisconnectError(error))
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
      {sending ? (
        <p role="status">{t("factoryReset.sending")}</p>
      ) : (
        !blocked && <p className="font-mono">!{myNodeNum?.toString(16).padStart(8, "0")}</p>
      )}
    </DialogWrapper>
  );
};
