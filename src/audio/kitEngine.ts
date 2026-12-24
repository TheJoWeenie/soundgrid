/** Studio sample kit engine — decoded AudioBuffers from sounds/web-manifest.json */
import { assetUrl } from '../assetUrl';

export type KitManifest = {
  drumKits: Record<string, DrumKit>;
  instruments: Record<string, Instrument>;
  packKitDefaults: Record<string, PackKitDefault>;
  samples: {
    path: string;
    category?: string;
    subcategory?: string;
    durationSec?: number;
    instrument?: string;
  }[];
  attribution: { credit: string; license: string; required?: boolean }[];
  suggestedCreditsLine?: string;
};

type DrumKit = {
  name: string;
  lanes: Record<string, DrumLane>;
};

type DrumLane = {
  roundRobins?: string[];
  velocityLayers?: { soft?: string[]; med?: string[]; hard?: string[] };
  defaultPath?: string;
};

type Zone = {
  midi: number;
  path: string;
  velocityLayer?: string;
  detectedMidi?: number;
  tone?: string;
  decay?: string;
  articulation?: string;
};

type Instrument = {
  name: string;
  zones: Zone[];
  velocityLayers?: string[];
};

export type PackKitDefault = {
  drumKit: string;
  bassInstrument: string;
  chordInstrument: string;
  melodyInstrument: string;
  bassVariant?: string;
  chordVariant?: string;
  melodyVariant?: string;
  laneDefaults?: Record<string, { paths: string[] }>;
};

export type VoiceRequest = {
  time: number;
  chId: string;
  vel: number;
  midi?: number;
  durSec?: number;
  slide?: boolean;
  slideToMidi?: number;
  slideMs?: number;
  pitchCents?: number;
  drumKit: string;
  bassInst: string;
  chordInst: string;
  melodyInst: string;
  liveFeel: number;
};

export type PlayedVoice = {
  stop: (when: number) => void;
  endT: number;
  path: string;
};

const LANE_FOR_CHANNEL: Record<string, string> = {
  kick: 'kick',
  snare: 'snare',
  clap: 'clap',
  hat: 'hat',
  ohat: 'openHat',
  perc: 'perc'
};

let manifest: KitManifest | null = null;
let manifestPromise: Promise<KitManifest> | null = null;
const buffers = new Map<string, AudioBuffer>();
const pending = new Map<string, Promise<AudioBuffer | null>>();
const onsets = new Map<string, number>();
const lastPick = new Map<string, string>();
const failed = new Set<string>();

export function getManifest(): KitManifest | null {
  return manifest;
}

export function kitList(): { id: string; name: string }[] {
  if (!manifest) return [];
  return Object.entries(manifest.drumKits).map(([id, kit]) => ({ id, name: kit.name }));
}

export function instrumentName(id: string): string {
  return manifest?.instruments[id]?.name || id;
}

export function packDefaults(packId: string): PackKitDefault | null {
  return manifest?.packKitDefaults[packId] || null;
}

export function decodedCount(): number {
  return buffers.size;
}

export function failedCount(): number {
  return failed.size;
}

export async function loadKitManifest(): Promise<KitManifest> {
  if (manifest) return manifest;
  if (!manifestPromise) {
    manifestPromise = fetch(assetUrl('sounds/web-manifest.json')).then(async (res) => {
      if (!res.ok) throw new Error('Could not load sounds/web-manifest.json');
      manifest = (await res.json()) as KitManifest;
      return manifest;
    });
  }
  return manifestPromise;
}

