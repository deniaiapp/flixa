import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { INVOKE_METHODS, PUSH_CHANNELS, invokeChannel, type AppApi } from "../shared/ipc";

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const invokers = Object.fromEntries(
  INVOKE_METHODS.map((method) => [
    method,
    (...args: unknown[]) => ipcRenderer.invoke(invokeChannel(method), ...args),
  ]),
);

const api: AppApi = {
  ...(invokers as unknown as Omit<
    AppApi,
    | "onThreadEvent"
    | "onThreadsChanged"
    | "onFlixaLogin"
    | "onProvidersChanged"
    | "onSettingsChanged"
    | "onTerminalEvent"
    | "onRemoteChanged"
    | "onUpdatesChanged"
    | "onResync"
    | "remote"
  >),
  onThreadEvent: (listener) => subscribe(PUSH_CHANNELS.threadEvent, listener),
  onThreadsChanged: (listener) => subscribe(PUSH_CHANNELS.threadsChanged, () => listener()),
  onFlixaLogin: (listener) => subscribe(PUSH_CHANNELS.flixaLogin, listener),
  onProvidersChanged: (listener) => subscribe(PUSH_CHANNELS.providersChanged, () => listener()),
  onSettingsChanged: (listener) => subscribe(PUSH_CHANNELS.settingsChanged, () => listener()),
  onTerminalEvent: (listener) => subscribe(PUSH_CHANNELS.terminalEvent, listener),
  onRemoteChanged: (listener) => subscribe(PUSH_CHANNELS.remoteChanged, () => listener()),
  onUpdatesChanged: (listener) => subscribe(PUSH_CHANNELS.updatesChanged, listener),
};

contextBridge.exposeInMainWorld("flixa", api);
