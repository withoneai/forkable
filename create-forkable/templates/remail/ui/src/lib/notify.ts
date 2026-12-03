// Browser notifications for the two things allowed to reach you outside the
// app: the brief being ready, and urgent mail from a VIP. Permission is asked
// for only when the reader turns the switch on in Settings, never on load.
import { isMac } from "./utils";

export const notifySupported = (): boolean => typeof window !== "undefined" && "Notification" in window;
export const notifyAllowed = (): boolean => notifySupported() && Notification.permission === "granted";
export const notifyBlocked = (): boolean => notifySupported() && Notification.permission === "denied";

/** Asks the browser. True when the reader said yes (or already had). */
export async function askToNotify(): Promise<boolean> {
  if (!notifySupported()) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try { return (await Notification.requestPermission()) === "granted"; } catch { return false; }
}

/**
 * When Remail runs on this Mac, the server raises the desktop notification
 * itself, so the browser stays quiet and nothing shows twice. Anywhere else
 * the open tab is what tells you.
 */
export const browserShouldNotify = (local: boolean): boolean => !(local && isMac);

export function showNotification(title: string, body: string, onClick?: () => void): boolean {
  if (!notifyAllowed()) return false;
  try {
    const n = new Notification(title, { body, tag: `remail:${title}` });
    n.onclick = () => { window.focus(); onClick?.(); n.close(); };
    return true;
  } catch { return false; }
}
