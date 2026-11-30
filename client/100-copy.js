    /* ── copy ─────────────────────────────────────────────────────────────── */

    /* @build:dictionaries — generated from locale/src/<lang>/*.json by scripts/build.mjs */

    /**
     * Each store schedules on its own task: a cancelled timer chain belongs to
     * the transport. (The browser has one timer set per page; a test runner can
     * only fake the global timers, which is what the transport uses.)
     */
    const scheduleFor = (store) => store.schedule ??= {
      setTimeout: (handler, delay) => globalThis.setTimeout(handler, delay),
      clearTimeout: (handle) => globalThis.clearTimeout(handle),
    }


