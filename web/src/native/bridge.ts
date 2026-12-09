import type { RelayTransportOptions } from "../protocol/relay-transport.ts";
import type { BrowserSessionOptions } from "../protocol/session.ts";
import type { ClientDevice } from "../protocol/types.ts";
import { OPL_LINK_VERSION } from "../version.ts";

export interface NativeCapabilities {
  phoneCapabilities?: boolean;
  appUpdate?: boolean;
  pushNotifications?: boolean;
  haptic?: boolean;
  shareFile?: boolean;
}

export interface NativeShellInfo {
  platform: Exclude<ClientDevice["platform"], "web">;
  version: string;
  deviceName: string;
  capabilities: NativeCapabilities;
}

export interface NativeBridgeHost {
  info?: NativeShellInfo;
  invoke(method: string, paramsJson?: string): Promise<string>;
}

interface NativeApiReply {
  status: number;
  body?: unknown;
  text?: string;
}

type NativeEventHandler = (payload: Record<string, unknown>) => void;

const eventListeners = new Map<string, Set<NativeEventHandler>>();
let shellInitialized = false;

declare global {
  interface Window {
    __OPL_LINK_NATIVE__?: NativeBridgeHost;
    __OPL_LINK_NATIVE_EMIT__?: (eventName: string, payloadJson: string) => void;
  }
}

export function getNativeBridge(): NativeBridgeHost | null {
  if (typeof globalThis === "undefined") return null;
  const candidate = (globalThis as { __OPL_LINK_NATIVE__?: unknown }).__OPL_LINK_NATIVE__;
  if (!candidate || typeof candidate !== "object") return null;
  const invoke = (candidate as { invoke?: unknown }).invoke;
  if (typeof invoke !== "function") return null;
  return candidate as NativeBridgeHost;
}

export function isNativeShell(): boolean {
  return getNativeBridge() !== null;
}

export function getNativeInfo(): NativeShellInfo | null {
  const bridge = getNativeBridge();
  if (!bridge?.info) return null;
  const { platform, version, deviceName, capabilities } = bridge.info;
  if (platform !== "ios" && platform !== "android") return null;
  return {
    platform,
    version: typeof version === "string" && version.trim() ? version.trim() : OPL_LINK_VERSION,
    deviceName: typeof deviceName === "string" && deviceName.trim()
      ? deviceName.trim()
      : platform === "ios" ? "OPL Link iOS" : "OPL Link Android",
    capabilities: capabilities ?? {},
  };
}

export function getNativePlatform(): ClientDevice["platform"] {
  return getNativeInfo()?.platform ?? "web";
}

export function getNativeCapabilities(): NativeCapabilities {
  return getNativeInfo()?.capabilities ?? {};
}

export function subscribeNativeEvent(eventName: string, handler: NativeEventHandler): () => void {
  let set = eventListeners.get(eventName);
  if (!set) {
    set = new Set();
    eventListeners.set(eventName, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
  };
}

export function dispatchNativeEvent(eventName: string, payloadJson: string): void {
  let payload: Record<string, unknown> = {};
  if (payloadJson) {
    try {
      const parsed = JSON.parse(payloadJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      payload = {};
    }
  }
  const set = eventListeners.get(eventName);
  if (!set) return;
  for (const handler of [...set]) {
    try {
      handler(payload);
    } catch {
      /* isolate event listener failures */
    }
  }
}

export function initNativeShell(): () => void {
  if (typeof globalThis !== "undefined") {
    (globalThis as { __OPL_LINK_NATIVE_EMIT__?: typeof dispatchNativeEvent }).__OPL_LINK_NATIVE_EMIT__ = dispatchNativeEvent;
  }
  const info = getNativeInfo();
  if (!info || typeof document === "undefined") return () => {};

  if (!shellInitialized) {
    shellInitialized = true;
    document.documentElement.classList.add("opl-native-shell", `opl-native-${info.platform}`);
  }

  const onDocumentClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor) return;
    const rawHref = anchor.getAttribute("href");
    if (!rawHref) return;
    if (anchor.target !== "_blank" && !/^https?:/i.test(rawHref)) return;
    let resolved: URL;
    try {
      resolved = new URL(anchor.href);
    } catch {
      return;
    }
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return;
    if (resolved.origin === window.location.origin) return;
    event.preventDefault();
    void openExternalUrl(resolved.href);
  };

  document.addEventListener("click", onDocumentClick);
  return () => {
    document.removeEventListener("click", onDocumentClick);
  };
}

