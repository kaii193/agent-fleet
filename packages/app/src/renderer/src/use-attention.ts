import { useEffect, useRef } from "react";
import { announcementKeysOf, announcementsOf, GROUP_WINDOW_MS, planAnnouncements, readAnnouncedKeys, saveAnnouncedKeys, type Announcement, type AttentionItem } from "./attention";
import { drawTrayBadge } from "./tray-badge";

interface AttentionOptions {
  items: readonly AttentionItem[];
  settlingKeys: readonly string[];
  isKnown: boolean;
  areNotificationsOn: boolean;
  openItem: (item: AttentionItem) => void;
  openBoard: (items: readonly AttentionItem[]) => void;
  reportError: (error: unknown) => void;
}

interface ShownNotification {
  keys: string[];
  notification: Notification;
}

function signatureOf(items: readonly AttentionItem[], settlingKeys: readonly string[]): string {
  return JSON.stringify([items.map((item) => [announcementKeysOf(item), item.isCoveredByFixTask]), settlingKeys]);
}

function useAnnouncements(options: AttentionOptions): void {
  const { items, settlingKeys, isKnown, areNotificationsOn } = options;
  const announced = useRef(readAnnouncedKeys());
  const shown = useRef<ShownNotification[]>([]);
  const timer = useRef<number | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const signature = signatureOf(items, settlingKeys);

  const planLatest = () => planAnnouncements(latest.current.items, announced.current, latest.current.settlingKeys);

  const remember = (keys: string[]) => {
    announced.current = keys;
    saveAnnouncedKeys(keys);
    shown.current = shown.current.filter((entry) => entry.keys.some((key) => keys.includes(key)));
  };

  const stopWaiting = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const show = ({ title, body, items: announcedItems }: Announcement) => {
    const notification = new Notification(title, { body });
    const [onlyItem, ...others] = announcedItems;
    notification.onclick = () => {
      if (onlyItem && others.length === 0) latest.current.openItem(onlyItem);
      else latest.current.openBoard(announcedItems);
    };
    shown.current.push({ keys: announcedItems.map((item) => item.key), notification });
  };

  const announceWaiting = () => {
    timer.current = null;
    const { toAnnounce, announcedKeys } = planLatest();
    remember(announcedKeys);
    if (!("Notification" in window)) return;
    announcementsOf(toAnnounce).forEach(show);
  };

  useEffect(() => {
    if (!isKnown) return;
    const { toAnnounce, announcedKeys } = planLatest();
    if (!areNotificationsOn || toAnnounce.length === 0) {
      stopWaiting();
      remember(announcedKeys);
      return;
    }
    const alreadyAnnounced = new Set(announced.current);
    remember(announcedKeys.filter((key) => alreadyAnnounced.has(key)));
    timer.current ??= window.setTimeout(announceWaiting, GROUP_WINDOW_MS);
  }, [isKnown, areNotificationsOn, signature]);

  useEffect(() => stopWaiting, []);
}

export function useAttention(options: AttentionOptions): void {
  useAnnouncements(options);
  const { isKnown, reportError } = options;
  const count = options.items.length;

  useEffect(() => {
    if (!isKnown) return;
    let isCurrent = true;
    drawTrayBadge(count)
      .then((badge) => (isCurrent ? window.agentFleet.setAttention({ count, badge }) : undefined))
      .catch(reportError);
    return () => {
      isCurrent = false;
    };
  }, [isKnown, count, reportError]);
}
