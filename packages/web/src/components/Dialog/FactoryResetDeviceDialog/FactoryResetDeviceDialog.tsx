import { FactoryResetDialog, type FactoryResetDialogProps } from "../FactoryResetDialog.tsx";

export type FactoryResetDeviceDialogProps = FactoryResetDialogProps;

export const FactoryResetDeviceDialog = (props: FactoryResetDeviceDialogProps) => (
  <FactoryResetDialog {...props} kind="factoryResetDevice" />
);
