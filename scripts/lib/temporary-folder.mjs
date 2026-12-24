import { rm } from "node:fs/promises";

const WAIT_FOR_RUNNING_PROCESSES = { maxRetries: 10, retryDelay: 300 };

export async function deleteTemporaryFolder(path) {
  try {
    await rm(path, { recursive: true, force: true, ...WAIT_FOR_RUNNING_PROCESSES });
  } catch (error) {
    console.log(`Could not delete ${path}: ${error.message}`);
  }
}
