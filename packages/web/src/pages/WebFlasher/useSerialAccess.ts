import { useCallback, useEffect, useRef, useState } from "react";

type State = "checking" | "unavailable" | "blocked" | "unknown" | "empty" | "ready";

function serialApi() {
  try {
    const serial = window.isSecureContext && navigator.serial;
    if (serial && typeof serial.getPorts === "function" && typeof serial.requestPort === "function")
      return serial;
  } catch {
    // Embedded browsers can deny access even to the navigator getter.
  }
}

export function useSerialAccess() {
  const api = serialApi();
  const [state, setState] = useState<State>(api ? "checking" : "unavailable");
  const [ports, setPorts] = useState<SerialPort[]>();
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const invalidate = useCallback(() => {
    clearTimeout(timer.current);
    return ++generation.current;
  }, []);

  const check = useCallback(async () => {
    if (!api) return;
    const current = invalidate();
    timer.current = setTimeout(() => {
      if (current === generation.current) setState("unknown");
    }, 4000);
    try {
      const connected = (await api.getPorts()).filter((port) => port.connected !== false);
      if (current !== generation.current) return;
      setPorts(connected);
      setState(connected.length ? "ready" : "empty");
    } catch (error) {
      if (current !== generation.current) return;
      const denied =
        error instanceof DOMException && ["SecurityError", "NotAllowedError"].includes(error.name);
      setState(denied ? "blocked" : "unknown");
    } finally {
      if (current === generation.current) clearTimeout(timer.current);
    }
  }, [api, invalidate]);

  useEffect(() => {
    if (!api) return;
    void check();
    api.addEventListener?.("connect", check);
    api.addEventListener?.("disconnect", check);
    window.addEventListener("focus", check);
    return () => {
      invalidate();
      api.removeEventListener?.("connect", check);
      api.removeEventListener?.("disconnect", check);
      window.removeEventListener("focus", check);
    };
  }, [api, check, invalidate]);

  // A grant can finish after a focus event started an older enumeration.
  // Never let that stale list replace the user's selection.
  async function request() {
    if (!api) throw Error("Web Serial");
    try {
      const port = await api.requestPort();
      invalidate();
      setPorts([port]);
      setState("ready");
      return port;
    } catch (error) {
      if (error instanceof DOMException && error.name === "SecurityError") {
        invalidate();
        setState("blocked");
      }
      throw error;
    }
  }
  return { state, ports, request, retry: check };
}
