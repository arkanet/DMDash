import { QRCode } from "react-qrcode-logo";

export function ChannelQRCode({ value, size = 260 }: { value: string; size?: number }) {
  return (
    <QRCode
      value={value}
      size={size}
      qrStyle="squares"
      quietZone={12}
      style={{ display: "block", marginInline: "auto", maxWidth: "100%", height: "auto" }}
    />
  );
}
