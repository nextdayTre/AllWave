// AudioEngine — the contract every synthesis backend implements.
//
// The point of the interface is that the *product* (studio, CLI, agent) never talks to a specific
// backend. Today there are two: the browser-native worklet engine (default) and, optionally, the
// native Fragment Audio Server. Both must satisfy this contract, and both must render the same
// samples for the same timeline, or "live == export" stops being true.

export class AudioEngine {
  static engineId = "abstract";
  static capabilities = { realtime: false, offline: false, native: false, methods: [] };

  constructor() {
    this._listeners = new Map();
  }

  // ---- events -------------------------------------------------------------------------------
  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(fn);
    return () => this._listeners.get(event).delete(fn);
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (set) for (const fn of [...set]) {
      try { fn(payload); } catch (err) { console.error(`[engine] ${event} listener failed`, err); }
    }
  }

  // ---- lifecycle ----------------------------------------------------------------------------
  /** Prepare the backend (context, module, device). Must be safe to call once. */
  async init(_options = {}) { throw new Error(`${this.constructor.engineId}: init() not implemented`); }

  /** Load a timeline. Replaces any previous one. */
  async prepare(_timeline, _options = {}) { throw new Error(`${this.constructor.engineId}: prepare() not implemented`); }

  play() {}
  pause() {}
  seek(_seconds) {}
  stop() {}
  dispose() {}

  // ---- state (read-only) --------------------------------------------------------------------
  get position() { return 0; }        // seconds
  get duration() { return 0; }        // seconds
  get state() { return "idle"; }      // idle | ready | playing | paused | error
  get analyser() { return null; }     // AnalyserNode or null
  get sampleRate() { return 0; }

  onStateChange(_fn) { return this.on("state", _fn); }
}

const REGISTRY = new Map();

export function registerEngine(id, ctor) {
  REGISTRY.set(id, ctor);
}

export function availableEngines() {
  return [...REGISTRY.keys()];
}

export async function createEngine(id, options = {}) {
  const Ctor = REGISTRY.get(id);
  if (!Ctor) throw new Error(`Unknown engine "${id}". Available: ${[...REGISTRY.keys()].join(", ") || "none"}`);
  const engine = new Ctor(options);
  await engine.init(options);
  return engine;
}

const REQUIRED = ["init", "prepare", "play", "pause", "seek", "stop", "dispose"];

/** Throws if a backend does not satisfy the contract. Useful for plugin-style engines. */
export function assertEngine(engine) {
  if (!engine) throw new Error("engine is null");
  for (const m of REQUIRED) {
    if (typeof engine[m] !== "function") throw new Error(`engine is missing ${m}()`);
  }
  for (const g of ["position", "duration", "state"]) {
    if (!(g in Object.getPrototypeOf(engine)) && !(g in engine)) throw new Error(`engine is missing ${g}`);
  }
  return true;
}
