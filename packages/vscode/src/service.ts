import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import spawn from "cross-spawn";
import { z } from "zod";
import { ExtensionError } from "./messages";

export interface ServiceOptions {
  command: string;
  args: string[];
  home: string;
}

export function normalizeDaemonUrl(input: string): string {
  const url = new URL(input);
  if (url.protocol !== "ws:" && url.protocol !== "wss:")
    throw new ExtensionError(
      "INVALID_ENDPOINT",
      "Use a ws:// or wss:// daemon address ending in /ws.",
    );
  if (url.username || url.password || url.search || url.hash)
    throw new ExtensionError(
      "INVALID_ENDPOINT",
      "Use Set daemon password to store credentials separately from the address.",
    );
  if (url.pathname === "/") url.pathname = "/ws";
  return url.toString();
}

export function resolveCliCommand(command: string): string {
  if (command !== "paseo") return command;
  const candidates =
    process.platform === "win32"
      ? [
          path.join(
            process.env.LOCALAPPDATA ?? os.homedir(),
            "Programs",
            "Paseo",
            "resources",
            "bin",
            "paseo.cmd",
          ),
          path.join(
            process.env.ProgramFiles ?? "C:\\Program Files",
            "Paseo",
            "resources",
            "bin",
            "paseo.cmd",
          ),
        ]
      : ["/Applications/Paseo.app/Contents/Resources/bin/paseo", "/opt/Paseo/resources/bin/paseo"];
  return candidates.find((candidate) => existsSync(candidate)) ?? command;
}

export async function startService(options: ServiceOptions): Promise<string> {
  const home = options.home || path.join(os.homedir(), ".paseo");
  const args = [...options.args, "daemon", "start", "--home", home, "--json", "--timeout", "60"];
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn(resolveCliCommand(options.command), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) =>
      reject(
        new ExtensionError(
          "CLI_START_FAILED",
          `Could not run the Paseo CLI: ${error.message}. Set paseo.cliCommand to its installed path.`,
        ),
      ),
    );
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else
        reject(
          new ExtensionError(
            "DAEMON_START_FAILED",
            stderr.trim() || stdout.trim() || `Paseo CLI exited with code ${code}.`,
          ),
        );
    });
  });
  const status = z.object({ listen: z.string().nullable() }).parse(JSON.parse(result));
  if (!status.listen)
    throw new ExtensionError(
      "DAEMON_NOT_READY",
      "The daemon has not published its address. Check Paseo's daemon log before retrying.",
    );
  if (
    status.listen.startsWith("/") ||
    status.listen.startsWith("\\\\") ||
    status.listen.includes("://")
  )
    throw new ExtensionError(
      "UNSUPPORTED_TRANSPORT",
      "This extension currently connects over WebSocket TCP. Configure a TCP listener on the daemon and set paseo.daemonUrl.",
    );
  const endpoint = status.listen
    .replace(/^0\.0\.0\.0:/, "127.0.0.1:")
    .replace(/^\[::\]:/, "[::1]:");
  return normalizeDaemonUrl(`ws://${endpoint}/ws`);
}
