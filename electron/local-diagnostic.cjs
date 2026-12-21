function createLocalDiagnostic({ confirm, run }) {
  let running = false;
  return async () => {
    if (running) throw new Error("The local command test is already running.");
    running = true;
    try {
      if (!await confirm()) return false;
      await run();
      return true;
    } finally {
      running = false;
    }
  };
}

module.exports = { createLocalDiagnostic };
