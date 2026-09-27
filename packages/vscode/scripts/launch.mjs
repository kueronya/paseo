import path from "node:path";
import spawn from "cross-spawn";
const extensionPath = path.resolve(import.meta.dirname, "..");
const child = spawn(
  "code",
  ["--new-window", `--extensionDevelopmentPath=${extensionPath}`, ...process.argv.slice(2)],
  { stdio: "inherit", windowsHide: true },
);
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
