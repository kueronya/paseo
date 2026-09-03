const { spawn } = require("node:child_process");
const path = require("node:path");

const electronPath = require("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [path.join(__dirname, "main.js")], {
  env,
  stdio: "inherit",
});

child.on("error", (error) => {
  console.error("Failed to start the Electron capture harness", error);
  process.exitCode = 1;
});

child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
