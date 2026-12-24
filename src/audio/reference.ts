import { sampleBeatUrl } from '../data/sampleBeats';

type RefNodes = {
  ctx: AudioContext;
  dest: AudioNode;
};

const buffers = new Map<string, AudioBuffer>();
let source: AudioBufferSourceNode | null = null;
let gain: GainNode | null = null;
let playingId: string | null = null;

export function isReferencePlaying(): boolean {
  return !!source;
}

export function currentReferenceId(): string | null {
  return playingId;
}

export async function decodeSampleBeat(ctx: AudioContext, packId: string): Promise<AudioBuffer | null> {
  if (buffers.has(packId)) return buffers.get(packId)!;
  const url = sampleBeatUrl(packId);
  if (!url) return null;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Missing studio beat ' + url);
  const raw = await res.arrayBuffer();
  const decoded = await ctx.decodeAudioData(raw.slice(0));
  buffers.set(packId, decoded);
  return decoded;
}

export function stopReference(): void {
  if (source) {
    try { source.stop(); } catch { /* already stopped */ }
    try { source.disconnect(); } catch { /* noop */ }
    source = null;
  }
  if (gain) {
    try { gain.disconnect(); } catch { /* noop */ }
    gain = null;
  }
  playingId = null;
}

export async function playReference(nodes: RefNodes, packId: string, volume = 0.92): Promise<boolean> {
  stopReference();
  const buffer = await decodeSampleBeat(nodes.ctx, packId);
  if (!buffer) return false;
  gain = nodes.ctx.createGain();
  gain.gain.value = volume;
  source = nodes.ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(gain);
  gain.connect(nodes.dest);
  source.start();
  playingId = packId;
  source.onended = () => {
    if (playingId === packId) {
      source = null;
      playingId = null;
    }
  };
  return true;
}

export async function preloadSampleBeats(ctx: AudioContext, packIds: string[]): Promise<void> {
  await Promise.all(packIds.map(id => decodeSampleBeat(ctx, id).catch(() => null)));
}
