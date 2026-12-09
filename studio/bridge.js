// In-page agent bridge.
//
// Contract (docs/AGENT-INTERFACE.md §7):
//   • setters never throw; they return {ok, state} or {ok:false, error, state}
//   • subscribe() calls back once immediately, then only on genuine changes
//   • exactly one change event is emitted on mount
//   • the hidden #stpg-state element and getState() are the same object
//
// The bridge owns no product logic: it delegates to the host's actions.

export const STATE_ELEMENT_ID = "stpg-state";
export const READY_EVENT = "stpg:ready";
export const CHANGE_EVENT = "stpg:change";

export function createBridge({ getState, actions }) {
  const listeners = new Set();
  let lastJson = null;
  let ready = false;

  function writeDom(state) {
    const el = document.getElementById(STATE_ELEMENT_ID);
    if (!el) return;
    el.textContent = JSON.stringify(state);
    el.setAttribute("data-schema-version", String(state.schemaVersion || 1));
  }

  /** Publish the current state. No-op (and no event) when nothing changed. */
  function publish() {
    const state = getState();
    const json = JSON.stringify(state);
    writeDom(state);
    if (json === lastJson) return state;
    lastJson = json;

    if (!ready) {
      ready = true;
      document.body.setAttribute("data-agent-ready", "true");
      window.dispatchEvent(new CustomEvent(READY_EVENT, { detail: state }));
    }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: state }));
    for (const fn of [...listeners]) {
      try { fn(state); } catch (err) { console.error("[stpg] subscriber failed", err); }
    }
    return state;
  }

  function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    try { fn(getState()); } catch (err) { console.error("[stpg] subscriber failed", err); }
    return () => { listeners.delete(fn); };
  }

  const guard = (fn) => {
    try { return fn(); } catch (err) {
      return { ok: false, error: { code: "E_BAD_ARGS", message: String((err && err.message) || err) }, state: getState() };
    }
  };

  const bridge = {
    schemaVersion: 1,
    getState,
    subscribe,
    publish,

    setState(patch) {
      return guard(() => ({ ok: true, state: actions.setState(patch) }));
    },
    setClock(seconds) {
      return guard(() => { actions.setClock(seconds); return { ok: true, state: getState() }; });
    },
    step(deltaSeconds) {
      return guard(() => { actions.step(deltaSeconds); return { ok: true, state: getState() }; });
    },
    play() { return guard(() => { actions.play(); return { ok: true, state: getState() }; }); },
    pause() { return guard(() => { actions.pause(); return { ok: true, state: getState() }; }); },
    toggle() { return guard(() => { actions.toggle(); return { ok: true, state: getState() }; }); },
    reset() { return guard(() => { actions.reset(); return { ok: true, state: getState() }; }); },

    getDeeplink() { return getState().deeplink; },
    setDeeplink(url) {
      return guard(() => ({ ok: true, state: actions.setDeeplink(url) }));
    },

    call(tool, args) { return actions.call(tool, args); },
    getManifest() { return actions.manifest(); },
    tools() { return actions.manifest().tools.map((t) => t.name); },
  };

  return bridge;
}
