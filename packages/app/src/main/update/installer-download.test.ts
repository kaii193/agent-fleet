import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadInstaller, verifyInstaller } from "./installer-download";
import type { Release } from "./releases";
import { UpdateCancelledError } from "./update-error";

const CONTENT = Buffer.from("not a real installer");
const SHA256 = createHash("sha256").update(CONTENT).digest("hex");
const NAME = "Agent-Fleet-Setup-1.0.0.exe";

let server: Server;
let respond: RequestListener;
let origin = "";
let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "agent-fleet-download-"));
  respond = (_request, response) => void response.end(CONTENT);
  server = createServer((request, response) => respond(request, response));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(directory, { recursive: true, force: true });
});

function download({ size = CONTENT.length, digest = `sha256:${SHA256}` as string | null, url = `${origin}/${NAME}`, signal = new AbortController().signal, stallTimeoutMs = 5_000 } = {}) {
  const release: Release = { version: "1.0.0", notes: "", assets: [{ name: NAME, size, digest, url }] };
  const source = { downloadUrlOf: () => `${origin}/${NAME}`, isDownloadAllowedFrom: (target: URL) => target.origin === origin };
  return downloadInstaller({ release, source, directory, signal, onProgress: () => undefined, stallTimeoutMs });
}

describe("downloadInstaller", () => {
  it("follows a redirect and keeps a file that matches its size and checksum", async () => {
    respond = (request, response) => {
      if (request.url === "/file") response.end(CONTENT);
      else response.writeHead(302, { location: "/file" }).end();
    };
    const installer = await download();
    expect(await readFile(installer.path)).toEqual(CONTENT);
    expect(await readdir(directory)).toEqual([NAME]);
  });

  it.each([
    ["the checksum differs", { digest: `sha256:${"0".repeat(64)}` }, "does not match the published checksum"],
    ["the file is longer than published", { size: 5 }, "has the wrong size"],
    ["the file is shorter than published", { size: 500 }, "has the wrong size"],
    ["there is no checksum", { digest: null }, "did not publish a checksum"],
    ["the published size is impossible", { size: 600 * 1024 * 1024 }, "cannot be right"],
    ["GitHub names another address", { url: "https://example.com/a.exe" }, "unexpected download address"],
  ])("refuses and leaves no file when %s", async (_name, options, reason) => {
    await expect(download(options)).rejects.toThrow(reason);
    expect(await readdir(directory)).toEqual([]);
  });

  it("refuses a redirect to another host", async () => {
    respond = (_request, response) => void response.writeHead(302, { location: "http://localhost:1/file" }).end();
    await expect(download()).rejects.toThrow("outside GitHub");
  });

  it("stops after too many redirects", async () => {
    respond = (_request, response) => void response.writeHead(302, { location: "/again" }).end();
    await expect(download()).rejects.toThrow("too many times");
  });

  it("deletes a download that is cut off", async () => {
    respond = (_request, response) => {
      response.writeHead(200, { "content-length": CONTENT.length });
      response.write(CONTENT.subarray(0, 5), () => response.destroy());
    };
    await expect(download()).rejects.toThrow("stopped before it finished");
    expect(await readdir(directory)).toEqual([]);
  });

  it("stops a download that sends nothing", async () => {
    respond = (_request, response) => void response.write(CONTENT.subarray(0, 5));
    await expect(download({ stallTimeoutMs: 100 })).rejects.toThrow("stopped before it finished");
    expect(await readdir(directory)).toEqual([]);
  });

  it("deletes the partial file when cancelled", async () => {
    const cancellation = new AbortController();
    respond = (_request, response) => void response.write(CONTENT.subarray(0, 5), () => cancellation.abort());
    await expect(download({ signal: cancellation.signal })).rejects.toThrow(UpdateCancelledError);
    expect(await readdir(directory)).toEqual([]);
  });
});

describe("verifyInstaller", () => {
  it("refuses and deletes a file that changed after the download", async () => {
    const installer = await download();
    await verifyInstaller(installer);
    await writeFile(installer.path, "something else 12345");
    await expect(verifyInstaller(installer)).rejects.toThrow("changed after it was checked");
    expect(await readdir(directory)).toEqual([]);
  });
});
