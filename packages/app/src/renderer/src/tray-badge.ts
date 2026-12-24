import iconUrl from "../../../build/icon.svg?inline";

const ICON_SIZE = 32;
const BADGE_CENTER = 20;
const BADGE_RADIUS = 12;
const MAX_SHOWN_COUNT = 99;
const BADGE_COLOR = "#e04f00";

function loadIcon(): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The app icon could not be drawn"));
    image.src = iconUrl;
  });
}

export async function drawTrayBadge(count: number): Promise<string | null> {
  if (count === 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const label = count > MAX_SHOWN_COUNT ? `${MAX_SHOWN_COUNT}+` : String(count);
  context.drawImage(await loadIcon(), 0, 0, ICON_SIZE, ICON_SIZE);
  context.fillStyle = BADGE_COLOR;
  context.beginPath();
  context.arc(BADGE_CENTER, BADGE_CENTER, BADGE_RADIUS, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#ffffff";
  context.font = `bold ${label.length > 2 ? 12 : label.length > 1 ? 16 : 20}px "Segoe UI", sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, BADGE_CENTER, BADGE_CENTER + 1);
  return canvas.toDataURL("image/png");
}
