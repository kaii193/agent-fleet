export function executableCommand(executable: string): { file: string; prefix: string[] } {
  if (/\.(mjs|js)$/.test(executable)) return { file: process.execPath, prefix: [executable] };
  return { file: executable, prefix: [] };
}
