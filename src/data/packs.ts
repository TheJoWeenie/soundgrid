import { assetUrl } from '../assetUrl';

export type DrumHit = {
  step: number;
  vel: number;
  ghost?: boolean;
  roll?: number[];
  pitch?: number;
};

export type BassNote = {
  step: number;
  dur: number;
  midi: number;
  note?: string;
  vel: number;
  slide?: boolean;
  slideToMidi?: number;
  slideMs?: number;
  roll?: number[];
};

export type ChordHit = {
  step: number;
  dur: number;
  name?: string;
  midiNotes: number[];
  vel: number;
  strumMs?: number;
};

export type MelodyNote = {
  step: number;
  dur: number;
  midi: number;
  note?: string;
  vel: number;
};

export type MixChan = {
  vol: number;
  pan: number;
  rev: number;
  del: number;
  drv: number;
};

export type TypeBeatPack = {
  idx: string;
  id: string;
  name: string;
  cat: string;
  artists: string[];
  bpm: number;
  key: string;
  scale: string;
  bars: number;
  swing: number;
  human: number;
  pocket: number;
  feel: string;
  triggers: string[];
  moods: string[];
  summary: string;
  tone: string;
  drive: number;
  drums: Record<string, DrumHit[]>;
  bass: BassNote[];
  chords: ChordHit[];
  melody: MelodyNote[];
  arr: {
    totalBars: number;
    loopPatternBars: number;
    sections: { section: string; startBar: number; endBar: number; tracks: string[] }[];
    notes?: string;
  };
  mix: Record<string, MixChan>;
};

type EnginePack = {
  id: string;
  name: string;
  category: string;
  artists: string[];
  bpm: number;
  key: string;
  scale: string;
  bars: number;
  swing: number;
  humanizeMs: number;
  pocketMs: { snare?: number };
  feel: string;
  aiTriggers: string[];
  moodTags: string[];
  aiSummary: string;
  instruments?: { bass?: string; chords?: string; melody?: string };
  drums: Record<string, DrumHit[]>;
  bass: BassNote[];
  chords: ChordHit[];
  melody: MelodyNote[];
  arrangement: TypeBeatPack['arr'];
  mixer: Record<string, { vol: number; pan: number; reverb?: number; delay?: number; drive?: number }>;
  v6Compat?: { drive?: number };
};

type EngineDoc = {
  packs: EnginePack[];
  aiMatcherRules?: { fallbackPackId?: string };
};

function toneFromPack(pack: EnginePack): string {
  const chords = (pack.instruments?.chords || '').toLowerCase();
  const melody = (pack.instruments?.melody || '').toLowerCase();
  if (chords.includes('supersaw') || chords.includes('stab')) return 'supersaw';
  if (chords.includes('guitar') || chords.includes('steel')) return 'guitar';
  if (chords.includes('piano') && !chords.includes('rhodes') && !chords.includes('epiano')) return 'piano';
  if (melody.includes('bell')) return 'epiano';
  return 'epiano';
}

function mapMix(pack: EnginePack): Record<string, MixChan> {
  const out: Record<string, MixChan> = {};
  for (const [key, val] of Object.entries(pack.mixer || {})) {
    out[key] = {
      vol: val.vol ?? 0.8,
      pan: val.pan ?? 0,
      rev: val.reverb ?? 0,
      del: val.delay ?? 0,
      drv: val.drive ?? 1
    };
  }
  return out;
}

export function normalizeEnginePacks(doc: EngineDoc): TypeBeatPack[] {
  return doc.packs.map((pack, i) => ({
    idx: String(i + 1).padStart(2, '0'),
    id: pack.id,
    name: pack.name,
    cat: pack.category,
    artists: pack.artists || [],
    bpm: pack.bpm,
    key: pack.key,
    scale: pack.scale,
    bars: pack.bars || 2,
    swing: pack.swing,
    human: pack.humanizeMs,
    pocket: pack.pocketMs?.snare ?? 0,
    feel: pack.feel,
    triggers: pack.aiTriggers || [],
    moods: pack.moodTags || [],
    summary: pack.aiSummary,
    tone: toneFromPack(pack),
    drive: pack.v6Compat?.drive ?? pack.mixer?.bass?.drive ?? 4,
    drums: pack.drums,
    bass: pack.bass,
    chords: pack.chords,
    melody: pack.melody,
    arr: pack.arrangement,
    mix: mapMix(pack)
  }));
}

export async function loadTypeBeatPacks(): Promise<TypeBeatPack[]> {
  const res = await fetch(assetUrl('data/type-beats-engine.json'));
  if (!res.ok) throw new Error('Could not load type-beats-engine.json');
  const doc = (await res.json()) as EngineDoc;
  return normalizeEnginePacks(doc);
}
