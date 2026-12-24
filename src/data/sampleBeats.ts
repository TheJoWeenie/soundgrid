import { assetUrl } from '../assetUrl';

/** Pack id → studio-recorded 8-bar loopable MP3 under audio/sample-beats/ */
export const SAMPLE_BEAT_FILES: Record<string, string> = {
  'tezzus-rage-trap': 'rage_trap_underground.mp3',
  'pradabagshawty-plugg': 'plugg_melodic_trap.mp3',
  'baby-smoove-detroit': 'detroit_bounce_underground.mp3',
  'drake-toronto-late-night': 'late_night_rnb_toronto.mp3',
  'boombap-grimy-soul': 'boombap_grimy_soul.mp3',
  'uk-drill': 'uk_drill.mp3',
  'modern-country-acoustic': 'country_acoustic_modern.mp3',
  'outlaw-country-soul': 'country_outlaw_soul.mp3',
  'neosoul-modern-rnb': 'neosoul_modern_rnb.mp3',
  'indie-alt-rock': 'indie_alt_rock.mp3',
  'latin-reggaeton-urbano': 'latin_reggaeton.mp3',
  'afrobeats-amapiano': 'afrobeats_amapiano.mp3',
  'live-jazz-lofi-trio': 'jazz_lofi_trio.mp3',
  'live-funk-house': 'funk_house_live.mp3'
};

export function sampleBeatUrl(packId: string): string | null {
  const file = SAMPLE_BEAT_FILES[packId];
  return file ? assetUrl(`audio/sample-beats/${file}`) : null;
}
