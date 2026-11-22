export function createElectronSpawnOptions({ env, colorEnv, expoDevUrl, devBuildLabel }) {
  return {
    // Electron must stay in the runner's process group. Paseo workspace scripts
    // own the terminal process group, so detaching Electron lets it survive a
    // service stop with broken stdout/stderr pipes and block the next launch.
    detached: false,
    // SW_HIDE also suppresses Electron's first BrowserWindow.show() on Windows.
    windowsHide: false,
    env: {
      ...env,
      ...colorEnv,
      EXPO_DEV_URL: expoDevUrl,
      ...(devBuildLabel ? { EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL: devBuildLabel } : {}),
    },
  };
}

export function createMetroSpawnOptions(platform) {
  // Windows detached children allocate a console even with windowsHide enabled.
  // The runner stops their tree by PID; only POSIX needs a separate process group.
  return { windowsHide: true, detached: platform !== "win32" };
}

export function resolveChildKillTarget(pid, detached) {
  return detached ? -pid : pid;
}

export function registerDevRunnerShutdownSignals({ signalSource, stop }) {
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
    signalSource.on(signal, () => stop("SIGTERM"));
  }
}