function soundUrl(path: string): string {
  return assetUrl('sounds/' + path.replace(/^\.\//, '').replace(/^\/+/, ''));
}

function onsetSeconds(buf: AudioBuffer): number {
  const data = buf.getChannelData(0);
  const limit = Math.min(data.length, Math.floor(buf.sampleRate * 0.08));
  for (let i = 0; i < limit; i++) {
    if (Math.abs(data[i]) > 0.001) return Math.max(0, i / buf.sampleRate - 0.001);
  }
  return 0;
}

export async function decodePath(ctx: BaseAudioContext, path: string): Promise<AudioBuffer | null> {
  if (buffers.has(path)) return buffers.get(path)!;
  if (failed.has(path)) return null;
  const existing = pending.get(path);
  if (existing) return existing;
  const job = (async () => {
    try {
      const res = await fetch(soundUrl(path));
      if (!res.ok) throw new Error('404 ' + path);
      const raw = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      buffers.set(path, decoded);
      onsets.set(path, onsetSeconds(decoded));
      return decoded;
    } catch {
      failed.add(path);
      return null;
    } finally {
      pending.delete(path);
    }
  })();
  pending.set(path, job);
  return job;
}

function lanePaths(lane: DrumLane | undefined): string[] {
  if (!lane) return [];
  const out = new Set<string>();
  (lane.roundRobins || []).forEach((p) => out.add(p));
  (['soft', 'med', 'hard'] as const).forEach((layer) => {
    (lane.velocityLayers?.[layer] || []).forEach((p) => out.add(p));
  });
  if (lane.defaultPath) out.add(lane.defaultPath);
  return [...out];
}

export function pathsForSession(packId: string, drumKit: string, bassInst: string, chordInst: string, melodyInst: string): string[] {
  if (!manifest) return [];
  const paths = new Set<string>();
  const kit = manifest.drumKits[drumKit];
  if (kit) {
    ['kick', 'snare', 'clap', 'hat', 'openHat', 'perc', 'rim', 'shaker'].forEach((lane) => {
      lanePaths(kit.lanes[lane]).forEach((p) => paths.add(p));
    });
  }
  const defaults = manifest.packKitDefaults[packId];
  if (defaults?.laneDefaults) {
    Object.values(defaults.laneDefaults).forEach((lane) => (lane.paths || []).forEach((p) => paths.add(p)));
  }
  [bassInst, chordInst, melodyInst].forEach((id) => {
    manifest!.instruments[id]?.zones.forEach((z) => paths.add(z.path));
  });
  return [...paths];
}

export async function preloadSession(
  ctx: BaseAudioContext,
  packId: string,
  drumKit: string,
  bassInst: string,
  chordInst: string,
  melodyInst: string
): Promise<void> {
  await loadKitManifest();
  const paths = pathsForSession(packId, drumKit, bassInst, chordInst, melodyInst);
  const queue = paths.slice();
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const path = queue.shift();
      if (path) await decodePath(ctx, path);
    }
  });
  await Promise.all(workers);
}

function velLayer(vel: number, piano: boolean): string {
  if (vel < 0.4) return piano ? 'soft' : 'soft';
  if (vel < 0.75) return piano ? 'medium' : 'med';
  return 'hard';
}

function pickAvoiding(key: string, choices: string[]): string | null {
  if (!choices.length) return null;
  const prev = lastPick.get(key);
  const pool = choices.length > 1 && prev ? choices.filter((p) => p !== prev) : choices;
  const pick = pool[Math.floor(Math.random() * pool.length)] || choices[0];
  lastPick.set(key, pick);
  return pick;
}

function resolveLane(kitId: string, chId: string): { key: string; lane: DrumLane } | null {
  const kit = manifest?.drumKits[kitId];
  if (!kit) return null;
  const wanted = LANE_FOR_CHANNEL[chId] || 'perc';
  const order = wanted === 'clap'
    ? ['clap', 'snare', 'rim']
    : wanted === 'perc'
      ? ['perc', 'rim', 'shaker', 'hat']
      : wanted === 'openHat'
        ? ['openHat', 'hat']
        : [wanted, 'perc', 'snare'];
  for (const name of order) {
    if (kit.lanes[name]) return { key: kitId + ':' + name, lane: kit.lanes[name] };
  }
  return null;
}

function selectDrumPath(kitId: string, chId: string, vel: number): string | null {
  const resolved = resolveLane(kitId, chId);
  if (!resolved) return null;
  const layer = velLayer(vel, false);
  const layered = resolved.lane.velocityLayers?.[layer as 'soft' | 'med' | 'hard'];
  const choices = (layered && layered.length ? layered : resolved.lane.roundRobins) || [];
  if (choices.length) return pickAvoiding(resolved.key + ':' + layer, choices);
  return resolved.lane.defaultPath || null;
}

