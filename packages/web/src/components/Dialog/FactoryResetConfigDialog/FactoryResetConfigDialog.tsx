import { FactoryResetDialog, type FactoryResetDialogProps } from "../FactoryResetDialog.tsx";

export type FactoryResetConfigDialogProps = FactoryResetDialogProps;

export const FactoryResetConfigDialog = (props: FactoryResetConfigDialogProps) => (
  <FactoryResetDialog {...props} kind="factoryResetConfig" />
);
