export type CoproducerChip = { label: string; q: string };

export type CoproducerResult = {
  reply: string;
  badge: string;
  chips?: CoproducerChip[];
  mutated: boolean;
  clarify?: boolean;
};

type Pack = {
  idx: string;
  id: string;
  name: string;
  cat: string;
  artists: string[];
  bpm: number;
  key: string;
  swing: number;
  human: number;
  pocket: number;
  triggers: string[];
  moods: string[];
  summary: string;
  bass: { slide?: boolean }[];
};

type DawApi = {
  state: any;
  packs: Pack[];
  loadPack: (idx: number, opts?: { force?: boolean; skipUndo?: boolean }) => void;
  renderAll: () => void;
  renderTransport: () => void;
  renderRack: () => void;
  switchView: (v: string) => void;
  syncAllMixerNodes: () => void;
  buildPlaylistFromPack: (pack: Pack) => any;
  clamp: (v: number, a: number, b: number) => number;
  NOTE_NAMES: string[];
  setDrumKit?: (kitId: string, opts?: { skipUndo?: boolean }) => void;
  setMelodicInstrument?: (role: 'bass' | 'chords' | 'melody', instId: string, opts?: { skipUndo?: boolean }) => void;
  applyStrip?: (mode: 'drums' | 'melody') => void;
  setLiveFeel?: (val: number, opts?: { skipUndo?: boolean }) => void;
  toggleStemMute?: (stem: string) => void;
};

const OPEN_ENDED = [
  'give me a beat', 'make a beat', 'something', 'i want a beat', 'cook something',
  'help me', 'what should i make', 'surprise me', 'any beat', 'a vibe'
];

