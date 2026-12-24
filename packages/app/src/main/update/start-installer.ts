import { spawn } from "node:child_process";
import { UpdateError } from "./update-error";

export const INSTALLER_ARGUMENTS = ["--updated", "/S", "--force-run", "/currentuser"] as const;

export function startInstaller(installerPath: string, installerScript: string | null): Promise<void> {
  const file = installerScript ? "node" : installerPath;
  const args = installerScript ? [installerScript, installerPath, ...INSTALLER_ARGUMENTS] : [...INSTALLER_ARGUMENTS];
  return new Promise((resolve, reject) => {
    const installer = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true });
    installer.once("error", (error) => reject(new UpdateError("The update was not installed: the installer could not be started.", { cause: error })));
    installer.once("spawn", () => {
      installer.unref();
      resolve();
    });
  });
}
