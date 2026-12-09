const AUTH_SYNC_KEY = "slate:auth-changed";
const AUTH_SYNC_CHANNEL = "slate-auth";

function getBrowserWindow(): Window | undefined {
  const browser = (globalThis as unknown as { window?: Window }).window;
  return browser;
}

// Broadcast only that auth changed; each tab resolves the session from the server.
export function notifyAuthChanged() {
  const browserWindow = getBrowserWindow();
  if (!browserWindow) return;

  if ("BroadcastChannel" in browserWindow) {
    const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
    channel.postMessage({ type: "changed" });
    channel.close();
    return;
  }

  // The storage event is a fallback for browsers without BroadcastChannel.
  try {
    browserWindow.localStorage.setItem(AUTH_SYNC_KEY, `${Date.now()}-${Math.random()}`);
  } catch {
    // Auth still works when browser storage is unavailable.
  }
}

export function listenForAuthChanges(onChange: () => void) {
  const browserWindow = getBrowserWindow();
  if (!browserWindow) return () => {};

  if ("BroadcastChannel" in browserWindow) {
    const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
    channel.addEventListener("message", onChange);
    return () => channel.close();
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key === AUTH_SYNC_KEY) onChange();
  };
  browserWindow.addEventListener("storage", handleStorage);
  return () => browserWindow.removeEventListener("storage", handleStorage);
}
