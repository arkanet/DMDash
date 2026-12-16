import { Button } from "@components/UI/Button";
import { useDevice } from "@core/stores";
import { LocateFixed, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  clearRadio,
  gpsBlocker,
  needsClear,
  startPhoneGps,
  stopPhoneGps,
  usePhoneGps,
  validFix,
} from "./provider";

export function PhoneGpsStatus() {
  const { t } = useTranslation("config");
  const { session, status, last } = usePhoneGps();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!last) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [last]);
  if (!session) return null;
  const age = last ? Math.max(0, Math.floor((now - last.time) / 1000)) : 0;
  const stale = age > Math.max(90, session.interval * 2);
  return (
    <div className="text-sm break-words">
      <div className="flex items-center gap-1 font-medium">
        <Smartphone size={16} /> {t("phoneGps.title")}
      </div>
      <div role="status">
        {t(`phoneGps.${status}`)}
        {stale && " · " + t("phoneGps.stale")}
      </div>
      {last && (
        <span>
          ±{Math.ceil(last.accuracy)} m · {age} s
        </span>
      )}
    </div>
  );
}

export function PhoneGpsStop() {
  const { t } = useTranslation("config");
  const session = usePhoneGps((s) => s.session);
  if (!session) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 p-2">
      <PhoneGpsStatus />
      <Button variant="outline" onClick={() => stopPhoneGps()}>
        {t("phoneGps.stop")}
      </Button>
    </div>
  );
}

export function PhoneGps({
  fixed,
  fill,
}: {
  fixed: boolean;
  fill: (lat: number, lon: number) => void;
}) {
  const { t } = useTranslation("config");
  const device = useDevice();
  const node = device.myNodeNum;
  const { session, status, clearing, error, wakeFailed } = usePhoneGps();
  const [interval, setIntervalSeconds] = useState("30");
  const [accuracy, setAccuracy] = useState("50");
  const [highAccuracy, setHighAccuracy] = useState(true);
  const [awake, setAwake] = useState(false);
  const [locating, setLocating] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setLocating(false);
    setFailed(false);
    const controller = new AbortController();
    request.current = controller;
    return () => controller.abort();
  }, [node, fixed, device.connection]);

  function locate() {
    const signal = request.current?.signal;
    setLocating(true);
    setFailed(false);
    const fail = () => {
      if (signal?.aborted) return;
      setLocating(false);
      setFailed(true);
    };
    try {
      navigator.geolocation.getCurrentPosition(
        (fix) => {
          if (signal?.aborted) return;
          if (!validFix(fix, 50)) return fail();
          setLocating(false);
          fill(Number(fix.coords.latitude.toFixed(7)), Number(fix.coords.longitude.toFixed(7)));
        },
        fail,
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
      );
    } catch {
      fail();
    }
  }

  const supported = window.isSecureContext && !!navigator.geolocation?.watchPosition;
  const block = gpsBlocker(device);
  const pending = node && needsClear(node);
  const valid =
    Number.isInteger(+interval) &&
    +interval >= 10 &&
    +interval <= 3600 &&
    Number.isInteger(+accuracy) &&
    +accuracy >= 1 &&
    +accuracy <= 1000;
  const enabled = Array.from(device.channels.values()).filter(
    (channel) => channel.role && channel.settings?.moduleSettings?.positionPrecision,
  );
  return (
    <section className="mb-5 space-y-3 rounded-xl border border-slate-400/40 p-4 text-sm">
      {!session && <h4 className="font-semibold">{t("phoneGps.title")}</h4>}
      {session ? (
        <>
          <PhoneGpsStop />
          {wakeFailed && <p>{t("phoneGps.noWake")}</p>}
        </>
      ) : pending ? (
        <>
          <p role="status">{t(error === node ? "phoneGps.clearError" : "phoneGps.cleanup")}</p>
          {block && <p>{t(`phoneGps.${block}`)}</p>}
          <Button disabled={!!block || !!clearing} onClick={() => void clearRadio(device)}>
            {t("phoneGps.retry")}
          </Button>
        </>
      ) : !supported ? (
        <p>{t("phoneGps.unavailable")}</p>
      ) : fixed ? (
        <>
          <p>{t("phoneGps.fixedHint")}</p>
          <Button variant="outline" disabled={locating} onClick={locate}>
            <LocateFixed size={16} className="mr-2" />{" "}
            {t(locating ? "phoneGps.waiting" : "phoneGps.fill")}
          </Button>
          {failed && <p role="alert">{t("phoneGps.failed")}</p>}
        </>
      ) : (
        <>
          <p>{t("phoneGps.description")}</p>
          <p className="font-medium">
            {enabled.length
              ? t("phoneGps.channels", { list: enabled.map((c) => "CH" + c.index).join(", ") })
              : t("phoneGps.noChannels")}
          </p>
          <div className="flex flex-wrap gap-4">
            <label>
              {t("phoneGps.interval")}
              <input
                className="block rounded border bg-transparent p-2 w-28"
                type="number"
                min={10}
                max={3600}
                value={interval}
                onChange={(e) => setIntervalSeconds(e.target.value)}
              />
            </label>
            <label>
              {t("phoneGps.accuracy")}
              <input
                className="block rounded border bg-transparent p-2 w-28"
                type="number"
                min={1}
                max={1000}
                value={accuracy}
                onChange={(e) => setAccuracy(e.target.value)}
              />
            </label>
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={highAccuracy}
              onChange={(e) => setHighAccuracy(e.target.checked)}
            />
            {t("phoneGps.precise")}
          </label>
          {"wakeLock" in navigator && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={awake} onChange={(e) => setAwake(e.target.checked)} />
              {t("phoneGps.awake")}
            </label>
          )}
          {block && <p role="status">{t(`phoneGps.${block}`)}</p>}
          {status === "denied" && <p role="alert">{t("phoneGps.denied")}</p>}
          <Button
            disabled={!!block || !valid}
            onClick={() =>
              startPhoneGps(device, {
                interval: +interval,
                accuracy: +accuracy,
                highAccuracy,
                awake,
              })
            }
          >
            {t("phoneGps.start")}
          </Button>
        </>
      )}
    </section>
  );
}