function normalize(str: string): string {
  return ' ' + str.toLowerCase().replace(/[^a-z0-9*.'&\s-]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

function hasPhrase(norm: string, phrase: string): boolean {
  const p = phrase.toLowerCase().trim();
  if (!p) return false;
  if (p.includes(' ')) return norm.includes(p);
  return norm.includes(' ' + p + ' ') || norm.includes(' ' + p + ' type');
}

export function matchTypeBeat(prompt: string, packs: Pack[]): { idx: number; why: string } | null {
  const norm = normalize(prompt);
  let bestArtist = -1;
  let bestHits = 0;
  packs.forEach((p, idx) => {
    let hits = 0;
    (p.artists || []).forEach((a) => { if (hasPhrase(norm, a)) hits += 2; });
    if (hits > bestHits) { bestHits = hits; bestArtist = idx; }
  });
  if (bestArtist >= 0) return { idx: bestArtist, why: 'artist' };

  let bestTrig = -1;
  let bestLen = 0;
  packs.forEach((p, idx) => {
    (p.triggers || []).forEach((tr) => {
      if (hasPhrase(norm, tr) && tr.length > bestLen) {
        bestLen = tr.length;
        bestTrig = idx;
      }
    });
  });
  if (bestTrig >= 0) return { idx: bestTrig, why: 'subgenre' };

  let bestMood = -1;
  let bestScore = 0;
  packs.forEach((p, idx) => {
    let sc = 0;
    (p.moods || []).forEach((m) => { if (hasPhrase(norm, m) || norm.includes(m.toLowerCase())) sc++; });
    (p.triggers || []).forEach((t) => { if (norm.includes(t.toLowerCase())) sc += 0.25; });
    if (norm.includes('dark') && (p.moods || []).some(m => /dark|cold|menacing/.test(m))) sc += 1;
    if (norm.includes('bouncy') && (p.moods || []).some(m => /bouncy|groovy|energetic/.test(m))) sc += 1;
    if (norm.includes('late night') && p.id.includes('toronto')) sc += 2;
    if (sc > bestScore) { bestScore = sc; bestMood = idx; }
  });
  if (bestMood >= 0 && bestScore > 0) return { idx: bestMood, why: 'mood' };
  return null;
}

function isOpenEnded(q: string): boolean {
  const n = q.toLowerCase().trim();
  if (n.length < 18 && /^(beat|vibe|something|help|yo|hey|hi)\b/.test(n)) return true;
  return OPEN_ENDED.some((p) => n.includes(p)) && !matchLooksSpecific(n);
}

function matchLooksSpecific(n: string): boolean {
  return /(detroit|drake|toronto|rage|drill|plugg|boom|country|soul|r&b|rnb|jazz|funk|afro|reggaeton|indie|808|swing|bpm|hat|snare|mute|solo|slide|glide|human|lazy|dark|bouncy)/.test(n);
}

function describeCurrent(api: DawApi): string {
  const p = api.packs[api.state.packIdx];
  const slides = (p?.bass || []).filter((b) => b.slide).length;
  return `Right now I'm hearing ${p?.name || 'the current pack'} at ${api.state.bpm.toFixed(0)} BPM in ${api.state.key}: swing ${Math.round(api.state.swing)}%, humanize ${Math.round(api.state.human)} ms, pocket ${api.state.pocket > 0 ? '+' : ''}${Math.round(api.state.pocket)} ms, 808 drive ${api.state.mixer[6].fx.drive.toFixed(1)}${slides ? `, ${slides} glide${slides > 1 ? 's' : ''}` : ''}.`;
}

export function createCoproducer(api: DawApi) {
  let pendingClarify = false;

  function applyModifiers(low: string, numVal: number | null, notes: string[]): void {
    const pat = api.state.patterns[api.state.curPat];
    if (!pat) return;

    if (/\b(slower|slow it|laid.?back tempo)\b/.test(low) && numVal === null) {
      api.state.bpm = api.clamp(api.state.bpm - 6, 60, 210);
      notes.push(`tempo down to ${api.state.bpm.toFixed(0)} BPM`);
    }
    if (/\b(faster|speed it|quicker)\b/.test(low) && numVal === null) {
      api.state.bpm = api.clamp(api.state.bpm + 6, 60, 210);
      notes.push(`tempo up to ${api.state.bpm.toFixed(0)} BPM`);
    }
    if (/\bbpm\b/.test(low) && numVal !== null) {
      api.state.bpm = api.clamp(numVal, 60, 210);
      notes.push(`locked ${api.state.bpm.toFixed(0)} BPM`);
    }
    if (/\b(more swing|bouncier|bounce|swing it)\b/.test(low) || (/\bswing\b/.test(low) && numVal !== null)) {
      api.state.swing = numVal !== null && /\bswing\b/.test(low) ? api.clamp(numVal, 0, 40) : api.clamp(api.state.swing + 4, 0, 40);
      notes.push(`swing ${Math.round(api.state.swing)}%`);
    }
    if (/\b(less swing|straight|no swing)\b/.test(low)) {
      api.state.swing = api.clamp(api.state.swing - 4, 0, 40);
      notes.push(`straightened swing to ${Math.round(api.state.swing)}%`);
    }
    if (/\b(human|organic|lazier|lazy|drunk|loose)\b/.test(low)) {
      api.state.human = api.clamp(api.state.human + (/\blazier|lazy|drunk\b/.test(low) ? 4 : 3), 0, 30);
      api.state.swing = api.clamp(api.state.swing + (/\blazier|lazy\b/.test(low) ? 3 : 1), 0, 40);
      notes.push(`humanize ${Math.round(api.state.human)} ms, swing ${Math.round(api.state.swing)}%`);
    }
    if (/\b(robotic|tight|quantized feel)\b/.test(low)) {
      api.state.human = 1;
      notes.push('tight robotic timing');
    }
    if (/\b(lay back|laid back|behind the beat|late snare)\b/.test(low)) {
      api.state.pocket = api.clamp(api.state.pocket + 5, -25, 25);
      notes.push(`snare pocket +${Math.round(api.state.pocket)} ms`);
    }
    if (/\b(push|urgent|ahead)\b/.test(low)) {
      api.state.pocket = api.clamp(api.state.pocket - 4, -25, 25);
      notes.push(`pushed pocket ${Math.round(api.state.pocket)} ms`);
    }
    if (/\b(heavier 808|harder 808|808 heavier|more 808|distort(ed)? 808)\b/.test(low) || (/\b808\b/.test(low) && /\b(heavier|harder|distort)/.test(low))) {
      api.state.mixer[6].fx.satOn = true;
      api.state.mixer[6].fx.drive = api.clamp(api.state.mixer[6].fx.drive + 2, 0.5, 10);
      const bass = api.state.channels.find((c: any) => c.id === 'b808');
      if (bass) bass.vol = api.clamp(bass.vol + 0.08, 0, 1.2);
      notes.push(`808 drive ${api.state.mixer[6].fx.drive.toFixed(1)}`);
    }
    if (/\b(hat roll|hi-hat roll|32nd)\b/.test(low) && pat.steps?.hat) {
      [13, 21, 29].forEach((s) => {
        pat.steps.hat[s] = 0.85;
        pat.graph.hat.vel[s] = 0.85;
        pat.graph.hat.rep[s] = 4;
      });
      api.state.selCh = 'hat';
      api.state.geTab = 'rep';
      api.state.geOpen = true;
      notes.push('32nd hi-hat rolls on 14 / 22 / 30');
    }
    if (/\b808\b/.test(low) && /\b(slide|glide)\b/.test(low) && pat.notes?.b808) {
      const step = numVal !== null && numVal >= 1 && numVal <= 32 ? Math.round(numVal) - 1 : 14;
      const baseMidi = pat.notes.b808[0]?.midi || 38;
      pat.notes.b808.push({ step, dur: 2, midi: baseMidi, vel: 0.94, slide: true, slideToMidi: baseMidi + 12, slideMs: 120 });
      pat.steps.b808[step] = 0.94;
      api.state.prCh = 'b808';
      notes.push(`808 octave glide at step ${step + 1}`);
    }
  }

  function handle(raw: string): CoproducerResult {
    const q = raw.trim();
    const low = q.toLowerCase();
    const numMatch = low.match(/(-?\d+(?:\.\d+)?)/);
    const numVal = numMatch ? parseFloat(numMatch[1]) : null;
    const chipsDefault: CoproducerChip[] = [
      { label: 'dark underground 150', q: 'dark underground rage around 150 BPM' },
      { label: 'laid-back 90', q: 'laid-back boom bap around 90 BPM' },
      { label: 'late night Toronto', q: 'late night Toronto R&B with heavy 808 glides' },
      { label: 'Detroit bounce', q: 'dark and bouncy like Detroit' }
    ];

    if (!q) {
      return { reply: 'Tell me the pocket, artist, or tweak and I will lock it in.', badge: 'WAITING', mutated: false, chips: chipsDefault };
    }

    if (/\b(what('?s| is) (this|playing|loaded)|what are you hearing|describe)\b/.test(low)) {
      return { reply: describeCurrent(api), badge: 'SESSION READOUT', mutated: false };
    }

    if (isOpenEnded(low) && !pendingClarify) {
      pendingClarify = true;
      return {
        reply: "Want that more dark underground around 150 BPM or laid-back around 90? Tell me the pocket or reference artist and I'll lock it in.",
        badge: 'NEED THE POCKET',
        mutated: false,
        clarify: true,
        chips: chipsDefault
      };
    }
    pendingClarify = false;

    if (low.includes('piano roll')) {
      api.switchView('pianoroll');
      return { reply: 'Piano Roll is up — ghost notes and scale highlight are on so you can lock the 808 to the chords.', badge: 'VIEW → PIANO ROLL (F7)', mutated: false };
    }
    if (low.includes('mixer') || low.includes('fx rack')) {
      api.switchView('mixer');
      return { reply: 'Mixer is open. Inserts 01–08 and the 6-slot FX rack are ready.', badge: 'VIEW → MIXER (F9)', mutated: false };
    }
    if (low.includes('playlist') && !low.includes('hook') && !low.includes('arrangement')) {
      api.switchView('playlist');
      return { reply: 'Playlist is open. Switch transport to SONG to hear the 16-bar arrangement.', badge: 'VIEW → PLAYLIST (F5)', mutated: false };
    }

    if (low.includes('16-bar') || low.includes('arrangement') || low.includes('build hook') || low.includes('song mode')) {
      api.state.playlist = api.buildPlaylistFromPack(api.packs[api.state.packIdx]);
      api.state.playMode = 'song';
      api.switchView('playlist');
      api.renderAll();
      return { reply: 'Built a 16-bar Intro → Verse → Hook → Outro in the Playlist and flipped transport to SONG.', badge: 'PLAYLIST → 16-BAR HOOK · SONG MODE', mutated: true };
    }

    if (low.includes('mute ') || low.includes('solo ') || low.includes('unmute ')) {
      const isSolo = low.includes('solo ');
      const unmute = low.includes('unmute ');
      const targets = api.state.channels.filter((c: any) =>
        low.includes(c.id) || low.includes(c.name.toLowerCase()) || (low.includes('drums') && !c.pitched) || (low.includes('808') && c.id === 'b808') || (low.includes('hat') && (c.id === 'hat' || c.id === 'ohat'))
      );
      if (!targets.length) {
        return { reply: 'Which stem — kick, snare, clap, hat, 808, chords, melody, or the whole drum bus?', badge: 'NEED A CHANNEL', mutated: false, chips: [
          { label: 'mute 808', q: 'mute 808' }, { label: 'solo drums', q: 'solo drums' }, { label: 'mute melody', q: 'mute melody' }
        ] };
      }
      targets.forEach((c: any) => {
        if (isSolo) { c.solo = true; c.muted = false; }
        else if (unmute) { c.muted = false; }
        else { c.muted = true; }
      });
      api.renderRack();
      const verb = isSolo ? 'Soloed' : unmute ? 'Unmuted' : 'Muted';
      return { reply: `${verb} ${targets.map((t: any) => t.name).join(', ')}. The rest of the rack is still live.`, badge: `${verb.toUpperCase()} → ${targets.map((t: any) => t.name).join('/')}`, mutated: true };
    }

    const kitMap: [RegExp, string][] = [
      [/acoustic kit|acoustic drums|live kit/, 'acoustic-kit'],
      [/detroit punch|detroit kit/, 'detroit-punch'],
      [/underground rage|rage kit|rage drums/, 'underground-rage'],
      [/dusty boom|boom.?bap kit|boombap kit/, 'dusty-boombap'],
      [/plugg trap|plugg kit/, 'plugg-trap'],
      [/latin afro|afro perc|latin kit/, 'latin-afro-perc'],
      [/jazz trio|jazz kit/, 'jazz-trio']
    ];
    if (/\b(kit|drums?|swap|switch)\b/.test(low)) {
      const hit = kitMap.find(([re]) => re.test(low));
      if (hit && api.setDrumKit) {
        api.setDrumKit(hit[1], { skipUndo: true });
        return { reply: `Swapped the drum kit to ${hit[1].replace(/-/g, ' ')} mid-session. Playback stays running so you can hear the new pocket immediately.`, badge: 'KIT HOT-SWAP', mutated: true };
      }
    }

    if (/\b(rhodes|piano|steel|nylon|guitar|archtop|upright|808|bass)\b/.test(low) && /\b(switch|swap|change|keys|guitar|bass)\b/.test(low)) {
      let role: 'bass' | 'chords' | 'melody' = 'chords';
      let inst = '';
      if (/\brhodes\b/.test(low)) inst = 'rhodes-1977';
      else if (/\b(grand piano|piano)\b/.test(low)) inst = 'grand-piano';
      else if (/\bsteel\b/.test(low)) inst = 'steel-guitar';
      else if (/\bnylon\b/.test(low)) inst = 'nylon-guitar';
      else if (/\barchtop\b/.test(low)) inst = 'archtop-guitar';
      else if (/\bupright\b/.test(low)) { inst = 'upright-bass'; role = 'bass'; }
      else if (/\b(808|sub)\b/.test(low)) { inst = 'tr808-sub'; role = 'bass'; }
      else if (/\belectric bass\b/.test(low)) { inst = 'electric-bass-sustain'; role = 'bass'; }
      else if (/\bguitar\b/.test(low)) inst = 'electric-guitar-bright';
      if (/\bmelody|lead|hook\b/.test(low)) role = 'melody';
      if (/\bbass|808\b/.test(low) && inst) role = 'bass';
      if (inst && api.setMelodicInstrument) {
        api.setMelodicInstrument(role, inst, { skipUndo: true });
        if (role === 'chords' && /\bkeys\b/.test(low) === false && /\bguitar\b/.test(low)) {
          api.setMelodicInstrument('melody', inst, { skipUndo: true });
        }
        return { reply: `Swapped ${role} to ${inst.replace(/-/g, ' ')}. The Piano Roll notes stay put; only the recorded instrument changed.`, badge: 'INSTRUMENT SWAP', mutated: true };
      }
    }

    if (/\bstrip to drums\b|\bdrums only\b/.test(low) && api.applyStrip) {
      api.applyStrip('drums');
      return { reply: 'Stripped the session to drums. 808, chords, and melody are muted so you can lock the pocket.', badge: 'STRIP → DRUMS', mutated: true };
    }
    if (/\bstrip to melody\b|\bmelody only\b/.test(low) && api.applyStrip) {
      api.applyStrip('melody');
      return { reply: 'Stripped the session to the melody stem so the hook sits alone.', badge: 'STRIP → MELODY', mutated: true };
    }
    if (/\blive feel\b|\bmore feel\b|\bless feel\b/.test(low) && api.setLiveFeel) {
      const next = numVal !== null ? numVal : (/\bless feel\b/.test(low) ? 28 : 78);
      api.setLiveFeel(next, { skipUndo: true });
      return { reply: `Live Feel is at ${Math.round(next)}%. Velocity variance, micro-timing, and round-robins follow that dial.`, badge: 'LIVE FEEL', mutated: true };
    }

    const matched = matchTypeBeat(q, api.packs);
    const wantsNewBeat = /\b(type beat|load|give me|make|want|switch|play|something like|like)\b/.test(low) || !!matched;
    const notes: string[] = [];

    if (matched && wantsNewBeat) {
      api.loadPack(matched.idx, { force: true, skipUndo: true });
      const p = api.packs[matched.idx];
      applyModifiers(low, numVal, notes);
      api.syncAllMixerNodes();
      api.renderAll();
      const extra = notes.length ? ' Then I ' + notes.join(', ') + '.' : '';
      return {
        reply: `${p.summary}${extra} ${describeCurrent(api)} Flip STUDIO REF if you want the recorded loop, or stay in LIVE DAW and tear the stems apart.`,
        badge: `PACK → ${p.idx} ${p.name.toUpperCase()}`,
        mutated: true,
        chips: [
          { label: 'lazier drums', q: 'make the drums feel lazier and human' },
          { label: 'heavier 808', q: 'heavier 808' },
          { label: '808 glides', q: 'add 808 octave slide at step 15' }
        ]
      };
    }

    applyModifiers(low, numVal, notes);
    if (notes.length) {
      api.syncAllMixerNodes();
      api.renderAll();
      return {
        reply: `I ${notes.join(', ')}. ${describeCurrent(api)}`,
        badge: notes[0].toUpperCase(),
        mutated: true
      };
    }

    if (/\b(dark|bouncy|late night|vibe|mood|feel)\b/.test(low)) {
      return {
        reply: "I can hear a direction, but I need the pocket. Want dark underground around 150, Detroit bounce up near 192, or late-night Toronto around 80 with heavy 808 glides?",
        badge: 'NEED THE POCKET',
        mutated: false,
        clarify: true,
        chips: chipsDefault
      };
    }

    return {
      reply: `${describeCurrent(api)} Try an artist or city ("Drake", "Detroit", "UK Drill"), a groove tweak ("make the drums feel lazier and human"), or a stem move ("mute 808", "add 32nd hat rolls").`,
      badge: 'STILL LISTENING',
      mutated: false,
      chips: chipsDefault
    };
  }

  return { handle, describeCurrent: () => describeCurrent(api) };
}
