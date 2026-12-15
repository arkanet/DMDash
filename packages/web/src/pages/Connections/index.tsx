import { savedDiscoveryReconnect } from "@app/darkmesh/discovery/scan";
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
  ArrowRight,
  Circle,
  CircleDot,
  Plus,
  MoreVertical,
  Cpu,
  LayoutGrid,
  List,
  Search,
  BookOpen,
  ExternalLink,
  LinkIcon,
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
  const [addHost, setAddHost] = useState<string>();
  const [host, setHost] = useState("");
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
  const { t, i18n } = useTranslation("connections");
  const [recovery] = useState(savedDiscoveryReconnect);
  const [choosing, setChoosing] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const target =
    recovery &&
    connections.find(
      (c) =>
        c.id === recovery.id && c.type === "bluetooth" && c.deviceId && c.transport !== "native",
    );
  const it = i18n.language.startsWith("it");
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
      navigate({ to: pendingNavigationConnectionId === target?.id ? "/dashboard" : "/map" });
      return;
    }

    if (pendingConnection.status === "error" || pendingConnection.status === "disconnected") {
      setPendingNavigationConnectionId(null);
    }
  }, [
    connections,
    navigate,
    pendingNavigationConnectionId,
    pendingNavigationConnectionPhase,
    target?.id,
  ]);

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

  const activeId = useDeviceStore((state) => state.activeConnectionId);
  const connected = connections.filter(
    (c) => c.status === "connected" || c.status === "configured",
  );
  const active = connected.find((c) => c.id === activeId) ?? connected[0];
  const pending = connections.find((c) =>
    ["connecting", "configuring", "reconnecting", "disconnecting"].includes(c.status),
  );
  async function disconnectRadio(c: Connection) {
    await disconnect(c.id);
    toast({
      title: t("toasts.disconnected"),
      description: t("toasts.nowDisconnected", {
        name: c.name,
        interpolation: { escapeValue: false },
      }),
    });
  }
  const hasConnectedDevice = !!active;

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
          <h1 className="flex items-center gap-3 text-[21px] font-semibold sm:text-3xl">
            {t("page.title")}
            <span className="rounded-full bg-[#303239] px-3 py-1 text-sm text-[#e7e4e9]">
              {connections.length}
            </span>
          </h1>
          <button
            type="button"
            aria-label={t("button.addConnection")}
            title={t("button.addConnection")}
            onClick={() => setAddHost("")}
            className="inline-flex h-[46px] min-w-[46px] items-center justify-center gap-2 rounded-full sm:rounded-2xl bg-[#00d4c7] px-3 font-semibold text-[#002925] hover:bg-[#60e4d8] focus-visible:ring-2 focus-visible:ring-white sm:px-5"
          >
            <Plus className="size-[24px]" />
            <span className="max-sm:hidden">{t("button.addConnection")}</span>
          </button>
        </div>
        {recovery && target && target.status !== "configured" && (
          <section className="space-y-2 rounded-xl border border-teal-500 p-4">
            <h2 className="font-semibold">
              Local Mesh Discovery · !{recovery.self.toString(16)} · {target.name}
            </h2>
            <p>
              {it
                ? "Scegli la stessa radio. Dopo la verifica del nodo potrai riprendere la scansione o ripristinare LoRa."
                : "Select the same radio. Once verified you can resume the scan or restore LoRa."}
            </p>
            <Button
              disabled={choosing || pendingNavigationConnectionId === target.id}
              onClick={async () => {
                setChoosing(true);
                setRetryError(false);
                try {
                  const ok = await connect(target.id, { allowPrompt: true, discoveryPicker: true });
                  if (ok) setPendingNavigationConnectionId(target.id);
                  else setRetryError(true);
                } finally {
                  setChoosing(false);
                }
              }}
            >
              {choosing || pendingNavigationConnectionId === target.id
                ? it
                  ? "Connessione in corso…"
                  : "Connecting…"
                : it
                  ? "Scegli radio Bluetooth"
                  : "Choose Bluetooth radio"}
            </Button>
            {retryError && (
              <p role="alert">
                {it
                  ? "Connessione non riuscita. Riprova con la stessa radio."
                  : "Connection failed. Retry with the same radio."}
              </p>
            )}
          </section>
        )}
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
            <label className="flex min-w-48 max-sm:basis-full flex-1 items-center gap-2 rounded-xl border border-[#393b43] bg-[#212329] px-3">
              <Search className="size-4 text-zinc-400" />
              <input
                type="search"
                className="h-[40px] w-full min-w-0 bg-transparent text-[14px]"
                aria-label={t("search")}
                placeholder={t("shortSearch")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select
              aria-label={t("transports")}
              className="min-w-0 rounded-xl border border-[#393b43] bg-[#212329] px-3 text-[14px] max-sm:flex-1"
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
                  className="rounded-lg min-w-[40px] min-h-[34px] grid place-items-center text-zinc-400 hover:text-white aria-pressed:bg-[#b22222] aria-pressed:text-white"
                  onClick={() => setList(i === 0)}
                >
                  <Icon className="size-4" />
                </button>
              ))}
            </div>
          </div>
        )}
        {list && (
          <div>
            <div
              className="mb-1 flex min-h-6 items-center gap-2 text-[14px] text-[#c2c2cb]"
              role="status"
            >
              <span
                className={
                  "size-2 shrink-0 rounded-full " +
                  (pending ? "bg-amber-400" : active ? "bg-[#00d4c7]" : "bg-[#86868f]")
                }
              />
              <span className="truncate">
                {pending
                  ? t(`states.${pending.status}`) + " · " + pending.name
                  : active
                    ? t("connectedRadio") + " · " + active.name
                    : t("notConnected")}
              </span>
            </div>
            <button
              type="button"
              aria-pressed={!active && !pending}
              disabled={!active || !!pending}
              className="flex min-h-[44px] text-[16px] w-full items-center gap-3 rounded-xl px-2 text-left enabled:hover:bg-[#212329]"
              onClick={() => active && disconnectRadio(active)}
            >
              <Selection checked={!active && !pending} />
              {t("none")}
            </button>
          </div>
        )}
        {sorted.length === 0 && list ? (
          <p className="px-2 text-sm text-[#c2c2cb]">
            {t(connections.length ? "noResults" : "page.description")}
          </p>
        ) : sorted.length === 0 ? (
          <section className="rounded-2xl border border-dashed border-[#494c56] bg-[#212329] px-6 py-10 text-center">
            <RouterIcon className="mx-auto mb-4 size-9 text-[#85d1cf]" />
            <h2 className="text-lg font-semibold">
              {t(connections.length ? "noResults" : "noConnections.title")}
            </h2>
            <p className="mt-2 text-sm text-[#c2c2cb]">{t("page.description")}</p>
          </section>
        ) : (
          <div className={list ? "-mt-5" : "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"}>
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
                onDisconnect={() => disconnectRadio(c)}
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

        {list && (
          <form
            className="flex max-w-md items-center gap-3 px-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (host.trim()) setAddHost(host.trim());
            }}
          >
            <RouterIcon aria-hidden="true" className="size-5 shrink-0 text-[#b8b8c2]" />
            <input
              type="text"
              inputMode="url"
              aria-label={t("ipAddress")}
              placeholder={t("ipAddress")}
              value={host}
              onChange={(event) => setHost(event.target.value)}
              autoCapitalize="none"
              spellCheck={false}
              className="h-[44px] min-w-0 flex-1 border-b border-[#8b8b94] bg-transparent outline-none placeholder:text-[#b8b8c2] focus:border-[#85d1cf]"
            />
            <button
              type="submit"
              className="grid size-[44px] place-items-center rounded-full text-[#85d1cf] hover:bg-[#212329] disabled:text-[#71717b]"
              disabled={!host.trim()}
              aria-label={t("useAddress")}
              title={t("useAddress")}
            >
              <ArrowRight className="size-5" />
            </button>
          </form>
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
        {addHost !== undefined ? (
          <Suspense fallback={null}>
            <AddConnectionDialog
              open
              initialHost={addHost}
              onOpenChange={(open) => {
                if (!open) setAddHost(undefined);
              }}
              isHTTPS={isURLHTTPS}
              onSave={async (partial, btDevice) => {
                const created = await addConnectionAndConnect(partial, btDevice);
                setAddHost(undefined);
                if (!created) {
                  toast({
                    title: t("toasts.failed"),
                    description: t("toasts.checkConnection"),
                  });
                  return;
                }
                if (addHost) setHost("");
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

function Selection({ checked }: { checked: boolean }) {
  const Mark = checked ? CircleDot : Circle;
  return (
    <Mark
      aria-hidden="true"
      className={"size-[21px] shrink-0 " + (checked ? "text-[#ed5246]" : "text-[#b8b8c2]")}
    />
  );
}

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

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-[40px] rounded-full">
          <MoreVertical className="size-4" />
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
              <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={() => onDelete()}>
                {t("button.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  if (list) {
    const action = isConnected ? onDisconnect : showRetryAction ? onRetry : onConnect;
    const label = isConnected
      ? t("button.disconnect")
      : showRetryAction
        ? t("button.retry")
        : t("button.connect");
    const detail = formatConnectionSubtext(connection);
    return (
      <div className="min-w-0 rounded-xl hover:bg-[#212329] focus-within:bg-[#212329]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="flex min-h-[44px] text-[16px] min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1 text-left focus-visible:ring-2 focus-visible:ring-[#85d1cf]"
            aria-pressed={isConnected}
            title={label + " · " + detail}
            disabled={isBusy || connection.status === "disconnecting"}
            onClick={() => void action()}
          >
            <Selection checked={isConnected} />
            <span className="min-w-0 flex-1 truncate">{connection.name}</span>
            {connection.isDefault && (
              <Star
                aria-label={t("default")}
                className="size-4 shrink-0 fill-amber-300 text-amber-300"
              />
            )}
            <span className="hidden min-w-0 flex-1 truncate text-sm text-[#aaaab5] md:block">
              {detail}
            </span>
            {(isConnected || isBusy || isError || connection.status === "online") && (
              <ConnectionStatusBadge status={connection.status} />
            )}
            <Icon aria-label={connection.type} className="size-4 shrink-0 text-[#aaaab5]" />
          </button>
          {menu}
        </div>
        {isBusy && <ConnectionProgressBar status={connection.status} />}
        {connection.error && (
          <p className="break-words pb-2 pl-10 text-sm text-red-300">{connection.error}</p>
        )}
      </div>
    );
  }
  return (
    <Card className="flex min-w-0 flex-col rounded-2xl dark:border-[#393b43] dark:bg-[#212329] dark:text-[#f2eff3]">
      <CardHeader className="pb-3">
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
            {menu}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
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
      <CardFooter className="mt-auto gap-2">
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