async function invokeNative<T>(method: string, params?: unknown): Promise<T> {
  const bridge = getNativeBridge();
  if (!bridge) throw new Error("Native bridge is unavailable");
  const raw = await bridge.invoke(method, params === undefined ? undefined : JSON.stringify(params));
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function responseFromReply(reply: NativeApiReply): Response {
  const bodyStr = reply.text !== undefined
    ? reply.text
    : JSON.stringify(reply.body ?? {});
  return new Response(bodyStr, {
    status: reply.status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function createNativeSocketFactory(): NonNullable<RelayTransportOptions["socketFactory"]> {
  let nextSocketId = 1;

  return (url: string, protocols: string[]) => {
    const id = `ws-${nextSocketId++}`;
    let readyState = 0; // CONNECTING
    const listeners = new Map<string, Set<(event: unknown) => void>>();

    const emitLocal = (type: string, event: unknown) => {
      const set = listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        try {
          fn(event);
        } catch {
          /* ignore listener error */
        }
      }
    };

    const unsubs = [
      subscribeNativeEvent("ws:open", payload => {
        if (payload.id !== id) return;
        readyState = 1;
        emitLocal("open", {});
      }),
      subscribeNativeEvent("ws:message", payload => {
        if (payload.id !== id) return;
        const data = payload.kind === "binary" && typeof payload.data === "string"
          ? base64ToArrayBuffer(payload.data)
          : String(payload.data ?? "");
        emitLocal("message", { data });
      }),
      subscribeNativeEvent("ws:error", payload => {
        if (payload.id !== id) return;
        emitLocal("error", {});
      }),
      subscribeNativeEvent("ws:close", payload => {
        if (payload.id !== id) return;
        readyState = 3;
        cleanup();
        emitLocal("close", {
          code: typeof payload.code === "number" ? payload.code : 1000,
          reason: typeof payload.reason === "string" ? payload.reason : "",
        });
      }),
    ];

    const cleanup = () => {
      for (const unsub of unsubs) unsub();
    };

    void invokeNative("wsOpen", { id, url, protocols }).catch(() => {
      if (readyState !== 3) {
        readyState = 3;
        cleanup();
        emitLocal("error", {});
        emitLocal("close", { code: 1006, reason: "ws_open_failed" });
      }
    });

    return {
      get readyState() { return readyState; },
      get bufferedAmount() { return 0; },
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (typeof listener !== "function") return;
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener as (event: unknown) => void);
      },
      send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
        if (readyState !== 1) return;
        if (typeof data === "string") {
          void invokeNative("wsSend", { id, kind: "text", data }).catch(() => {});
          return;
        }
        const bytes = data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : null;
        if (!bytes) return;
        void invokeNative("wsSend", { id, kind: "binary", data: bytesToBase64(bytes) }).catch(() => {});
      },
      close(code?: number, reason?: string) {
        if (readyState === 3) return;
        readyState = 3;
        cleanup();
        void invokeNative("wsClose", { id, code: code ?? 1000, reason: reason ?? "" }).catch(() => {});
      },
    };
  };
}

export function createNativeSessionOptions(): BrowserSessionOptions {
  const info = getNativeInfo();
  if (!info) return {};

  const apiFetch: typeof fetch = async (input, init) => {
    const path = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.pathname + input.search
        : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string" && init.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const reply = await invokeNative<NativeApiReply>("apiRequest", { path, method, body });
    return responseFromReply(reply);
  };

  const relayFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key] = value;
      });
    }
    const body = typeof init?.body === "string" ? init.body : undefined;
    const reply = await invokeNative<NativeApiReply>("relayFetch", { url, method, headers, body });
    return responseFromReply(reply);
  };

  return {
    platform: info.platform,
    clientVersion: info.version,
    deviceName: info.deviceName,
    allowWebRTC: true,
    skipPagehideRevocation: true,
    fetchImplementation: apiFetch,
    relayFetchImplementation: relayFetch,
    socketFactory: createNativeSocketFactory(),
  };
}

export async function startNativeOidcLogin(): Promise<{ status: "signed_in"; email: string } | { status: "error"; code: string }> {
  return invokeNative<{ status: "signed_in"; email: string } | { status: "error"; code: string }>("startOidcLogin");
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isNativeShell()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invokeNative("openExternalUrl", { url });
}

export async function triggerHaptic(kind: "light" | "medium" | "success" | "warning" = "light"): Promise<void> {
  const caps = getNativeCapabilities();
  if (!isNativeShell() || caps.haptic === false) return;
  await invokeNative("haptic", { kind }).catch(() => {});
}

export interface AppUpdateCheckResult {
  supported: boolean;
  status: string;
  message: string;
  latestVersion?: string;
  tag?: string;
}

export async function checkAppUpdate(options?: { install?: boolean }): Promise<AppUpdateCheckResult> {
  if (!isNativeShell()) return { supported: false, status: "unsupported", message: "" };
  return invokeNative("checkAppUpdate", options);
}

export async function openPhoneCapabilities(): Promise<void> {
  if (!isNativeShell()) return;
  await invokeNative("openPhoneCapabilities");
}

export async function registerPush(): Promise<void> {
  const caps = getNativeCapabilities();
  if (!isNativeShell() || !caps.pushNotifications) return;
  await invokeNative("registerPush").catch(() => {});
}

export async function shareNativeFile(
  filename: string,
  bytes: Uint8Array,
  mimeType = "application/octet-stream",
): Promise<boolean> {
  if (!isNativeShell()) return false;
  await invokeNative("shareFile", {
    filename,
    mimeType,
    base64: bytesToBase64(bytes),
  });
  return true;
}
