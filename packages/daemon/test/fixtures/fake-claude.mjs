import { spawn } from "node:child_process";

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const say = (text) => emit({ type: "assistant", message: { content: [{ type: "text", text }] } });

let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  prompt += chunk;
});
process.stdin.on("end", () => {
  emit({ type: "system", subtype: "init", session_id: "fake-session", cwd: process.cwd(), model: "fake-model" });
  say(`prompt:${prompt}`);
  say(`args:${JSON.stringify(process.argv.slice(2))}`);

  if (prompt.includes("SPAWN_GRANDCHILD_AND_HANG")) {
    const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
    say(`grandchild:${grandchild.pid}`);
    setInterval(() => {}, 1000);
    return;
  }

  if (prompt.includes("EXIT_WITH_FAILURE")) {
    process.stderr.write("simulated failure");
    process.exit(3);
  }

  emit({ type: "result", subtype: "success", is_error: false, session_id: "fake-session", num_turns: 1, total_cost_usd: 0.01, result: "done" });
});
