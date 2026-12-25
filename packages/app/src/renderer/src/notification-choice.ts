import { readSavedText, saveItem } from "./view-memory";

type NotificationChoice = "on" | "off";

const NOTIFICATIONS_KEY = "agent-fleet.notifications";

function isNotificationChoice(value: string): value is NotificationChoice {
  return value === "on" || value === "off";
}

export function readNotificationChoice(): boolean {
  return readSavedText(NOTIFICATIONS_KEY, isNotificationChoice, "on") === "on";
}

export function saveNotificationChoice(areOn: boolean): void {
  const choice: NotificationChoice = areOn ? "on" : "off";
  saveItem(NOTIFICATIONS_KEY, choice);
}
