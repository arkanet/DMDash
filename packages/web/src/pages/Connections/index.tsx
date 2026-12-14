import { TimeAgo } from "@app/components/generic/TimeAgo";
import LanguageSwitcher from "@app/components/LanguageSwitcher";
import { ConnectionStatusBadge } from "@app/components/PageComponents/Connections/ConnectionStatusBadge";
import type { Connection } from "@app/core/stores/deviceStore/types";
import { useConnections } from "@app/pages/Connections/useConnections";
import { connectionTypeIcon, formatConnectionSubtext } from "@app/pages/Connections/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@components/UI/AlertDialog.tsx";
import { Badge } from "@components/UI/Badge.tsx";
import { Button } from "@components/UI/Button.tsx";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@components/UI/Card.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@components/UI/DropdownMenu.tsx";
import useLocalStorage from "@core/hooks/useLocalStorage.ts";
import { useToast } from "@core/hooks/useToast.ts";
import { useDeviceStore } from "@core/stores";
import { isNativeAppShell } from "@core/utils/nativeShell.ts";
import { TransportWebBluetooth } from "@meshtastic/transport-web-bluetooth";
import { useNavigate } from "@tanstack/react-router";
import {
  Download,
  ArrowLeft,
  Cpu,
  LayoutGrid,
  List,
  Search,
  BookOpen,
  ExternalLink,
  LinkIcon,
  MoreHorizontal,
  RotateCw,
  RouterIcon,
  Star,
  StarOff,
  Trash2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

const WebFlasher = lazy(() => import("../WebFlasher"));
const AddConnectionDialog = lazy(
  () => import("@app/components/Dialog/AddConnectionDialog/AddConnectionDialog"),
);

const homeAction =
  "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#b22222] text-sm font-medium text-white hover:bg-[#a42020] focus-visible:ring-2 focus-visible:ring-[#85d1cf]";

const DARKMESH_RETURN_LINKS = [
  { href: "https://darkmesh.neocities.org/", label: "DarkMesh" },
  { href: "https://github.com/arkanet/DMDash", label: "DMDash GIT" },
  { href: "https://t.me/meshtastic_roma", label: "LoRaMesh Roma" },
  { href: "https://allqrmesh.vercel.app/", label: "QRMesh" },
  { href: "https://meshnode.vercel.app/", label: "MeshNode" },
  { href: "https://mesh.loracity.it/", label: "BLOG" },
  { href: "https://maps.loracity.it", label: "MAPS" },
] as const;

const NATIVE_APP_BUILD = import.meta.env.VITE_DARKMESH_NATIVE_APP === "true";
const DARKMESH_IOS_INSTALL_HREF = NATIVE_APP_BUILD ? "" : "/install/ios";

export const Connections = () => {
  const {
    connections,
    addConnection,
    addConnectionAndConnect,
    connect,
    disconnect,
    removeConnection,
    setDefaultConnection,
    refreshStatuses,
    syncConnectionStatuses,
  } = useConnections();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [list, setList] = useLocalStorage("darkmesh.connections.list", true);
  const [query, setQuery] = useState("");
  const [transport, setTransport] = useState("all");
  const [flash, setFlash] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingNavigationConnectionId, setPendingNavigationConnectionId] = useState<
    Connection["id"] | null
  >(null);
  const pendingNavigationConnectionPhase = useDeviceStore((state) => {
    if (!pendingNavigationConnectionId) {
      return undefined;
    }

    const pendingConnection = state.savedConnections.find(
      (connection) => connection.id === pendingNavigationConnectionId,
    );
    if (!pendingConnection?.meshDeviceId) {
      return undefined;
    }

    return state.getDevice(pendingConnection.meshDeviceId)?.connectionPhase;
  });
  const isURLHTTPS = useMemo(() => location.protocol === "https:", []);
  const nativeAppShell = isNativeAppShell();
  const showWebClientActions = !NATIVE_APP_BUILD && !nativeAppShell;
  const { t } = useTranslation("connections");
  const [permitted, setPermitted] = useState<BluetoothDevice[]>([]);
  useEffect(() => {
    if (!showWebClientActions || !("bluetooth" in navigator)) return;
    let cancelled = false;
    const bluetooth = navigator.bluetooth as Navigator["bluetooth"] & {
      getDevices?: () => Promise<BluetoothDevice[]>;
    };
    void bluetooth
      .getDevices?.()
      .then((devices) => {
        if (!cancelled) setPermitted(devices);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showWebClientActions]);
  const available = permitted.filter(
    (device) => !connections.some((c) => c.type === "bluetooth" && c.deviceId === device.id),
  );
  // On first mount, sync statuses and refresh
  useEffect(() => {
    syncConnectionStatuses();
    refreshStatuses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pendingNavigationConnectionId) {
      return;
    }

    const pendingConnection = connections.find((c) => c.id === pendingNavigationConnectionId);
    if (!pendingConnection) {
      setPendingNavigationConnectionId(null);
      return;
    }

    if (pendingNavigationConnectionPhase === "configured") {
      setPendingNavigationConnectionId(null);
      navigate({ to: "/map" });
      return;
    }

    if (pendingConnection.status === "error" || pendingConnection.status === "disconnected") {
      setPendingNavigationConnectionId(null);
    }
  }, [connections, navigate, pendingNavigationConnectionId, pendingNavigationConnectionPhase]);

  const sorted = useMemo(() => {
    const term = query.trim().toLowerCase();
    const copy = connections.filter(
      (c) =>
        (transport === "all" || transport === c.type) &&
        [c.name, formatConnectionSubtext(c)].some((v) => v.toLowerCase().includes(term)),
    );
    return copy.sort((a, b) => {
      if (a.isDefault && !b.isDefault) {
        return -1;
      }
      if (!a.isDefault && b.isDefault) {
        return 1;
      }
      const aConnected = a.status === "connected" || a.status === "configured";
      const bConnected = b.status === "connected" || b.status === "configured";
      if (aConnected !== bConnected) return aConnected ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [connections, query, transport]);

  const hasConnectedDevice = useMemo(
    () =>
      connections.some(
        (connection) => connection.status === "connected" || connection.status === "configured",
      ),
    [connections],
  );

  return (
    <div data-theme="dark" className="min-h-full bg-[#15161b] text-[#f2eff3]">
      <header className="border-b border-[#393b43] bg-[#191c1e]">
        <div className="mx-auto grid max-w-6xl grid-cols-[1fr_auto_1fr] items-center gap-1 px-3 py-4 sm:gap-2 sm:px-7">
          <div className="flex items-center gap-1.5 sm:gap-3">
            <img
              src="/darkmesh-dashboard-logo.png"
              alt=""
              className="size-8 rounded-xl bg-black p-1 min-[380px]:size-10 sm:size-11"
            />
            <span className="text-base font-semibold tracking-tight min-[380px]:text-lg sm:text-xl">
              DarkMesh <span className="text-[#a5a4af] max-md:hidden">Dashboard</span>
            </span>
          </div>
          {showWebClientActions && (
            <a className={homeAction + " px-3 sm:px-5"} href={DARKMESH_IOS_INSTALL_HREF}>
              <Download aria-hidden="true" className="size-4" /> iOS
            </a>
          )}
          <div className="col-start-3 flex items-center justify-end gap-1 sm:gap-2">
            {hasConnectedDevice && (
              <Button
                className="max-lg:size-10 max-lg:px-0"
                onClick={() => navigate({ to: "/map" })}
              >
                <ArrowLeft className="size-4" />
                <span className="max-lg:sr-only">{t("button.backToApp")}</span>
              </Button>
            )}
            <LanguageSwitcher
              className={
                hasConnectedDevice
                  ? "max-sm:size-10 max-sm:justify-center max-sm:[&>p]:sr-only sm:max-lg:[&>p:first-of-type]:sr-only"
                  : "max-sm:[&>p:first-of-type]:sr-only max-[380px]:[&>p]:sr-only max-sm:gap-1 max-sm:px-1"
              }
            />
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-7 sm:py-9">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="flex items-center gap-3 text-2xl font-semibold sm:text-3xl">
            {t("page.title")}
            <span className="rounded-full bg-[#303239] px-3 py-1 text-sm text-[#e7e4e9]">
              {connections.length}
            </span>
          </h1>
          <Button
            onClick={() => setAddOpen(true)}
            className="gap-2 rounded-xl bg-[#b22222] px-5 text-white hover:bg-[#a42020] dark:bg-[#b22222] dark:text-white dark:hover:bg-[#a42020]"
          >
            <RouterIcon className="size-4" />
            {t("button.addConnection")}
          </Button>
        </div>
        {available.length > 0 && (
          <details className="rounded-xl border border-[#393b43] bg-[#212329] p-4 text-sm">
            <summary className="cursor-pointer">
              {t("permitted")} · {available.length}
            </summary>
            {available.map((device) => (
              <div key={device.id} className="mt-2 flex items-center justify-between gap-3">
                <span className="truncate">{device.name || device.id}</span>
                <Button
                  variant="outline"
                  onClick={() =>
                    addConnection(
                      {
                        type: "bluetooth",
                        name: device.name || device.id,
                        deviceId: device.id,
                        deviceName: device.name,
                        transport: "web",
                        gattServiceUUID: TransportWebBluetooth.ServiceUuid,
                      },
                      device,
                    )
                  }
                >
                  {t("remember")}
                </Button>
              </div>
            ))}
          </details>
        )}
        {connections.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <label className="flex min-w-48 flex-1 items-center gap-2 rounded-xl border border-[#393b43] bg-[#212329] px-3">
              <Search className="size-4 text-zinc-400" />
              <input
                type="search"
                className="h-10 w-full min-w-0 bg-transparent text-sm"
                aria-label={t("search")}
                placeholder={t("shortSearch")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select
              aria-label={t("transports")}
              className="rounded-xl border border-[#393b43] bg-[#212329] px-3 text-sm"
              value={transport}
              onChange={(e) => setTransport(e.target.value)}
            >
              <option value="all">{t("transports")}</option>
              <option value="bluetooth">Bluetooth</option>
              <option value="serial">USB</option>
              <option value="http">HTTP(S)</option>
              <option value="tcp">TCP</option>
            </select>
            <div className="flex rounded-xl border border-[#393b43] bg-[#212329] p-1">
              {[List, LayoutGrid].map((Icon, i) => (
                <button
                  key={i}
                  type="button"
                  aria-pressed={list === (i === 0)}
                  aria-label={t(i === 0 ? "list" : "cards")}
                  className="rounded-lg px-3 py-2 text-zinc-400 hover:text-white aria-pressed:bg-[#393b43] aria-pressed:text-white"
                  onClick={() => setList(i === 0)}
                >
                  <Icon className="size-4" />
                </button>
              ))}
            </div>
          </div>
        )}
        {sorted.length === 0 ? (
          <section className="rounded-2xl border border-dashed border-[#494c56] bg-[#212329] px-6 py-10 text-center">
            <RouterIcon className="mx-auto mb-4 size-9 text-[#85d1cf]" />
            <h2 className="text-lg font-semibold">
              {t(connections.length ? "noResults" : "noConnections.title")}
            </h2>
            <p className="mt-2 text-sm text-[#c2c2cb]">{t("page.description")}</p>
          </section>
        ) : (
          <div
            className={list ? "space-y-2" : "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"}
          >
            {sorted.map((c) => (
              <ConnectionCard
                key={c.id}
                list={list}
                connection={c}
                onConnect={async () => {
                  const ok = await connect(c.id, { allowPrompt: true });
                  if (ok) {
                    setPendingNavigationConnectionId(c.id);
                  }
                  const waitsForDeviceConfiguration = c.type === "bluetooth" || c.type === "serial";
                  toast({
                    title: ok
                      ? waitsForDeviceConfiguration
                        ? t("toasts.connecting", "Connecting")
                        : t("toasts.connected")
                      : t("toasts.failed"),
                    description: ok
                      ? waitsForDeviceConfiguration
                        ? t(
                            "toasts.configuringDevice",
                            "Completing pairing and device configuration.",
                          )
                        : t("toasts.nowConnected", {
                            name: c.name,
                            interpolation: { escapeValue: false },
                          })
                      : t("toasts.checkConnection"),
                  });
                }}
                onDisconnect={async () => {
                  await disconnect(c.id);
                  toast({
                    title: t("toasts.disconnected"),
                    description: t("toasts.nowDisconnected", {
                      name: c.name,
                      interpolation: { escapeValue: false },
                    }),
                  });
                }}
                onSetDefault={() => {
                  setDefaultConnection(c.id);
                  toast({
                    title: t("toasts.defaultSet"),
                    description: t("toasts.defaultConnection", {
                      name: c.name,
                      interpolation: { escapeValue: false },
                    }),
                  });
                }}
                onDelete={async () => {
                  await disconnect(c.id);
                  await removeConnection(c.id);
                  toast({
                    title: t("toasts.deleted"),
                    description: t("toasts.deletedByName", {
                      name: c.name,
                      interpolation: { escapeValue: false },
                    }),
                  });
                }}
                onRetry={async () => {
                  const ok = await connect(c.id, {
                    allowPrompt: true,
                    reconnect: true,
                  });
                  if (ok) {
                    setPendingNavigationConnectionId(c.id);
                  }
                  const waitsForDeviceConfiguration = c.type === "bluetooth" || c.type === "serial";
                  toast({
                    title: ok
                      ? waitsForDeviceConfiguration
                        ? t("toasts.reconnecting", "Reconnecting")
                        : t("toasts.connected")
                      : t("toasts.failed"),
                    description: ok
                      ? waitsForDeviceConfiguration
                        ? t(
                            "toasts.configuringDevice",
                            "Completing pairing and device configuration.",
                          )
                        : t("toasts.nowConnected", {
                            name: c.name,
                            interpolation: { escapeValue: false },
                          })
                      : t("toasts.checkConnection"),
                  });
                }}
              />
            ))}
          </div>
        )}

        <section className="space-y-3 pt-3">
          <h2 className="text-sm font-semibold uppercase tracking-widest text-[#a5a4af]">
            {t("tools")}
          </h2>
          <div className="flex flex-wrap gap-3">
            {showWebClientActions && (
              <button
                type="button"
                className="flex min-w-48 flex-1 items-center gap-3 rounded-xl border border-[#393b43] bg-[#212329] p-4 text-left hover:border-[#85d1cf] aria-expanded:border-[#85d1cf]"
                aria-expanded={flash}
                onClick={() => setFlash(!flash)}
              >
                <Cpu className="size-6 text-[#85d1cf]" />
                <span>
                  Web Flasher<small className="block text-[#b8b7c1]">ESP32 · nRF52 · RP2040</small>
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate({ to: "/guide" })}
              className="flex min-w-48 flex-1 items-center gap-3 rounded-xl border border-[#393b43] bg-[#212329] p-4 hover:border-[#85d1cf]"
            >
              <BookOpen className="size-6 text-[#85d1cf]" />
              {t("guide")}
            </button>
          </div>
          {showWebClientActions && (
            <div hidden={!flash}>
              {flash && (
                <Suspense fallback={<progress />}>
                  <WebFlasher />
                </Suspense>
              )}
            </div>
          )}
        </section>
        <footer className="grid grid-cols-2 gap-2 border-t border-[#393b43] py-5 sm:grid-cols-3 lg:flex lg:flex-wrap">
          {DARKMESH_RETURN_LINKS.map((link) => (
            <a
              key={link.href}
              className={homeAction + " px-2 last:col-span-full lg:grow"}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {link.label}
              <ExternalLink className="size-3" />
            </a>
          ))}
        </footer>
        {addOpen ? (
          <Suspense fallback={null}>
            <AddConnectionDialog
              open={addOpen}
              onOpenChange={setAddOpen}
              isHTTPS={isURLHTTPS}
              onSave={async (partial, btDevice) => {
                const created = await addConnectionAndConnect(partial, btDevice);
                setAddOpen(false);
                if (!created) {
                  toast({
                    title: t("toasts.failed"),
                    description: t("toasts.checkConnection"),
                  });
                  return;
                }
                setPendingNavigationConnectionId(created.id);
                toast({
                  title: t("toasts.added"),
                  description: t("toasts.savedByName", {
                    name: created.name,
                    interpolation: { escapeValue: false },
                  }),
                });
              }}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
};

function TypeBadge({ type }: { type: Connection["type"] }) {
  const Icon = connectionTypeIcon(type);
  const label =
    type === "http"
      ? "Network HTTP"
      : type === "tcp"
        ? "Network TCP"
        : type === "bluetooth"
          ? "Bluetooth"
          : "Serial";
  return (
    <Badge variant="outline" className="gap-1.5 border border-white/10 bg-white/5 text-zinc-100">
      <Icon className="h-3.5 w-3.5" />
      {label}
    </Badge>
  );
}

function ConnectionCard({
  list,
  connection,
  onConnect,
  onDisconnect,
  onSetDefault,
  onDelete,
  onRetry,
}: {
  connection: Connection;
  list: boolean;
  onConnect: () => Promise<boolean> | Promise<void>;
  onDisconnect: () => Promise<void> | Promise<void>;
  onSetDefault: () => void;
  onDelete: () => void;
  onRetry: () => Promise<boolean> | Promise<void>;
}) {
  const { t } = useTranslation("connections");

  const Icon = connectionTypeIcon(connection.type);
  const isBusy =
    connection.status === "connecting" ||
    connection.status === "reconnecting" ||
    connection.status === "configuring";
  const isConnected = connection.status === "connected" || connection.status === "configured";
  const isError = connection.status === "error";
  const isRetrying = connection.status === "reconnecting";
  const showRetryAction = isError || isRetrying;

  return (
    <Card
      className={`min-w-0 rounded-2xl dark:border-[#393b43] dark:bg-[#212329] dark:text-[#f2eff3] ${list ? "grid gap-3 p-4 grid-cols-[minmax(0,1fr)_auto] items-center lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]" : "flex flex-col"}`}
    >
      <CardHeader className={list ? "min-w-0 p-0 col-span-2 lg:col-span-1" : "pb-3"}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Icon className="size-4 shrink-0 text-[#85d1cf]" />
              <span className="truncate" title={connection.name}>
                {connection.name}
              </span>
              {connection.isDefault ? (
                <Badge variant="secondary" className="gap-1 bg-[#2a0f0f] text-zinc-100">
                  <Star className="h-3.5 w-3.5 fill-yellow-500 text-yellow-500" />
                  {t("default")}
                </Badge>
              ) : null}
            </CardTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <TypeBadge type={connection.type} />
              <span className="truncate text-zinc-400">{formatConnectionSubtext(connection)}</span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-2">
            <ConnectionStatusBadge status={connection.status} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8">
                  <MoreHorizontal className="size-4" />
                  <span className="sr-only">{t("moreActions")}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8}>
                {connection.type === "http" && connection.isDefault && (
                  <DropdownMenuItem className="gap-2" onClick={() => onSetDefault()}>
                    <StarOff className="size-4" />
                    {t("button.unsetDefault")}
                  </DropdownMenuItem>
                )}
                {connection.type === "http" && !connection.isDefault && (
                  <DropdownMenuItem className="gap-2" onClick={() => onSetDefault()}>
                    <Star className="size-4" />
                    {t("button.setDefault")}
                  </DropdownMenuItem>
                )}
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <DropdownMenuItem
                      className="gap-2 text-red-600 focus:text-red-600 dark:text-red-400 dark:focus:text-red-400"
                      onSelect={(e) => e.preventDefault()}
                    >
                      <Trash2 className="size-4" />
                      {t("button.delete")}
                    </DropdownMenuItem>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t("deleteConnection")}</AlertDialogTitle>
                      <AlertDialogDescription>
                        {t("areYouSure", { name: connection.name })}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t("button.cancel")}</AlertDialogCancel>
                      <AlertDialogAction
                        className="bg-red-600 hover:bg-red-700"
                        onClick={() => onDelete()}
                      >
                        {t("button.delete")}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </CardHeader>
      <CardContent className={list ? "min-w-0 break-words p-0" : "pt-0"}>
        {isBusy ? <ConnectionProgressBar status={connection.status} /> : null}
        {connection.error ? (
          <p className={isBusy ? "mt-3 text-sm text-red-400" : "text-sm text-red-400"}>
            {connection.error}
          </p>
        ) : connection.lastConnectedAt ? (
          <p className={isBusy ? "mt-3 text-sm text-zinc-400" : "text-sm text-zinc-400"}>
            {t("lastConnectedAt", { date: "" })}{" "}
            <TimeAgo timestamp={connection.lastConnectedAt} className="text-sm text-zinc-400" />
          </p>
        ) : (
          <p className={isBusy ? "mt-3 text-sm text-zinc-400" : "text-sm text-zinc-400"}>
            {t("neverConnected")}
          </p>
        )}
      </CardContent>
      <CardFooter className={list ? "justify-end p-0" : "mt-auto gap-2"}>
        {isConnected ? (
          <Button
            variant="subtle"
            className="gap-2"
            onClick={() => onDisconnect()}
            disabled={isBusy}
          >
            {t("button.disconnect")}
          </Button>
        ) : (
          <Button
            className="gap-2"
            onClick={() => (showRetryAction ? onRetry() : onConnect())}
            disabled={isBusy}
          >
            {showRetryAction ? (
              <>
                <RotateCw className="size-4" />
                {t("button.retry")}
              </>
            ) : (
              <>
                <LinkIcon className="size-4" />
                {t("button.connect")}
              </>
            )}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

function ConnectionProgressBar({ status }: { status: Connection["status"] }) {
  const { t } = useTranslation("connections");
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const nextStartedAt = Date.now();
    setStartedAt(nextStartedAt);
    setNow(nextStartedAt);

    const interval = window.setInterval(() => setNow(Date.now()), 120);
    return () => window.clearInterval(interval);
  }, [status]);

  const elapsedMs = Math.max(0, now - startedAt);
  const estimateMs = status === "configuring" ? 18_000 : 10_000;
  const progress = Math.min(96, Math.max(6, (elapsedMs / estimateMs) * 100));
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const label =
    status === "reconnecting"
      ? t("status.reconnecting", "Reconnecting to device")
      : status === "configuring"
        ? t("status.configuring", "Configuring device")
        : t("status.connecting", "Connecting to device");

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-xs font-medium text-zinc-400">
        <span>{label}</span>
        <span>{elapsedSeconds}s</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <progress
          className="connection-progress-value h-full w-full rounded-full"
          value={progress}
          max={100}
        />
      </div>
    </div>
  );
}
