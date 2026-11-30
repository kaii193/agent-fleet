import { isDaemonListening, requestDaemon, resolvePipePath } from "./lib/daemon-client.mjs";

const STOP_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 200;

const pipePath = resolvePipePath();

if (!(await isDaemonListening(pipePath))) {
  console.log(`No agent-fleet daemon is listening on ${pipePath}`);
  process.exit(0);
}

await requestDaemon(pipePath, "shutdown");
const deadline = Date.now() + STOP_TIMEOUT_MS;
while (Date.now() < deadline) {
  if (!(await isDaemonListening(pipePath))) {
    console.log(`Stopped the agent-fleet daemon on ${pipePath}`);
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
}

console.error(`The daemon on ${pipePath} acknowledged shutdown but is still listening after ${STOP_TIMEOUT_MS} ms`);
process.exit(1);