function selectZone(instId: string, midi: number, vel: number): Zone | null {
  const inst = manifest?.instruments[instId];
  if (!inst?.zones?.length) return null;
  if (instId === 'tr808-sub') {
    const tone = vel < 0.42 ? '00' : vel < 0.62 ? '25' : vel < 0.82 ? '50' : '75';
    const decay = 'long';
    return inst.zones.find((z) => z.tone === tone && z.decay === decay) || inst.zones[0];
  }
  let zones = inst.zones;
  if (inst.velocityLayers?.length) {
    const layer = velLayer(vel, true);
    const filtered = zones.filter((z) => z.velocityLayer === layer);
    if (filtered.length) zones = filtered;
  }
  let best = zones[0];
  let bestDist = Math.abs((best.midi ?? 60) - midi);
  for (const z of zones) {
    const d = Math.abs(z.midi - midi);
    if (d < bestDist) {
      best = z;
      bestDist = d;
    }
  }
  return best;
}

function rateFor(zone: Zone, targetMidi: number, pitchCents: number): number {
  const source = zone.detectedMidi ?? zone.midi ?? targetMidi;
  const semis = (targetMidi - source) + pitchCents / 100;
  return Math.pow(2, semis / 12);
}

function instrumentForChannel(req: VoiceRequest): string | null {
  if (req.chId === 'b808') return req.bassInst;
  if (req.chId === 'chords') return req.chordInst;
  if (req.chId === 'melody') return req.melodyInst;
  return null;
}

export function playStudioVoice(ctx: BaseAudioContext, dest: AudioNode, req: VoiceRequest): PlayedVoice | null {
  if (!manifest) return null;
  const pitched = req.chId === 'b808' || req.chId === 'chords' || req.chId === 'melody';
  let path: string | null = null;
  let zone: Zone | null = null;
  if (pitched) {
    const instId = instrumentForChannel(req);
    if (!instId) return null;
    zone = selectZone(instId, req.midi ?? (req.chId === 'b808' ? 31 : 60), req.vel);
    path = zone?.path || null;
  } else {
    path = selectDrumPath(req.drumKit, req.chId, req.vel);
  }
  if (!path) return null;
  const buf = buffers.get(path);
  if (!buf) {
    void decodePath(ctx, path);
    return null;
  }

  const t = req.time;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const gain = ctx.createGain();
  const feel = Math.max(0, Math.min(1, (req.liveFeel ?? 50) / 100));
  const velJitter = 1 + (Math.random() * 2 - 1) * 0.08 * feel;
  gain.gain.setValueAtTime(Math.max(0.04, req.vel * velJitter), t);

  const pitchCents = req.pitchCents || 0;
  if (zone && req.midi != null) {
    const rate = rateFor(zone, req.midi, pitchCents);
    src.playbackRate.setValueAtTime(rate, t);
    if (req.slide && req.slideToMidi) {
      const rate2 = rateFor(zone, req.slideToMidi, pitchCents);
      const dur = Math.max(0.14, req.durSec || 0.85);
      const sSec = Math.min(Math.max((req.slideMs || 110) / 1000, 0.04), Math.max(0.05, dur * 0.75));
      const slideStart = t + Math.min(0.06, dur * 0.25);
      src.playbackRate.setValueAtTime(rate, slideStart);
      src.playbackRate.exponentialRampToValueAtTime(Math.max(0.05, rate2), slideStart + sSec);
    }
  } else if (pitchCents) {
    src.detune.setValueAtTime(pitchCents, t);
  }

  src.connect(gain);
  gain.connect(dest);
  const offset = onsets.get(path) || 0;
  src.start(t, offset);

  const natural = Math.max(0.05, buf.duration - offset);
  let playDur = natural;
  if (pitched) {
    const noteDur = Math.max(0.08, req.durSec || (req.chId === 'b808' ? 0.85 : 0.45));
    playDur = Math.min(natural, noteDur + (req.chId === 'b808' ? 0.04 : 0.12));
    gain.gain.setValueAtTime(Math.max(0.04, req.vel * velJitter), t + Math.max(0.02, playDur - 0.05));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + playDur);
  }
  const endT = t + playDur + 0.02;
  try { src.stop(endT); } catch { /* noop */ }

  const stop = (when: number) => {
    try {
      gain.gain.cancelScheduledValues(when);
      gain.gain.setTargetAtTime(0.0001, when, 0.006);
      src.stop(when + 0.025);
    } catch { /* noop */ }
  };
  return { stop, endT, path };
}

export function publishKitDebug(): void {
  (window as Window & { __SOUNDGRID_KIT?: unknown }).__SOUNDGRID_KIT = {
    decoded: () => buffers.size,
    failed: () => [...failed],
    manifestLoaded: () => !!manifest,
    sampleCount: () => manifest?.samples.length || 0
  };
}
