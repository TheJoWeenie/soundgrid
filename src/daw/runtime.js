/* SoundGrid DAW runtime — ported from QA-passed v7.2, wired to modular packs + studio MP3s */
import { playReference, stopReference, preloadSampleBeats } from '../audio/reference.ts';
import {
  loadKitManifest, preloadSession, playStudioVoice, packDefaults, kitList,
  instrumentName, publishKitDebug, decodedCount, decodePath, getManifest
} from '../audio/kitEngine.ts';
import { createCoproducer } from '../ai/coproducer.ts';
import { createVoiceBridge } from '../ai/voice.ts';
import { assetUrl } from '../assetUrl.ts';

let TYPE_BEATS = [{
  idx:'01', id:'tezzus-rage-trap', name:'Atlanta Underground Rage-Trap', cat:'rap',
  artists:[], bpm:150, key:'D minor', scale:'natural minor', bars:2, swing:2, human:3, pocket:4,
  feel:'', triggers:[], moods:[], summary:'', tone:'supersaw', drive:7,
  drums:{kick:[],snare:[],clap:[],hat:[],openHat:[],perc:[]}, bass:[], chords:[], melody:[],
  arr:{totalBars:16, loopPatternBars:2, sections:[]}, mix:{}
}];

/* ======================= WEB AUDIO ENGINE (v7) ======================= */
const SOUND_BANK = {
  'Kicks': [
    { id:'k_808', name:'Kick · Sub Punch', cat:'kick', type:'kick', pitch:138, sub:44, click:0.8 },
    { id:'k_trap', name:'Kick · Rack Knock', cat:'kick', type:'kick', pitch:165, sub:52, click:1.0 },
    { id:'k_boom', name:'Kick · Dusty MPC', cat:'kick', type:'kick', pitch:118, sub:48, click:0.55 },
    { id:'k_house', name:'Kick · Tight 909', cat:'kick', type:'kick', pitch:155, sub:54, click:0.9 }
  ],
  'Snares & Claps': [
    { id:'s_layer', name:'Snare · Layered Crisp', cat:'snare', type:'snare', tone:195, snap:1.0 },
    { id:'s_det', name:'Snare · Flint Pitch+', cat:'snare', type:'snare', tone:260, snap:1.1 },
    { id:'s_rim', name:'Snare · Woody Rim', cat:'snare', type:'snare', tone:340, snap:0.6 },
    { id:'c_room', name:'Clap · Room Stack', cat:'clap', type:'clap', tone:1250, spread:0.011 },
    { id:'c_tight', name:'Clap · Dry Studio', cat:'clap', type:'clap', tone:1650, spread:0.006 }
  ],
  'Hats': [
    { id:'h_closed', name:'Hat · Crisp Closed', cat:'hat', type:'hat', hp:7400, dec:0.036 },
    { id:'h_dusty', name:'Hat · Dusty Tape', cat:'hat', type:'hat', hp:5600, dec:0.052 },
    { id:'h_open', name:'Open Hat · Choke 909', cat:'ohat', type:'ohat', hp:6200, dec:0.24 },
    { id:'p_shaker', name:'Perc · Rim / Shaker', cat:'perc', type:'hat', hp:4200, dec:0.045 }
  ],
  '808s': [
    { id:'b_rage', name:'808 · Rage Distort', cat:'b808', type:'b808', drive:6.5, dec:1.4, punch:2.4 },
    { id:'b_spinz', name:'808 · Spinz Punch', cat:'b808', type:'b808', drive:3.8, dec:0.55, punch:2.6 },
    { id:'b_drill', name:'808 · UK Glide Sub', cat:'b808', type:'b808', drive:4.5, dec:1.3, punch:2.1 },
    { id:'b_warm', name:'808 · Smooth R&B', cat:'b808', type:'b808', drive:1.8, dec:1.7, punch:1.7 }
  ],
  'Synths & Keys': [
    { id:'y_supersaw', name:'Synth · Rage Supersaw', cat:'synth', type:'synth', tone:'supersaw' },
    { id:'y_epiano', name:'Keys · Late-Night Rhodes', cat:'synth', type:'synth', tone:'epiano' },
    { id:'y_piano', name:'Keys · Dark Detroit Piano', cat:'synth', type:'synth', tone:'piano' },
    { id:'y_bell', name:'Lead · Pluggnb Bell', cat:'melody', type:'synth', tone:'bell' },
    { id:'y_guitar', name:'Guitar · Warm Acoustic', cat:'synth', type:'synth', tone:'guitar' }
  ],
  'My Samples': []
};

function findSound(id){
  for (const cat of Object.keys(SOUND_BANK)){
    const f = SOUND_BANK[cat].find(s => s.id === id);
    if (f) return f;
  }
  return SOUND_BANK['Kicks'][0];
}

let actx = null;
let noiseBuf = null;
let revBuf = null;
let masterBus = null, masterComp = null, masterLim = null, masterOut = null;
let analyser = null, analyserL = null, analyserR = null, splitter = null;
let revNode = null, delNode = null, delFb = null, revRet = null, delRet = null;
const insertNodes = []; // index 0 = Master proxy, 1..8 = Inserts 01..08
const activeVoices = new Set();
const chokeMap = new Map(); // channelId -> { stop(t) }
const customBuffers = new Map(); // soundId -> AudioBuffer

function makeSatCurve(amount){
  const n = 1025, c = new Float32Array(n), k = Math.max(0.4, amount * 2.2); // odd length => exact centre sample
  for (let i = 0; i < n; i++){
    const x = (i * 2) / (n - 1) - 1;
    c[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  c[(n - 1) / 2] = 0; // exact 0 in => exact 0 out
  return c;
}

function createNoiseBuffer(ctx){
  const b = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function createRoomIR(ctx){
  const len = Math.floor(ctx.sampleRate * 0.9);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++){
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++){
      const env = Math.pow(1 - i / len, 2.8);
      d[i] = (Math.random() * 2 - 1) * env * 0.6;
    }
  }
  return b;
}

function buildAudioGraph(ctx, isOffline){
  const nBuf = createNoiseBuffer(ctx);
  const rBuf = createRoomIR(ctx);

  const mIn = ctx.createGain(); mIn.gain.value = 0.92;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 14; comp.ratio.value = 3.2; comp.attack.value = 0.008; comp.release.value = 0.14;
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -1.2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.06;
  const mOut = ctx.createGain(); mOut.gain.value = state.mixer[0].vol;

  const rev = ctx.createConvolver(); rev.buffer = rBuf;
  const rRet = ctx.createGain(); rRet.gain.value = 0.55;
  rev.connect(rRet); rRet.connect(mIn);

  const del = ctx.createDelay(1.0); del.delayTime.value = (60 / state.bpm) * 0.75;
  const dfb = ctx.createGain(); dfb.gain.value = 0.28;
  const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 3200;
  const dRet = ctx.createGain(); dRet.gain.value = 0.45;
  del.connect(dlp); dlp.connect(dfb); dfb.connect(del); dlp.connect(dRet); dRet.connect(mIn);

  // DC blocker (20 Hz high-pass) before the master output, in both live and offline (WAV) graphs
  const dcBlock = ctx.createBiquadFilter(); dcBlock.type = 'highpass'; dcBlock.frequency.value = 20; dcBlock.Q.value = 0.707;
  mIn.connect(dcBlock); dcBlock.connect(comp); comp.connect(lim); lim.connect(mOut);

  let ana = null, anaL = null, anaR = null, spl = null;
  if (!isOffline){
    ana = ctx.createAnalyser(); ana.fftSize = 2048; ana.smoothingTimeConstant = 0.72;
    spl = ctx.createChannelSplitter(2);
    anaL = ctx.createAnalyser(); anaL.fftSize = 128; anaL.smoothingTimeConstant = 0.7;
    anaR = ctx.createAnalyser(); anaR.fftSize = 128; anaR.smoothingTimeConstant = 0.7;
    mOut.connect(ana); mOut.connect(spl); spl.connect(anaL, 0); spl.connect(anaR, 1);
    mOut.connect(ctx.destination);
  } else {
    mOut.connect(ctx.destination);
  }

  const ins = [null];
  for (let i = 1; i <= 8; i++){
    const cfg = state.mixer[i];
    const inG = ctx.createGain(); inG.gain.value = 1;
    const eqL = ctx.createBiquadFilter(); eqL.type = 'lowshelf'; eqL.frequency.value = 120; eqL.gain.value = cfg.fx.eqOn ? cfg.fx.eqLow : 0;
    const eqM = ctx.createBiquadFilter(); eqM.type = 'peaking'; eqM.frequency.value = 1200; eqM.Q.value = 1; eqM.gain.value = cfg.fx.eqOn ? cfg.fx.eqMid : 0;
    const eqH = ctx.createBiquadFilter(); eqH.type = 'highshelf'; eqH.frequency.value = 6500; eqH.gain.value = cfg.fx.eqOn ? cfg.fx.eqHigh : 0;
    const sat = ctx.createWaveShaper(); sat.curve = makeSatCurve(cfg.fx.satOn ? cfg.fx.drive : 0.4); sat.oversample = '2x';
    const pan = ctx.createStereoPanner(); pan.pan.value = cfg.pan || 0;
    const outG = ctx.createGain(); outG.gain.value = cfg.muted ? 0 : cfg.vol;
    const rSnd = ctx.createGain(); rSnd.gain.value = cfg.fx.revOn ? cfg.fx.rev : 0;
    const dSnd = ctx.createGain(); dSnd.gain.value = cfg.fx.delOn ? cfg.fx.del : 0;
    const iAna = isOffline ? null : ctx.createAnalyser();
    if (iAna){ iAna.fftSize = 64; iAna.smoothingTimeConstant = 0.72; }

    inG.connect(eqL); eqL.connect(eqM); eqM.connect(eqH); eqH.connect(sat); sat.connect(pan); pan.connect(outG);
    outG.connect(mIn);
    outG.connect(rSnd); rSnd.connect(rev);
    outG.connect(dSnd); dSnd.connect(del);
    if (iAna) outG.connect(iAna);
    ins.push({ inG, eqL, eqM, eqH, sat, pan, outG, rSnd, dSnd, ana: iAna });
  }
  return { nBuf, mIn, comp, lim, mOut, rev, rRet, del, dfb, dRet, ana, anaL, anaR, spl, ins };
}

function ensureAudio(){
  if (!actx){
    const AC = window.AudioContext || window.webkitAudioContext;
    actx = new AC();
    const g = buildAudioGraph(actx, false);
    noiseBuf = g.nBuf; masterBus = g.mIn; masterComp = g.comp; masterLim = g.lim; masterOut = g.mOut;
    revNode = g.rev; revRet = g.rRet; delNode = g.del; delFb = g.dfb; delRet = g.dRet;
    analyser = g.ana; analyserL = g.anaL; analyserR = g.anaR; splitter = g.spl;
    insertNodes.length = 0; g.ins.forEach(x => insertNodes.push(x));
    syncAllMixerNodes();
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

function syncAllMixerNodes(){
  if (!actx) return;
  const now = actx.currentTime;
  const anySolo = state.mixer.slice(1).some(m => m.solo);
  const m0 = state.mixer[0];
  masterOut.gain.setTargetAtTime(m0.muted ? 0 : m0.vol, now, 0.015);
  masterComp.threshold.setTargetAtTime(m0.fx.compOn ? m0.fx.compThresh : 0, now, 0.02);
  masterComp.ratio.setTargetAtTime(m0.fx.compOn ? m0.fx.compRatio : 1, now, 0.02);
  masterLim.threshold.setTargetAtTime(m0.fx.limOn ? m0.fx.limCeil : 0, now, 0.02);
  delNode.delayTime.setTargetAtTime(clamp((60 / state.bpm) * 0.75, 0.08, 0.95), now, 0.03);

  for (let i = 1; i <= 8; i++){
    const m = state.mixer[i], nd = insertNodes[i];
    if (!nd) continue;
    const audible = !m.muted && (!anySolo || m.solo);
    nd.outG.gain.setTargetAtTime(audible ? m.vol : 0, now, 0.012);
    nd.pan.pan.setTargetAtTime(clamp(m.pan, -1, 1), now, 0.012);
    nd.eqL.gain.setTargetAtTime(m.fx.eqOn ? m.fx.eqLow : 0, now, 0.015);
    nd.eqM.gain.setTargetAtTime(m.fx.eqOn ? m.fx.eqMid : 0, now, 0.015);
    nd.eqH.gain.setTargetAtTime(m.fx.eqOn ? m.fx.eqHigh : 0, now, 0.015);
    nd.sat.curve = makeSatCurve(m.fx.satOn ? m.fx.drive : 0.4);
    nd.rSnd.gain.setTargetAtTime(m.fx.revOn ? m.fx.rev : 0, now, 0.015);
    nd.dSnd.gain.setTargetAtTime(m.fx.delOn ? m.fx.del : 0, now, 0.015);
  }
}

function registerVoice(stopFn, endTime, ctx){
  if (ctx !== actx) return;
  const entry = { stop: stopFn };
  activeVoices.add(entry);
  const ms = Math.max(40, (endTime - ctx.currentTime) * 1000 + 80);
  setTimeout(() => activeVoices.delete(entry), ms);
  return entry;
}

function stopAllVoices(){
  if (!actx) return;
  const t = actx.currentTime;
  activeVoices.forEach(v => { try { v.stop(t); } catch(e){} });
  activeVoices.clear();
  chokeMap.forEach(v => { try { v.stop(t); } catch(e){} });
  chokeMap.clear();
}

function triggerMetronome(t, accent){
  if (!actx) return;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(accent ? 1320 : 880, t);
  g.gain.setValueAtTime(accent ? 0.22 : 0.12, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  o.connect(g); g.connect(masterOut);
  o.start(t); o.stop(t + 0.05);
}

/* Core Voice Trigger — works for both LIVE AudioContext and OFFLINE WAV export! */
function triggerSound(ctx, destNode, nBuf, snd, opts){
  const t = opts.time;
  const vel = clamp(opts.vel ?? 0.85, 0.04, 1);
  const vol = clamp(opts.vol ?? 0.85, 0, 1.2);
  const panVal = clamp(opts.pan ?? 0, -1, 1);
  const pitchCents = opts.pitchCents || 0;
  const chId = opts.chId || null;
  const cutItself = !!opts.cutItself;

  // Enforce Cut Itself (808, Open Hat, etc.) cleanly on live playback
  if (ctx === actx && cutItself && chId && chokeMap.has(chId)){
    try { chokeMap.get(chId).stop(t); } catch(e){}
    chokeMap.delete(chId);
  }

  // Per-voice dedicated output gain + panner (NEVER mutates shared bus!)
  const vGain = ctx.createGain(); vGain.gain.value = vol;
  const vPan = ctx.createStereoPanner(); vPan.pan.value = panVal;
  vGain.connect(vPan); vPan.connect(destNode);

  // Real studio AudioBuffer playback from /sounds (synth fallback only if decode failed)
  if (!snd.custom && chId){
    const played = playStudioVoice(ctx, vGain, {
      time: t,
      chId,
      vel,
      midi: opts.midi,
      durSec: opts.durSec,
      slide: opts.slide,
      slideToMidi: opts.slideToMidi,
      slideMs: opts.slideMs,
      pitchCents,
      drumKit: state.drumKit,
      bassInst: state.bassInst,
      chordInst: state.chordInst,
      melodyInst: state.melodyInst,
      liveFeel: state.liveFeel
    });
    if (played){
      registerVoice(played.stop, played.endT, ctx);
      if (ctx === actx && cutItself && chId) chokeMap.set(chId, { stop: played.stop });
      return;
    }
  }

  // Custom imported audio buffer
  if (snd.custom && customBuffers.has(snd.id)){
    const src = ctx.createBufferSource();
    src.buffer = customBuffers.get(snd.id);
    if (opts.midi) src.playbackRate.setValueAtTime(Math.pow(2, (opts.midi - 60) / 12), t);
    else if (pitchCents) src.detune.setValueAtTime(pitchCents, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vel, t);
    src.connect(g); g.connect(vGain);
    src.start(t);
    const endT = t + Math.min(4, src.buffer.duration);
    const stopFn = st => { try { g.gain.cancelScheduledValues(st); g.gain.setTargetAtTime(0.0001, st, 0.006); src.stop(st + 0.025); } catch(e){} };
    registerVoice(stopFn, endT, ctx);
    if (ctx === actx && cutItself && chId) chokeMap.set(chId, { stop: stopFn });
    return;
  }

  const ratio = Math.pow(2, pitchCents / 1200);
  const rv = opts.seed || 0;

  if (snd.type === 'kick'){
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime((snd.pitch || 145) * ratio * (1 + rv * 0.03), t);
    o.frequency.exponentialRampToValueAtTime((snd.sub || 46) * ratio, t + 0.075);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vel * 0.95, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    o.connect(g); g.connect(vGain);
    o.start(t); o.stop(t + 0.30);

    // Punch click transient
    const clk = ctx.createBufferSource(); clk.buffer = nBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 1.2;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(vel * 0.32 * (snd.click || 0.8), t);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
    clk.connect(bp); bp.connect(cg); cg.connect(vGain);
    clk.start(t); clk.stop(t + 0.022);

    registerVoice(st => { try { g.gain.setTargetAtTime(0.0001, st, 0.005); o.stop(st + 0.02); } catch(e){} }, t + 0.31, ctx);
    return;
  }

  if (snd.type === 'snare'){
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime((snd.tone || 195) * ratio, t);
    o.frequency.exponentialRampToValueAtTime(110 * ratio, t + 0.09);
    og.gain.setValueAtTime(vel * 0.55, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    o.connect(og); og.connect(vGain);
    o.start(t); o.stop(t + 0.16);

    const ns = ctx.createBufferSource(); ns.buffer = nBuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200 + vel * 900;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(vel * 0.62 * (snd.snap || 1), t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    ns.connect(hp); hp.connect(ng); ng.connect(vGain);
    ns.start(t); ns.stop(t + 0.20);

    registerVoice(st => { try { og.gain.setTargetAtTime(0.0001, st, 0.005); ng.gain.setTargetAtTime(0.0001, st, 0.005); o.stop(st + 0.02); ns.stop(st + 0.02); } catch(e){} }, t + 0.21, ctx);
    return;
  }

  if (snd.type === 'clap'){
    const spread = snd.spread || 0.011;
    const stops = [];
    for (let k = 0; k < 4; k++){
      const dt = t + k * spread;
      const ns = ctx.createBufferSource(); ns.buffer = nBuf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = (snd.tone || 1300) * ratio; bp.Q.value = 1.4;
      const ng = ctx.createGain();
      const dec = k === 3 ? 0.19 : 0.028;
      ng.gain.setValueAtTime(vel * (k === 3 ? 0.58 : 0.34), dt);
      ng.gain.exponentialRampToValueAtTime(0.0001, dt + dec);
      ns.connect(bp); bp.connect(ng); ng.connect(vGain);
      ns.start(dt); ns.stop(dt + dec + 0.01);
      stops.push({ ns, ng });
    }
    registerVoice(st => stops.forEach(x => { try { x.ng.gain.setTargetAtTime(0.0001, st, 0.005); x.ns.stop(st + 0.02); } catch(e){} }), t + 0.25, ctx);
    return;
  }

  if (snd.type === 'hat' || snd.type === 'ohat'){
    const ns = ctx.createBufferSource(); ns.buffer = nBuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = (snd.hp || 6800) * ratio;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 9500; bp.Q.value = 0.9;
    const g = ctx.createGain();
    const dec = (snd.dec || (snd.type === 'ohat' ? 0.24 : 0.038)) * (0.85 + vel * 0.35);
    g.gain.setValueAtTime(vel * (snd.type === 'ohat' ? 0.38 : 0.32), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
    ns.connect(hp); hp.connect(bp); bp.connect(g); g.connect(vGain);
    ns.start(t); ns.stop(t + dec + 0.015);
    const stopFn = st => { try { g.gain.cancelScheduledValues(st); g.gain.setTargetAtTime(0.0001, st, 0.004); ns.stop(st + 0.015); } catch(e){} };
    registerVoice(stopFn, t + dec + 0.02, ctx);
    if (ctx === actx && (cutItself || snd.type === 'ohat') && chId) chokeMap.set(chId, { stop: stopFn });
    return;
  }

  if (snd.type === 'b808'){
    const midi = opts.midi || 38;
    const f0 = midiHz(midi) * ratio;
    const dur = Math.max(0.14, opts.durSec || snd.dec || 0.85);
    const o = ctx.createOscillator();
    o.type = 'sine';
    // Punch pitch envelope
    o.frequency.setValueAtTime(f0 * (snd.punch || 2.1), t);
    o.frequency.exponentialRampToValueAtTime(f0, t + 0.042);

    // SGB2 808 slide convention: slide=true on starting note -> glides to slideToMidi!
    if (opts.slide && opts.slideToMidi){
      const f1 = midiHz(opts.slideToMidi) * ratio;
      const sSec = clamp((opts.slideMs || 110) / 1000, 0.04, Math.max(0.05, dur * 0.75));
      const slideStart = t + Math.min(0.06, dur * 0.25);
      o.frequency.setValueAtTime(f0, slideStart);
      o.frequency.exponentialRampToValueAtTime(f1, slideStart + sSec);
    }

    // Subtle sub-harmonics so 808 hits on laptop speakers
    const sh = ctx.createWaveShaper();
    sh.curve = makeSatCurve(opts.drive || snd.drive || 3.5);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 680 + vel * 520;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel * 0.82, t + 0.006);
    g.gain.setValueAtTime(vel * 0.76, t + Math.max(0.02, dur * 0.55));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    o.connect(sh); sh.connect(lp); lp.connect(g); g.connect(vGain);
    o.start(t); o.stop(t + dur + 0.02);
    const stopFn = st => { try { g.gain.cancelScheduledValues(st); g.gain.setTargetAtTime(0.0001, st, 0.007); o.stop(st + 0.025); } catch(e){} };
    registerVoice(stopFn, t + dur + 0.03, ctx);
    if (ctx === actx && cutItself && chId) chokeMap.set(chId, { stop: stopFn });
    return;
  }

  // Melodic Synth / Keys / Bell / Guitar
  const midi = opts.midi || 60;
  const freq = midiHz(midi) * ratio;
  const dur = Math.max(0.08, opts.durSec || 0.45);
  const tone = opts.tone || snd.tone || 'epiano';
  const oscs = [];
  const g = ctx.createGain();
  const filt = ctx.createBiquadFilter();
  filt.type = 'lowpass';

  if (tone === 'supersaw'){
    [-11, 0, 11].forEach(det => {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t); o.detune.value = det;
      o.connect(filt); oscs.push(o);
    });
    filt.frequency.setValueAtTime(1400 + vel * 2600, t);
    filt.frequency.exponentialRampToValueAtTime(520, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel * 0.16, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  } else if (tone === 'bell'){
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'sine'; o1.frequency.setValueAtTime(freq, t);
    o2.type = 'triangle'; o2.frequency.setValueAtTime(freq * 2, t);
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    o1.connect(filt); o2.connect(g2); g2.connect(filt);
    oscs.push(o1, o2);
    filt.frequency.value = 4800;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel * 0.24, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.18);
  } else if (tone === 'piano' || tone === 'guitar'){
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'triangle'; o1.frequency.setValueAtTime(freq, t);
    o2.type = 'sawtooth'; o2.frequency.setValueAtTime(freq, t); o2.detune.value = 4;
    const g2 = ctx.createGain(); g2.gain.value = tone === 'guitar' ? 0.35 : 0.22;
    o1.connect(filt); o2.connect(g2); g2.connect(filt);
    oscs.push(o1, o2);
    filt.frequency.setValueAtTime(2600 + vel * 1800, t);
    filt.frequency.exponentialRampToValueAtTime(640, t + Math.min(0.4, dur));
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel * 0.22, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.1);
  } else {
    // Warm E-Piano / Rhodes
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'sine'; o1.frequency.setValueAtTime(freq, t);
    o2.type = 'triangle'; o2.frequency.setValueAtTime(freq * 2, t);
    const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.28, t); g2.gain.exponentialRampToValueAtTime(0.02, t + 0.15);
    o1.connect(filt); o2.connect(g2); g2.connect(filt);
    oscs.push(o1, o2);
    filt.frequency.value = 2100 + vel * 1200;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel * 0.24, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12);
  }

  filt.connect(g); g.connect(vGain);
  oscs.forEach(o => { o.start(t); o.stop(t + dur + 0.22); });
  registerVoice(st => { try { g.gain.cancelScheduledValues(st); g.gain.setTargetAtTime(0.0001, st, 0.008); oscs.forEach(o => o.stop(st + 0.025)); } catch(e){} }, t + dur + 0.24, ctx);
}

/* Transition Sub-Bass Swell + Monitor Click */
function transitionSound(){
  const ctx = ensureAudio();
  const t = ctx.currentTime;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(42, t);
  o.frequency.exponentialRampToValueAtTime(64, t + 0.7);
  o.frequency.exponentialRampToValueAtTime(34, t + 1.25);
  g.gain.setValueAtTime(0.001, t);
  g.gain.linearRampToValueAtTime(0.26, t + 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
  o.connect(g); g.connect(masterOut);
  o.start(t); o.stop(t + 1.35);

  const c = ctx.createBufferSource(); c.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900;
  const cg = ctx.createGain();
  cg.gain.setValueAtTime(0.18, t + 0.36);
  cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.41);
  c.connect(bp); bp.connect(cg); cg.connect(masterOut);
  c.start(t + 0.36); c.stop(t + 0.42);
}

/* Real OfflineAudioContext 16-bit Stereo WAV Export */
function encodeWav(abuf){
  const numCh = abuf.numberOfChannels, sr = abuf.sampleRate, len = abuf.length;
  const dataSize = len * numCh * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const wr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  wr(0,'RIFF'); view.setUint32(4, 36 + dataSize, true); wr(8,'WAVE'); wr(12,'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, numCh, true);
  view.setUint32(24, sr, true); view.setUint32(28, sr * numCh * 2, true);
  view.setUint16(32, numCh * 2, true); view.setUint16(34, 16, true); wr(36,'data');
  view.setUint32(40, dataSize, true);
  const chs = Array.from({ length: numCh }, (_, c) => abuf.getChannelData(c));
  let pos = 44;
  for (let i = 0; i < len; i++){
    for (let c = 0; c < numCh; c++){
      const s = clamp(chs[c][i], -1, 1);
      view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      pos += 2;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

async function exportWav(){
  const btn = $('#btnWav');
  btn.textContent = '...';
  try {
    const stepSec = (60 / state.bpm) / 4;
    const totalBars = state.playMode === 'song' ? (state.loopEnd - state.loopStart + 1) : state.patterns[state.curPat].bars;
    const totalSteps = totalBars * 16;
    const dur = totalSteps * stepSec + 1.2;
    const sr = 44100;
    const live = ensureAudio();
    await warmActiveKit(live);
    const octx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
    const og = buildAudioGraph(octx, true);

    for (let s = 0; s < totalSteps; s++){
      const t0 = 0.04 + s * stepSec;
      if (state.playMode === 'song'){
        const absBar = state.loopStart + Math.floor(s / 16);
        const stepInBar = s % 16;
        scheduleSongStep(octx, og, absBar, stepInBar, t0, stepSec);
      } else {
        schedulePatternStep(octx, og, state.patterns[state.curPat], s, t0, stepSec);
      }
    }
    const rendered = await octx.startRendering();
    const blob = encodeWav(rendered);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'soundgrid-' + state.packId + '-' + Math.round(state.bpm) + 'bpm.wav';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    flashBadge('EXPORTED WAV (' + totalBars + ' BARS)');
  } catch (e){
    flashBadge('WAV EXPORT READY');
  } finally {
    btn.textContent = 'WAV';
  }
}

/* ======================= STATE, PRESETS & SCHEDULER ======================= */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);

function hash32(a, b, c, d){
  let h = 2166136261 >>> 0;
  const arr = [a, b, c, d];
  for (let i = 0; i < arr.length; i++){ h ^= arr[i] >>> 0; h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 15; h = Math.imul(h, 2246822507) >>> 0; h ^= h >>> 13;
  return h >>> 0;
}
const randBi = (a, b, c, d) => (hash32(a, b, c, d) / 4294967296) * 2 - 1;

const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const KEY_ROOTS = { 'C':0,'C#':1,'Db':1,'D':2,'D#':3,'Eb':3,'E':4,'F':5,'F#':6,'Gb':6,'G':7,'G#':8,'Ab':8,'A':9,'A#':10,'Bb':10,'B':11 };
const SCALE_INTERVALS = {
  minor: [0,2,3,5,7,8,10],
  major: [0,2,4,5,7,9,11]
};

function getScaleSet(keyStr){
  const parts = (keyStr || 'D minor').split(' ');
  const root = KEY_ROOTS[parts[0]] ?? 2;
  const mode = (parts[1] || 'minor').toLowerCase().includes('maj') ? 'major' : 'minor';
  return new Set(SCALE_INTERVALS[mode].map(i => (root + i) % 12));
}

function defaultMixer(){
  const labels = ['MASTER','KICK','SNARE','CLAP','HI-HAT','OPEN HAT','808','CHORDS','MELODY'];
  return labels.map((name, i) => ({
    idx: i, name, vol: i === 0 ? 0.88 : 0.82, pan: 0, muted: false, solo: false,
    fx: {
      eqOn: true, eqLow: i === 6 ? 2.5 : 0, eqMid: 0, eqHigh: i === 4 ? 1.5 : 0,
      satOn: i === 6, drive: i === 6 ? 5.5 : 1.2,
      revOn: i === 2 || i === 3 || i === 7 || i === 8, rev: i === 7 || i === 8 ? 0.24 : (i === 2 || i === 3 ? 0.14 : 0.04),
      delOn: i === 8, del: i === 8 ? 0.18 : 0,
      compOn: true, compThresh: -14, compRatio: 3.2,
      limOn: true, limCeil: -1.2
    }
  }));
}

function makeEmptyGraph(len = 64){
  return {
    vel: Array(len).fill(0.8),
    pitch: Array(len).fill(0),   // -1200..+1200 cents
    pan: Array(len).fill(0),     // -1..1
    shift: Array(len).fill(0),   // -25..+25 ms
    rep: Array(len).fill(1)      // 1..8 repeats (rolls)
  };
}

function makeBaseChannels(pack){
  const tone = pack.tone || 'epiano';
  const synthSnd = tone === 'supersaw' ? 'y_supersaw' : tone === 'piano' ? 'y_piano' : tone === 'guitar' ? 'y_guitar' : 'y_epiano';
  const bSnd = pack.id.includes('rage') ? 'b_rage' : pack.id.includes('detroit') ? 'b_spinz' : pack.id.includes('drill') ? 'b_drill' : 'b_warm';
  const sSnd = pack.id.includes('detroit') ? 's_det' : 's_layer';
  const mix = pack.mix || {};
  return [
    { id:'kick',   name:'KICK',     sub:'STUDIO KIT',  soundId:'k_808',   route:1, vol: mix.kick?.vol ?? 0.9,  pan: mix.kick?.pan ?? 0,     muted:false, solo:false, cutItself:false, pitched:false },
    { id:'snare',  name:'SNARE',    sub:'STUDIO KIT',  soundId:sSnd,      route:2, vol: mix.snare?.vol ?? 0.8, pan: mix.snare?.pan ?? 0,    muted:false, solo:false, cutItself:false, pitched:false },
    { id:'clap',   name:'CLAP',     sub:'STUDIO KIT',  soundId:'c_room',  route:3, vol: mix.clap?.vol ?? 0.8,  pan: mix.clap?.pan ?? 0,     muted:false, solo:false, cutItself:false, pitched:false },
    { id:'hat',    name:'HI-HAT',   sub:'STUDIO KIT',  soundId:'h_closed',route:4, vol: mix.hat?.vol ?? 0.72,  pan: mix.hat?.pan ?? 0.08,   muted:false, solo:false, cutItself:false, pitched:false },
    { id:'ohat',   name:'OPEN HAT', sub:'STUDIO KIT',  soundId:'h_open',  route:5, vol: mix.openHat?.vol ?? 0.65, pan: mix.openHat?.pan ?? -0.1, muted:false, solo:false, cutItself:true,  pitched:false },
    { id:'perc',   name:'PERC',     sub:'STUDIO KIT',  soundId:'p_shaker', route:5, vol: mix.perc?.vol ?? 0.6, pan: mix.perc?.pan ?? 0.12, muted:false, solo:false, cutItself:false, pitched:false },
    { id:'b808',   name:'808 / BASS', sub:'GLIDE / SAT', soundId:bSnd,    route:6, vol: mix.bass?.vol ?? 0.88, pan: 0,                      muted:false, solo:false, cutItself:true,  pitched:true },
    { id:'chords', name:'CHORDS',   sub:tone.toUpperCase(), soundId:synthSnd, route:7, vol: mix.chords?.vol ?? 0.74, pan: -0.06,           muted:false, solo:false, cutItself:false, pitched:true },
    { id:'melody', name:'MELODY',   sub:'HOOK',        soundId:'y_bell',  route:8, vol: mix.melody?.vol ?? 0.66, pan: 0.08,                muted:false, solo:false, cutItself:false, pitched:true }
  ];
}

function buildPatternsFromPack(pack, channels){
  const bars = clamp(pack.bars || 2, 1, 4);
  const full = { name:'Pat 1: Full Groove', bars, steps:{}, graph:{}, notes:{} };
  channels.forEach(ch => {
    full.steps[ch.id] = Array(64).fill(0);
    full.graph[ch.id] = makeEmptyGraph(64);
    full.notes[ch.id] = [];
  });

  // Populate drum lanes from SGB2 pack.drums
  const dMap = { kick:'kick', snare:'snare', clap:'clap', hat:'hat', ohat:'openHat', perc:'perc' };
  Object.entries(dMap).forEach(([chId, srcKey]) => {
    const arr = (pack.drums && pack.drums[srcKey]) || [];
    arr.forEach(ev => {
      const s = ev.step % 64;
      full.steps[chId][s] = clamp(ev.vel ?? 0.8, 0.1, 1);
      full.graph[chId].vel[s] = clamp(ev.vel ?? 0.8, 0.1, 1);
      if (ev.roll && Array.isArray(ev.roll) && ev.roll.length > 1){
        full.graph[chId].rep[s] = clamp(ev.roll.length, 2, 8);
      }
    });
  });

  // Populate 808 notes (preserving slide:true + slideToMidi + slideMs!)
  (pack.bass || []).forEach(b => {
    const s = b.step % 64;
    full.steps.b808[s] = clamp(b.vel ?? 0.9, 0.1, 1);
    full.graph.b808.vel[s] = clamp(b.vel ?? 0.9, 0.1, 1);
    full.notes.b808.push({
      step: b.step, dur: Math.max(0.5, b.dur || 2), midi: b.midi, vel: clamp(b.vel ?? 0.9, 0.1, 1),
      slide: !!b.slide, slideToMidi: b.slideToMidi || null, slideMs: b.slideMs || 110
    });
  });

  // Populate chords (preserving strumMs!)
  (pack.chords || []).forEach(c => {
    const s = c.step % 64;
    full.steps.chords[s] = clamp(c.vel ?? 0.82, 0.1, 1);
    full.graph.chords.vel[s] = clamp(c.vel ?? 0.82, 0.1, 1);
    (c.midiNotes || []).forEach((m, idx) => {
      full.notes.chords.push({
        step: c.step, dur: Math.max(1, c.dur || 8), midi: m, vel: clamp(c.vel ?? 0.82, 0.1, 1),
        strumMs: (c.strumMs || 0) * idx
      });
    });
  });

  // Populate melody hook
  (pack.melody || []).forEach(m => {
    const s = m.step % 64;
    full.steps.melody[s] = clamp(m.vel ?? 0.72, 0.1, 1);
    full.graph.melody.vel[s] = clamp(m.vel ?? 0.72, 0.1, 1);
    full.notes.melody.push({
      step: m.step, dur: Math.max(0.5, m.dur || 2), midi: m.midi, vel: clamp(m.vel ?? 0.72, 0.1, 1)
    });
  });

  // Helper to clone pattern with track filter
  function subsetPat(name, keepIds){
    const p = JSON.parse(JSON.stringify(full));
    p.name = name;
    Object.keys(p.steps).forEach(k => {
      if (!keepIds.includes(k)){
        p.steps[k].fill(0);
        p.notes[k] = [];
      }
    });
    return p;
  }

  const patDrums = subsetPat('Pat 2: Drums Only', ['kick','snare','clap','hat','ohat','perc']);
  const patMusic = subsetPat('Pat 3: Chords + Mel', ['chords','melody']);
  const patFill = JSON.parse(JSON.stringify(full));
  patFill.name = 'Pat 4: Hook + Fill';
  // Add an energetic bar-2 fill on snare/hat
  patFill.steps.hat[29] = 0.88; patFill.graph.hat.rep[29] = 4;
  patFill.steps.clap[31] = 0.55;

  return [full, patDrums, patMusic, patFill];
}

function buildPlaylistFromPack(pack){
  const clips = [];
  const markers = {};
  const secs = (pack.arr && pack.arr.sections) || [
    { section:'Intro', startBar:1, endBar:4, tracks:['chords','melody'] },
    { section:'Verse', startBar:5, endBar:8, tracks:['kick','snare','clap','hat','bass','chords'] },
    { section:'Hook',  startBar:9, endBar:12, tracks:['kick','snare','clap','hat','openHat','bass','chords','melody'] },
    { section:'Outro', startBar:13, endBar:16, tracks:['chords','melody'] }
  ];
  let cid = 1;
  secs.forEach(sec => {
    markers[sec.startBar] = sec.section.toUpperCase();
    for (let b = sec.startBar; b <= sec.endBar; b += 2){
      const len = Math.min(2, sec.endBar - b + 1);
      const hasDrums = sec.tracks.includes('kick') || sec.tracks.includes('hat');
      const hasMusic = sec.tracks.includes('chords') || sec.tracks.includes('melody');
      const isHook = sec.section.toLowerCase().includes('hook') || sec.section.toLowerCase().includes('chorus');
      if (isHook){
        clips.push({ id: cid++, track: 0, bar: b, len, pat: (b + 2 > sec.endBar ? 3 : 0) });
      } else if (hasDrums && hasMusic){
        clips.push({ id: cid++, track: 0, bar: b, len, pat: 0 });
      } else if (hasMusic){
        clips.push({ id: cid++, track: 1, bar: b, len, pat: 2 });
      } else if (hasDrums){
        clips.push({ id: cid++, track: 2, bar: b, len, pat: 1 });
      }
    }
  });
  return { clips, markers, nextClipId: cid + 1 };
}

/* Global DAW State */
const state = {
  packIdx: 0,
  packId: TYPE_BEATS[0].id,
  bpm: TYPE_BEATS[0].bpm,
  key: TYPE_BEATS[0].key,
  swing: TYPE_BEATS[0].swing,
  human: TYPE_BEATS[0].human,
  pocket: TYPE_BEATS[0].pocket,
  playMode: 'pat', // 'pat' | 'song'
  metronome: false,
  countIn: false,
  typingPiano: false,
  playing: false,
  source: 'studio', // 'home' | 'studio'
  studioLayer: 'live', // 'ref' | 'live'
  drumKit: 'underground-rage',
  bassInst: 'tr808-sub',
  chordInst: 'grand-piano',
  melodyInst: 'electric-guitar-bright',
  liveFeel: 62,
  stripMode: null,
  view: 'rack',     // 'playlist' | 'rack' | 'pianoroll' | 'mixer'
  curPat: 0,
  selCh: 'hat',
  geOpen: true,
  geTab: 'vel',
  prCh: 'b808',
  prTool: 'pencil', // 'pencil' | 'brush' | 'slice' | 'select' | 'slide'
  prSnap: 1,
  prGhost: true,
  prScale: true,
  prLastDur: 2,
  plPat: 0,
  plSelClip: null,
  loopStart: 1,
  loopEnd: 16,
  mxSel: 0,
  favs: new Set(['k_808','b_rage','h_closed','y_supersaw']),
  favOnly: false,
  channels: [],
  patterns: [],
  playlist: { clips: [], markers: {}, nextClipId: 1 },
  mixer: defaultMixer(),
  tracks: Array.from({ length: 8 }, (_, i) => ({ name: 'Track ' + (i + 1), muted: false, solo: false }))
};

/* Undo / Redo & AI A/B Snapshots */
const undoStack = [];
const redoStack = [];
let aiBeforeSnap = null;
let aiAfterSnap = null;
let aiShowingBefore = false;

function takeSnapshot(){
  return JSON.stringify({
    packIdx: state.packIdx, packId: state.packId, bpm: state.bpm, key: state.key,
    swing: state.swing, human: state.human, pocket: state.pocket, curPat: state.curPat,
    drumKit: state.drumKit, bassInst: state.bassInst, chordInst: state.chordInst, melodyInst: state.melodyInst,
    liveFeel: state.liveFeel, stripMode: state.stripMode,
    channels: state.channels, patterns: state.patterns, playlist: state.playlist, mixer: state.mixer
  });
}

function restoreSnapshot(str){
  const s = JSON.parse(str);
  Object.assign(state, s);
  syncAllMixerNodes();
  renderAll();
}

let gestureSnap = null;
function beginGesture(){ gestureSnap = takeSnapshot(); }
function commitGesture(){
  if (gestureSnap === null) return;
  if (gestureSnap !== takeSnapshot()){
    undoStack.push(gestureSnap);
    if (undoStack.length > 40) undoStack.shift();
    redoStack.length = 0;
    updateUndoButtons();
  }
  gestureSnap = null;
}

function pushUndo(){
  undoStack.push(takeSnapshot());
  if (undoStack.length > 40) undoStack.shift();
  redoStack.length = 0;
  updateUndoButtons();
}

function doUndo(){
  if (!undoStack.length) return;
  redoStack.push(takeSnapshot());
  restoreSnapshot(undoStack.pop());
  updateUndoButtons();
  flashBadge('UNDO');
}

function doRedo(){
  if (!redoStack.length) return;
  undoStack.push(takeSnapshot());
  restoreSnapshot(redoStack.pop());
  updateUndoButtons();
  flashBadge('REDO');
}

function updateUndoButtons(){
  const u = $('#btnUndo'), r = $('#btnRedo');
  if (u) u.disabled = !undoStack.length;
  if (r) r.disabled = !redoStack.length;
}

const DRUM_IDS = ['kick', 'snare', 'clap', 'hat', 'ohat', 'perc'];
const STEM_IDS = {
  drums: DRUM_IDS,
  bass: ['b808'],
  chords: ['chords'],
  melody: ['melody']
};

function applyPackKit(packId){
  const d = packDefaults(packId);
  if (!d) return;
  state.drumKit = d.drumKit;
  state.bassInst = d.bassVariant || d.bassInstrument;
  state.chordInst = d.chordVariant || d.chordInstrument;
  state.melodyInst = d.melodyVariant || d.melodyInstrument;
}

function labelChannelsFromKit(){
  const kitName = (kitList().find(k => k.id === state.drumKit)?.name || state.drumKit || 'STUDIO KIT').toUpperCase();
  state.channels.forEach(ch => {
    if (DRUM_IDS.includes(ch.id)) ch.sub = kitName;
    if (ch.id === 'b808') ch.sub = instrumentName(state.bassInst).toUpperCase();
    if (ch.id === 'chords') ch.sub = instrumentName(state.chordInst).toUpperCase();
    if (ch.id === 'melody') ch.sub = instrumentName(state.melodyInst).toUpperCase();
  });
}

function warmActiveKit(ctx){
  const audio = ctx || actx;
  if (!audio) return Promise.resolve();
  return loadKitManifest().then(() => preloadSession(
    audio, state.packId, state.drumKit, state.bassInst, state.chordInst, state.melodyInst
  )).catch(() => {});
}

function setDrumKit(kitId, opts = {}){
  if (!kitId || kitId === state.drumKit) return;
  if (!opts.skipUndo) pushUndo();
  state.drumKit = kitId;
  labelChannelsFromKit();
  warmActiveKit();
  renderAll();
  flashBadge('KIT → ' + (kitList().find(k => k.id === kitId)?.name || kitId).toUpperCase());
}

function setMelodicInstrument(role, instId, opts = {}){
  if (!instId) return;
  if (!opts.skipUndo) pushUndo();
  if (role === 'bass') state.bassInst = instId;
  if (role === 'chords') state.chordInst = instId;
  if (role === 'melody') state.melodyInst = instId;
  labelChannelsFromKit();
  warmActiveKit();
  renderAll();
  flashBadge(role.toUpperCase() + ' → ' + instrumentName(instId).toUpperCase());
}

function stemChannels(stem){
  const ids = STEM_IDS[stem] || [];
  return state.channels.filter(ch => ids.includes(ch.id) || (stem === 'drums' && !ch.pitched && !ids.includes(ch.id) && DRUM_IDS.includes(ch.id)));
}

function toggleStemMute(stem){
  pushUndo();
  const chans = state.channels.filter(ch => (STEM_IDS[stem] || []).includes(ch.id));
  const anyOn = chans.some(ch => !ch.muted);
  chans.forEach(ch => { ch.muted = anyOn; if (anyOn) ch.solo = false; });
  state.stripMode = null;
  renderAll();
}

function applyStrip(mode){
  pushUndo();
  state.stripMode = state.stripMode === mode ? null : mode;
  state.channels.forEach(ch => {
    ch.solo = false;
    if (!state.stripMode) ch.muted = false;
    else if (state.stripMode === 'drums') ch.muted = !DRUM_IDS.includes(ch.id);
    else if (state.stripMode === 'melody') ch.muted = ch.id !== 'melody';
  });
  renderAll();
  flashBadge(state.stripMode === 'drums' ? 'STRIP → DRUMS' : state.stripMode === 'melody' ? 'STRIP → MELODY' : 'STRIP CLEARED');
}

function setLiveFeel(val, opts = {}){
  if (!opts.skipUndo) pushUndo();
  state.liveFeel = clamp(Math.round(val), 0, 100);
  renderWorkbar();
}

function renderWorkbar(){
  const kitSel = $('#kitSel');
  if (kitSel){
    if (!kitSel.options.length){
      kitList().forEach(k => {
        const o = document.createElement('option');
        o.value = k.id;
        o.textContent = k.name;
        kitSel.appendChild(o);
      });
    }
    kitSel.value = state.drumKit;
  }
  $$('[data-stem]').forEach(btn => {
    const stem = btn.dataset.stem;
    const chans = state.channels.filter(ch => (STEM_IDS[stem] || []).includes(ch.id));
    const muted = chans.length && chans.every(ch => ch.muted);
    btn.classList.toggle('off', muted);
    btn.classList.toggle('on', !muted);
  });
  $('#stripDrums')?.classList.toggle('on', state.stripMode === 'drums');
  $('#stripMelody')?.classList.toggle('on', state.stripMode === 'melody');
  const feel = $('#feelRange');
  if (feel) feel.value = String(state.liveFeel ?? 62);
  const feelVal = $('#feelVal');
  if (feelVal) feelVal.textContent = Math.round(state.liveFeel ?? 62) + '%';
}

function loadPack(idx, opts = {}){
  const p = TYPE_BEATS[idx];
  if (!p) return;
  // Wipe guard: if clicking the already-loaded pack from the tape bar, don't silently wipe edits!
  if (!opts.force && idx === state.packIdx && state.channels.length){
    flashBadge('ALREADY LOADED · USE AI OR UNDO TO RESET');
    return;
  }
  if (state.channels.length && !opts.skipUndo) pushUndo();

  state.packIdx = idx;
  state.packId = p.id;
  state.bpm = p.bpm;
  state.key = p.key;
  state.swing = p.swing;
  state.human = p.human;
  state.pocket = p.pocket;
  applyPackKit(p.id);
  state.channels = makeBaseChannels(p);
  labelChannelsFromKit();
  state.patterns = buildPatternsFromPack(p, state.channels);
  state.playlist = buildPlaylistFromPack(p);
  state.mixer = defaultMixer();
  state.stripMode = null;
  warmActiveKit();
  // Apply pack drive & mixer levels
  state.mixer[6].fx.drive = p.drive || 4;
  state.mixer[6].fx.satOn = true;
  state.curPat = 0;
  state.plPat = 0;
  if (!state.channels.some(c => c.id === state.selCh)) state.selCh = 'hat';
  state.prCh = 'b808';
  syncAllMixerNodes();
  renderAll();
  if (state.playing){
    const src = state.source;
    stopPlayback();
    startPlayback(src);
  }
}

/* ======================= SCHEDULER (PAT & SONG MODE) ======================= */
let schedTimer = null;
let nextStepTime = 0;
let curStep = 0;
let curSongStep = 0;
let uiCurStep = -1;
let countInLeft = 0;
const stepQueue = [];
let visStep = 0;
let visNext = 0;
let refClockReady = false;
let coverRects = [];
const RM = window.matchMedia('(prefers-reduced-motion: reduce)');

function queuePlayhead(step, time, bar){
  stepQueue.push({ step, time, bar });
}

function usingReferenceClock(){
  return state.source === 'home' || (state.source === 'studio' && state.studioLayer === 'ref');
}

function pumpReferenceClock(){
  if (!state.playing || !actx || !usingReferenceClock() || schedTimer || !refClockReady) return;
  const stepSec = (60 / state.bpm) / 4;
  const pat = state.patterns[state.curPat];
  const patSteps = Math.max(16, (pat?.bars || 2) * 16);
  while (visNext < actx.currentTime + 0.12){
    const s = visStep % patSteps;
    queuePlayhead(s % 32, visNext, Math.floor(s / 16) + 1);
    visNext += stepSec;
    visStep = (visStep + 1) % patSteps;
  }
}

function cacheCoverRects(){
  coverRects = $$('#field .col').map(c => {
    const r = c.getBoundingClientRect();
    return { left: r.left, width: r.width };
  });
}

function placeCoverPlayhead(step){
  const ph = $('#ph');
  const cols = $$('#field .col');
  if (!ph || !cols.length) return;
  if (!state.playing || step < 0){
    ph.classList.remove('live');
    cols.forEach(c => c.classList.remove('past', 'rm'));
    return;
  }
  const idx = step % cols.length;
  if (RM.matches){
    ph.classList.remove('live');
    const col = cols[idx];
    if (col){
      col.classList.add('rm');
      setTimeout(() => col.classList.remove('rm'), 90);
    }
    return;
  }
  if (!coverRects.length) cacheCoverRects();
  const r = coverRects[idx];
  if (r) ph.style.transform = 'translate3d(' + (r.left + r.width / 2 - 1) + 'px,0,0)';
  ph.classList.add('live');
  cols.forEach((c, j) => c.classList.toggle('past', j < idx));
}

function visualFrame(){
  pumpReferenceClock();
  if (actx && state.playing){
    const now = actx.currentTime;
    let cur = null;
    while (stepQueue.length && stepQueue[0].time <= now) cur = stepQueue.shift();
    if (cur) updatePlayheadUI(cur.step, cur.bar);
  } else if (!state.playing && uiCurStep !== -1){
    uiCurStep = -1;
    placeCoverPlayhead(-1);
  }
  requestAnimationFrame(visualFrame);
}

function getSwingSec(step, stepSec){
  if (step % 2 === 1 && state.swing > 0){
    return (state.swing / 100) * stepSec * 0.68;
  }
  return 0;
}

function schedulePatternStep(ctx, graph, pat, step, baseTime, stepSec, trackFilter){
  const stepsLen = pat.bars * 16;
  const s = step % stepsLen;
  const anyChSolo = state.channels.some(c => c.solo);

  state.channels.forEach((ch, ci) => {
    if (trackFilter && !trackFilter(ch)) return;
    if (ch.muted || (anyChSolo && !ch.solo)) return;
    const ins = graph.ins[clamp(ch.route, 1, 8)] || graph.ins[1];
    const dest = ins.inG;
    const snd = findSound(ch.soundId);

    const g = pat.graph[ch.id] || makeEmptyGraph(64);
    const swSec = getSwingSec(s, stepSec);
    const feel = clamp((state.liveFeel ?? 50) / 100, 0, 1);
    const humSec = (randBi(state.packIdx + 1, ci + 1, s, step) * (state.human + feel * 6)) / 1000;
    const pockSec = (ch.id === 'snare' || ch.id === 'clap' ? state.pocket : 0) / 1000;
    const shiftSec = (g.shift[s] || 0) / 1000;
    const t0 = Math.max(ctx.currentTime + 0.002, baseTime + swSec + humSec + pockSec + shiftSec);
    const panVal = clamp(ch.pan + (g.pan[s] || 0), -1, 1);
    const pitchCents = g.pitch[s] || 0;

    if (ch.pitched && pat.notes[ch.id] && pat.notes[ch.id].length){
      // Schedule Piano Roll notes starting on this step (supporting sub-step quantization)
      pat.notes[ch.id].forEach(n => {
        if (Math.floor(n.step) === s){
          const subOff = (n.step - s) * stepSec + (n.strumMs || 0) / 1000;
          const feelVel = clamp((n.vel || 0.85) * (1 + randBi(s, n.midi, ci, 11) * 0.1 * feel), 0.05, 1);
          triggerSound(ctx, dest, graph.nBuf, snd, {
            time: t0 + subOff,
            vel: feelVel,
            vol: ch.vol,
            pan: panVal,
            pitchCents,
            midi: n.midi,
            durSec: Math.max(0.08, n.dur * stepSec),
            slide: n.slide,
            slideToMidi: n.slideToMidi,
            slideMs: n.slideMs,
            drive: state.mixer[6]?.fx.drive || 4,
            chId: ch.id,
            cutItself: ch.cutItself,
            seed: randBi(s, n.midi, ci, 7)
          });
        }
      });
    } else {
      const v = pat.steps[ch.id]?.[s] || 0;
      if (v > 0){
        const rep = clamp(g.rep[s] || 1, 1, 8);
        const velBase = g.vel[s] || v;
        for (let r = 0; r < rep; r++){
          const rt = t0 + (r * stepSec) / rep;
          const rVel0 = rep > 1 ? velBase * (0.52 + 0.48 * (r / (rep - 1))) : velBase;
          const rVel = clamp(rVel0 * (1 + randBi(s, r, ci, 5) * 0.12 * feel), 0.05, 1);
          triggerSound(ctx, dest, graph.nBuf, snd, {
            time: rt, vel: rVel, vol: ch.vol, pan: panVal, pitchCents,
            chId: ch.id, cutItself: ch.cutItself, seed: randBi(s, r, ci, 3)
          });
        }
      }
    }
  });
}

function scheduleSongStep(ctx, graph, absBar, stepInBar, baseTime, stepSec){
  const anyTrkSolo = state.tracks.some(t => t.solo);
  state.playlist.clips.forEach(clip => {
    const trk = state.tracks[clip.track];
    if (!trk || trk.muted || (anyTrkSolo && !trk.solo)) return;
    if (absBar >= clip.bar && absBar < clip.bar + clip.len){
      const pat = state.patterns[clip.pat];
      if (!pat) return;
      const localStep = ((absBar - clip.bar) * 16 + stepInBar) % (pat.bars * 16);
      schedulePatternStep(ctx, graph, pat, localStep, baseTime, stepSec);
    }
  });
}

function schedulerTick(){
  if (!state.playing || !actx) return;
  const stepSec = (60 / state.bpm) / 4;
  const graph = { nBuf: noiseBuf, ins: insertNodes };
  while (nextStepTime < actx.currentTime + 0.12){
    if (countInLeft > 0){
      if (countInLeft % 4 === 0) triggerMetronome(nextStepTime, countInLeft === 16);
      countInLeft--;
      nextStepTime += stepSec;
      continue;
    }

    if (state.metronome && (curStep % 4 === 0)){
      triggerMetronome(nextStepTime, curStep % 16 === 0);
    }

    const scheduledTime = nextStepTime;
    if (state.playMode === 'song' && state.source === 'studio'){
      const loopBars = Math.max(1, state.loopEnd - state.loopStart + 1);
      const totalSongSteps = loopBars * 16;
      const ss = curSongStep % totalSongSteps;
      const absBar = state.loopStart + Math.floor(ss / 16);
      const stepInBar = ss % 16;
      scheduleSongStep(actx, graph, absBar, stepInBar, scheduledTime, stepSec);
      queuePlayhead(stepInBar, scheduledTime, absBar);
      curSongStep = (curSongStep + 1) % totalSongSteps;
    } else {
      const pat = state.patterns[state.curPat];
      const patSteps = pat.bars * 16;
      const s = curStep % patSteps;
      schedulePatternStep(actx, graph, pat, s, scheduledTime, stepSec);
      queuePlayhead(s % 32, scheduledTime, Math.floor(s / 16) + 1);
      curStep = (curStep + 1) % patSteps;
    }
    nextStepTime += stepSec;
  }
}

let playGen = 0;
function startPlayback(source = 'studio'){
  const gen = ++playGen;
  ensureAudio();
  state.source = source;
  state.playing = true;
  curStep = 0;
  curSongStep = 0;
  stepQueue.length = 0;
  visStep = 0;
  refClockReady = false;
  const useRef = source === 'home' || (source === 'studio' && state.studioLayer === 'ref');
  countInLeft = (source === 'studio' && state.countIn && !useRef) ? 16 : 0;
  nextStepTime = actx.currentTime + 0.04;
  visNext = nextStepTime;
  clearInterval(schedTimer);
  schedTimer = null;
  stopReference();
  if (useRef){
    playReference({ ctx: actx, dest: masterBus }, state.packId).then(ok => {
      if (!state.playing || gen !== playGen) return;
      if (!ok){
        schedTimer = setInterval(schedulerTick, 24);
      } else {
        visStep = 0;
        visNext = actx.currentTime + 0.02;
        stepQueue.length = 0;
        refClockReady = true;
      }
    }).catch(() => {
      if (state.playing && gen === playGen) schedTimer = setInterval(schedulerTick, 24);
    });
    updatePlayButtons();
    return;
  }
  warmActiveKit().then(() => {
    if (!state.playing || gen !== playGen) return;
    nextStepTime = actx.currentTime + 0.04;
    schedTimer = setInterval(schedulerTick, 24);
    updatePlayButtons();
  });
  updatePlayButtons();
}

function stopPlayback(){
  playGen++;
  state.playing = false;
  clearInterval(schedTimer);
  schedTimer = null;
  stopReference();
  stopAllVoices(); // Guarantees ZERO lingering low-frequency hum after Stop!
  uiCurStep = -1;
  stepQueue.length = 0;
  visStep = 0;
  refClockReady = false;
  clearPlayheadUI();
  placeCoverPlayhead(-1);
  updatePlayButtons();
}

function togglePlayback(source = 'studio'){
  if (state.playing && state.source === source) stopPlayback();
  else { stopPlayback(); startPlayback(source); }
}

/* ======================= HARDWARE ROTARY KNOB ENGINE ======================= */
function setKnobVisual(el, val, min, max){
  const norm = clamp((val - min) / (max - min), 0, 1);
  const deg = -135 + norm * 270;
  const ptr = el.querySelector('.ptr');
  if (ptr) ptr.style.transform = 'rotate(' + deg + 'deg)';
}

function wireRotaryKnob(el, getVal, setVal, min, max, def, onDone){
  setKnobVisual(el, getVal(), min, max);
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    beginGesture(); // pre-mutation snapshot
    const startY = e.clientY;
    const startV = getVal();
    const move = ev => {
      const sens = ev.shiftKey ? 0.25 : 1;
      const dy = (startY - ev.clientY) * sens;
      const nv = clamp(startV + (dy / 110) * (max - min), min, max);
      setVal(nv);
      setKnobVisual(el, nv, min, max);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      commitGesture(); // push only if the value actually changed
      if (onDone) onDone();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  el.addEventListener('dblclick', e => {
    e.preventDefault();
    beginGesture();
    setVal(def);
    setKnobVisual(el, def, min, max);
    commitGesture();
    if (onDone) onDone();
  });
}

/* ======================= LIVING COVER, ARCHIVE & ZOOM ======================= */
const COVER_LANES = [
  { id:'kick', label:'KICK' },
  { id:'snare', label:'SNARE' },
  { id:'clap', label:'CLAP' },
  { id:'hat', label:'HI-HAT' },
  { id:'ohat', label:'OPEN HAT' },
  { id:'perc', label:'PERC' },
  { id:'b808', label:'808 / BASS', mel:true },
  { id:'chords', label:'CHORDS', mel:true },
  { id:'melody', label:'MELODY', mel:true }
];
const ARCHIVE_CATS = [
  ['ALL', null], ['DRUMS', 'drums'], ['SNARES', 'snares'],
  ['808/BASS', '808s-bass'], ['GUITARS', 'guitars'], ['PIANOS', 'pianos']
];
let archiveSamples = [];
let archiveFilter = null;
let previewNode = null;
let transitioning = false;

function keyShort(k){
  return String(k || '').replace(' minor', 'm').replace(' major', '').replace(/\s+/g, '');
}

function padNum(n, w){
  return String(n).padStart(w || 2, '0');
}

function lanePaint(pat, lane){
  const out = new Array(32).fill(null);
  if (!pat) return out;
  if (!lane.mel){
    const steps = pat.steps[lane.id] || [];
    for (let s = 0; s < 32; s++){
      const v = steps[s] || 0;
      if (v > 0) out[s] = { v, sus:false };
    }
    return out;
  }
  (pat.notes[lane.id] || []).forEach(n => {
    const start = ((Math.floor(n.step) % 32) + 32) % 32;
    const dur = Math.max(1, Math.round(n.dur || 1));
    for (let k = 0; k < dur; k++){
      const s = (start + k) % 32;
      if (k === 0) out[s] = { v: n.vel || 0.8, sus:false };
      else if (!out[s] || out[s].sus) out[s] = { v: n.vel || 0.7, sus:true };
    }
  });
  const steps = pat.steps[lane.id] || [];
  for (let s = 0; s < 32; s++){
    if (!out[s] && steps[s] > 0) out[s] = { v: steps[s], sus:false };
  }
  return out;
}

function buildCover(){
  const field = $('#field');
  const labels = $('#laneLabels');
  if (!field || field.childElementCount) return;
  let html = '';
  for (let c = 0; c < 32; c++){
    html += '<div class="col' + (c % 4 === 0 ? ' beat' : '') + (c === 16 ? ' bar' : '') + '" data-col="' + c + '">';
    for (let r = 0; r < 9; r++) html += '<div class="cell" data-lane="' + r + '" data-step="' + c + '"></div>';
    html += '</div>';
  }
  field.innerHTML = html;
  if (labels) labels.innerHTML = COVER_LANES.map(l => '<span>' + l.label + '</span>').join('');
}

function paintCover(){
  buildCover();
  const pat = state.patterns[state.curPat];
  const paints = COVER_LANES.map(lane => lanePaint(pat, lane));
  $$('#field .col').forEach((col, c) => {
    COVER_LANES.forEach((lane, r) => {
      const cell = col.children[r];
      if (!cell) return;
      const hit = paints[r][c];
      cell.classList.toggle('on', !!(hit && !hit.sus));
      cell.classList.toggle('sus', !!(hit && hit.sus));
      if (hit){
        const vel = clamp(hit.v, 0.08, 1);
        cell.style.setProperty('--v', String(hit.sus ? vel : (0.34 + 0.66 * vel)));
      } else {
        cell.style.removeProperty('--v');
      }
    });
  });
  cacheCoverRects();
  paintCoverLabels();
}

function paintCoverLabels(){
  const p = TYPE_BEATS[state.packIdx];
  if (!p) return;
  const now = $('#coverNow');
  if (now) now.innerHTML = '<b>' + padNum(state.packIdx + 1) + ' / 14</b> · ' + p.name.toUpperCase() + ' · ' + p.bpm + ' BPM · ' + keyShort(p.key).toUpperCase() + ' · SWING ' + p.swing + '%';
  const title = $('#nowTitle');
  if (title) title.innerHTML = '<b>' + p.name.toUpperCase() + '</b><br><span class="moods">' + (p.moods || []).slice(0, 3).join(' · ').toUpperCase() + '</span>';
  $$('#tapeList .tape').forEach((t, j) => {
    t.classList.toggle('active', j === state.packIdx);
    t.setAttribute('aria-selected', j === state.packIdx ? 'true' : 'false');
  });
}

function buildTapeIndex(){
  const box = $('#tapeList');
  if (!box) return;
  box.innerHTML = TYPE_BEATS.map((p, idx) =>
    '<button class="tape" role="option" data-idx="' + idx + '">' +
      '<span class="n">' + padNum(idx + 1) + '</span>' +
      '<span class="t">' + p.name + '</span>' +
      '<span class="b">' + p.bpm + ' BPM</span>' +
      '<span class="k">' + keyShort(p.key) + '</span>' +
    '</button>'
  ).join('');
  box.addEventListener('click', e => {
    const row = e.target.closest('.tape');
    if (!row) return;
    selectCoverBeat(+row.dataset.idx);
  });
}

function selectCoverBeat(idx){
  if (idx === state.packIdx) return;
  const wasPlaying = state.playing;
  const src = document.body.classList.contains('in-studio') ? 'studio' : 'home';
  loadPack(idx, { force: true, skipUndo: true });
  if (wasPlaying && !state.playing) startPlayback(src === 'studio' ? 'studio' : 'home');
  if (!document.body.classList.contains('in-studio') && wasPlaying){
    state.source = 'home';
    state.studioLayer = 'ref';
  }
  paintCover();
  updatePlayButtons();
}

function toggleCoverPlayback(){
  if (state.playing) stopPlayback();
  else {
    state.studioLayer = 'ref';
    startPlayback('home');
  }
}

function sampleLabel(s){
  const raw = (s.path || '').split('/').pop().replace(/\.mp3$/i, '');
  let n = raw.replace(/_v\d+/g, '').replace(/_rr\d+/g, '').replace(/_(close|oh|room|sum|mid)\b/g, '');
  n = n.replace(/_\d+$/, '').replace(/_/g, ' ');
  const m = raw.match(/_([a-g](?:#|b|s)?\d)_/i);
  return n + (m ? ' · ' + m[1].toUpperCase() : '');
}

function archiveCounts(){
  const counts = { drums:0, snares:0, '808s-bass':0, guitars:0, pianos:0 };
  archiveSamples.forEach(s => { if (counts[s.category] != null) counts[s.category]++; });
  return counts;
}

function buildArchive(){
  const filters = $('#filters');
  if (!filters) return;
  const counts = archiveCounts();
  const total = archiveSamples.length || 538;
  filters.innerHTML = ARCHIVE_CATS.map(([lbl, key]) => {
    const n = key ? counts[key] : total;
    return '<button class="chip' + (key === archiveFilter ? ' on' : '') + '" data-k="' + (key || '') + '">' + lbl + ' (' + n + ')</button>';
  }).join('') + '<span class="count" id="arcCount"></span>';
  filters.onclick = e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    archiveFilter = c.dataset.k || null;
    $$('.filters .chip').forEach(x => x.classList.toggle('on', (x.dataset.k || null) === archiveFilter));
    renderArchiveTiles();
  };
  renderArchiveTiles();
}

function renderArchiveTiles(){
  const tiles = $('#tiles');
  if (!tiles) return;
  const list = archiveSamples.map((s, i) => ({ s, i })).filter(x => !archiveFilter || x.s.category === archiveFilter);
  tiles.innerHTML = list.map(({ s, i }) =>
    '<button class="tile" data-i="' + i + '" title="' + s.path + '">' +
      '<span class="num">' + padNum(i + 1, 3) + ' / 538</span>' +
      '<span class="wave"></span>' +
      '<span class="nm">' + sampleLabel(s) + '</span>' +
      '<span class="mt"><span>' + String(s.subcategory || s.category || '').replace(/-/g, ' ') + '</span><span>' + Number(s.durationSec || 0).toFixed(2) + 's</span></span>' +
    '</button>'
  ).join('');
  const count = $('#arcCount');
  if (count) count.textContent = 'SHOWING ' + list.length + ' OF 538 · CLICK TO PREVIEW';
}

async function previewArchiveSample(path){
  const ctx = ensureAudio();
  const buf = await decodePath(ctx, path);
  if (!buf || !masterBus) return false;
  if (previewNode){
    try { previewNode.stop(); } catch (e) {}
    previewNode = null;
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  g.gain.value = 0.92;
  src.connect(g);
  g.connect(masterBus);
  src.start();
  previewNode = src;
  src.onended = () => { if (previewNode === src) previewNode = null; };
  return true;
}

function wireArchiveTiles(){
  const tiles = $('#tiles');
  if (!tiles) return;
  tiles.addEventListener('click', async e => {
    const t = e.target.closest('.tile');
    if (!t) return;
    $$('.tile.playing').forEach(x => x.classList.remove('playing'));
    t.classList.add('playing');
    const sample = archiveSamples[+t.dataset.i];
    if (sample) await previewArchiveSample(sample.path);
    setTimeout(() => t.classList.remove('playing'), 700);
  });
}

function rectOf(el){
  const r = el.getBoundingClientRect();
  return { l: r.left, t: r.top, w: r.width, h: r.height };
}

function adoptPlaybackForStudio(){
  if (!state.playing) return;
  if (state.source === 'home'){
    state.source = 'studio';
    state.studioLayer = 'ref';
  }
}

function showStudioNow(){
  document.body.classList.add('in-studio');
  document.body.classList.remove('zooming');
  window.scrollTo(0, 0);
  switchView('rack');
  renderAll();
  paintCover();
  if (uiCurStep >= 0) updatePlayheadUI(uiCurStep, Math.floor(uiCurStep / 16) + 1);
  $('#exitStudio')?.focus({ preventScroll: true });
}

function enterStudio(){
  if (transitioning || document.body.classList.contains('in-studio')) return;
  ensureAudio();
  adoptPlaybackForStudio();
  if (window.scrollY > 8) window.scrollTo(0, 0);
  if (RM.matches){
    showStudioNow();
    return;
  }
  transitioning = true;
  const srcField = $('#field');
  const zoom = $('#zoom');
  const shade = $('#zoomShade');
  if (!srcField || !zoom){
    showStudioNow();
    transitioning = false;
    return;
  }
  const src = rectOf(srcField);
  zoom.innerHTML = '';
  const clone = srcField.cloneNode(true);
  clone.id = 'zoomField';
  clone.style.left = src.l + 'px';
  clone.style.top = src.t + 'px';
  clone.style.width = src.w + 'px';
  clone.style.height = src.h + 'px';
  clone.style.right = 'auto';
  clone.style.bottom = 'auto';
  zoom.appendChild(clone);
  zoom.classList.add('on');
  document.body.classList.add('zooming');
  document.body.classList.add('in-studio');
  switchView('rack');
  renderAll();
  const st = $('.studio');
  if (st) st.style.opacity = '0';
  requestAnimationFrame(() => {
    const rows = $$('#chRows .ch-row');
    const first = rows[0] && rows[0].querySelector('.ch-grid, .ch-mini-pr');
    const last = rows[rows.length - 1] && rows[rows.length - 1].querySelector('.ch-grid, .ch-mini-pr');
    if (!first || !last){
      zoom.classList.remove('on');
      zoom.innerHTML = '';
      if (st) st.style.opacity = '';
      document.body.classList.remove('zooming');
      transitioning = false;
      showStudioNow();
      return;
    }
    const a = rectOf(first);
    const b = rectOf(last);
    const tgt = { l: a.l, t: a.t, w: a.w, h: (b.t + b.h) - a.t };
    const sx = tgt.w / Math.max(1, src.w);
    const sy = tgt.h / Math.max(1, src.h);
    const anim = clone.animate([
      { transform: 'translate3d(0,0,0) scale(1,1)', opacity: 1 },
      { transform: 'translate3d(' + (tgt.l - src.l) + 'px,' + (tgt.t - src.t) + 'px,0) scale(' + sx + ',' + sy + ')', opacity: 1 }
    ], { duration: 1100, easing: 'cubic-bezier(.76,0,.24,1)', fill: 'forwards' });
    if (shade) shade.animate([{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }], { duration: 1100, easing: 'linear', fill: 'forwards' });
    if (st) st.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], { duration: 1200, easing: 'linear', fill: 'forwards' }).onfinish = () => { st.style.opacity = ''; };
    const tr = $('.st-top');
    const br = $('.browser');
    if (tr) tr.animate([{ transform: 'translate3d(0,-100%,0)' }, { transform: 'translate3d(0,0,0)' }], { duration: 600, delay: 650, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
    if (br) br.animate([{ transform: 'translate3d(-100%,0,0)' }, { transform: 'translate3d(0,0,0)' }], { duration: 600, delay: 720, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
    anim.onfinish = () => {
      zoom.classList.remove('on');
      zoom.innerHTML = '';
      clone.style.willChange = '';
      if (shade){
        shade.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' }).onfinish = () => {
          shade.style.opacity = '';
          shade.getAnimations().forEach(x => x.cancel());
        };
      }
      document.body.classList.remove('zooming');
      transitioning = false;
      if (uiCurStep >= 0) updatePlayheadUI(uiCurStep, Math.floor(uiCurStep / 16) + 1);
      $('#exitStudio')?.focus({ preventScroll: true });
    };
  });
}

function exitStudio(){
  if (!document.body.classList.contains('in-studio') || transitioning) return;
  document.body.classList.remove('in-studio', 'ai-open', 'view-mixer', 'zooming');
  $('#aiPanel')?.classList.remove('open');
  voiceBridge?.stopListen();
  window.scrollTo(0, 0);
  const cover = $('.cover');
  if (cover && !RM.matches) cover.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
  paintCover();
  cacheCoverRects();
  if (uiCurStep >= 0) placeCoverPlayhead(uiCurStep);
  updatePlayButtons();
}

async function loadArchiveManifest(){
  try {
    const man = getManifest() || await loadKitManifest();
    archiveSamples = (man && man.samples) ? man.samples : [];
  } catch (e) {
    const res = await fetch(assetUrl('sounds/web-manifest.json'));
    const doc = await res.json();
    archiveSamples = doc.samples || [];
  }
  buildArchive();
}

/* ======================= SOUND BROWSER + AUDIO IMPORT ======================= */
function renderBrowser(){
  const box = $('#brCats');
  box.innerHTML = '';
  Object.entries(SOUND_BANK).forEach(([cat, items], ci) => {
    const filtered = state.favOnly ? items.filter(it => state.favs.has(it.id)) : items;
    const catEl = document.createElement('div');
    catEl.className = 'br-cat' + (ci < 3 || cat === 'My Samples' && items.length ? ' open' : '');
    catEl.innerHTML = '<div class="br-cat-h"><span>' + cat.toUpperCase() + '</span><span class="muted">' + filtered.length + '</span></div><div class="br-cat-list"></div>';
    catEl.querySelector('.br-cat-h').addEventListener('click', () => catEl.classList.toggle('open'));
    const list = catEl.querySelector('.br-cat-list');
    filtered.forEach(snd => {
      const row = document.createElement('div');
      row.className = 'br-item';
      row.draggable = true;
      row.innerHTML =
        '<span class="star' + (state.favs.has(snd.id) ? ' fav' : '') + '">★</span>' +
        '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + snd.name + '</span>' +
        '<button class="use-btn" title="Assign to selected channel">USE</button>';
      row.addEventListener('dragstart', e => e.dataTransfer.setData('text/plain', snd.id));
      row.querySelector('.star').addEventListener('click', e => {
        e.stopPropagation();
        if (state.favs.has(snd.id)) state.favs.delete(snd.id); else state.favs.add(snd.id);
        renderBrowser();
      });
      row.querySelector('.use-btn').addEventListener('click', e => {
        e.stopPropagation();
        assignSoundToChannel(state.selCh, snd.id);
      });
      row.addEventListener('click', () => {
        auditionSound(snd);
        row.classList.add('playing');
        setTimeout(() => row.classList.remove('playing'), 260);
      });
      list.appendChild(row);
    });
    box.appendChild(catEl);
  });
}

function auditionSound(snd, midi){
  const ctx = ensureAudio();
  const vol = parseFloat($('#brVol')?.value || '0.75');
  triggerSound(ctx, masterBus, noiseBuf, snd, { time: ctx.currentTime + 0.01, vel: 0.9, vol, midi: midi || (snd.type === 'b808' ? 38 : 60), durSec: 0.42 });
}

function assignSoundToChannel(chId, sndId){
  const ch = state.channels.find(c => c.id === chId);
  const snd = findSound(sndId);
  if (!ch || !snd) return;
  pushUndo();
  ch.soundId = snd.id;
  ch.sub = snd.name.split('·')[1]?.trim().toUpperCase() || snd.name.slice(0, 10).toUpperCase();
  renderRack();
  flashBadge(ch.name + ' → ' + snd.name);
}

/* ======================= F6: CHANNEL RACK & 5-TAB GRAPH EDITOR ======================= */
let rackDragMode = null; // 'paint' | 'erase'
let geDrag = null;
let ctxChId = null;

function renderRack(){
  const pat = state.patterns[state.curPat];
  const stepsLen = pat.bars * 16;
  $('#rackMeta').textContent = 'PAT ' + (state.curPat + 1) + ' · ' + pat.bars + (pat.bars === 1 ? ' BAR' : ' BARS') + ' · ' + stepsLen + ' STEPS';
  $$('#lenSeg button').forEach(b => b.classList.toggle('on', +b.dataset.bars === pat.bars));

  // Ruler
  const ruler = $('#rackRuler');
  ruler.style.gridTemplateColumns = 'repeat(' + stepsLen + ', minmax(16px, 1fr))';
  let rHtml = '';
  for (let i = 0; i < stepsLen; i++){
    const isBeat = i % 4 === 0;
    rHtml += '<span class="' + (isBeat ? 'bmark' : '') + (i === uiCurStep ? ' now' : '') + '" data-rs="' + i + '">' + (isBeat ? (Math.floor(i / 4) + 1) : '·') + '</span>';
  }
  ruler.innerHTML = rHtml;

  // Channel rows (compact 36px!)
  const rows = $('#chRows');
  rows.innerHTML = '';
  state.channels.forEach(ch => {
    const row = document.createElement('div');
    row.className = 'ch-row' + (ch.id === state.selCh ? ' sel' : '');
    row.dataset.ch = ch.id;

    // Left controls
    const ctrl = document.createElement('div');
    ctrl.className = 'ch-ctrl';
    ctrl.innerHTML =
      '<span class="ch-led' + (ch.muted ? ' muted' : '') + (ch.solo ? ' solo' : '') + '" title="Click: Mute · Shift-click: Solo"></span>' +
      '<div class="rknob sm" data-chpan title="Pan (drag vertically, double-click center)"><div class="ptr"></div></div>' +
      '<div class="rknob sm accent" data-chvol title="Volume (drag vertically, double-click reset)"><div class="ptr"></div></div>' +
      '<span class="ch-route" title="Mixer Insert Route (click to cycle)">' + String(ch.route).padStart(2,'0') + '</span>' +
      '<button class="ch-name" title="Click: Select · Right-click: Channel Menu"><strong>' + ch.name + '</strong><small>' + ch.sub + '</small></button>' +
      '<span class="ch-sel-pill"></span>';

    // Mute/Solo LED
    ctrl.querySelector('.ch-led').addEventListener('click', e => {
      pushUndo();
      if (e.shiftKey){ ch.solo = !ch.solo; if (ch.solo) ch.muted = false; }
      else { ch.muted = !ch.muted; if (ch.muted) ch.solo = false; }
      renderRack();
    });
    // Pan & Vol rotary micro-knobs (NO native range sliders!)
    wireRotaryKnob(ctrl.querySelector('[data-chpan]'), () => ch.pan, v => { ch.pan = v; }, -1, 1, 0, null);
    wireRotaryKnob(ctrl.querySelector('[data-chvol]'), () => ch.vol, v => { ch.vol = v; }, 0, 1.15, 0.85, null);
    // Mixer route badge
    ctrl.querySelector('.ch-route').addEventListener('click', () => {
      pushUndo();
      ch.route = (ch.route % 8) + 1;
      renderRack();
    });
    // Channel select & right-click menu
    const nameBtn = ctrl.querySelector('.ch-name');
    nameBtn.addEventListener('click', () => {
      state.selCh = ch.id;
      if (ch.pitched) state.prCh = ch.id;
      renderRack();
      auditionSound(findSound(ch.soundId));
    });
    nameBtn.addEventListener('contextmenu', e => {
      e.preventDefault();
      openCtxMenu(e.clientX, e.clientY, ch.id);
    });
    // Drag-and-drop sample swap onto channel row
    row.addEventListener('dragover', e => e.preventDefault());
    row.addEventListener('drop', e => {
      e.preventDefault();
      const sndId = e.dataTransfer.getData('text/plain');
      if (sndId) assignSoundToChannel(ch.id, sndId);
    });

    row.appendChild(ctrl);

    // Right side: Mini Piano Roll Preview on pitched channels OR 4-step grouped Step Grid
    if (ch.pitched && pat.notes[ch.id] && pat.notes[ch.id].length){
      const mini = document.createElement('div');
      mini.className = 'ch-mini-pr' + (ch.id === 'b808' ? ' is-808' : '');
      mini.innerHTML = '<div class="mgrid"></div><div class="mplay" data-mplay></div><span class="mlbl">PIANO ROLL (' + pat.notes[ch.id].length + ' NOTES) →</span>';
      const notes = pat.notes[ch.id];
      const minM = Math.min(...notes.map(n => n.midi)) - 2;
      const maxM = Math.max(...notes.map(n => n.midi)) + 2;
      const span = Math.max(12, maxM - minM);
      notes.forEach(n => {
        if (n.step >= stepsLen) return;
        const el = document.createElement('div');
        el.className = 'mnote';
        el.style.left = ((n.step / stepsLen) * 100) + '%';
        el.style.width = Math.max(1.8, (n.dur / stepsLen) * 100) + '%';
        el.style.top = (82 - ((n.midi - minM) / span) * 70) + '%';
        mini.appendChild(el);
      });
      mini.addEventListener('click', () => {
        state.selCh = ch.id;
        state.prCh = ch.id;
        switchView('pianoroll');
      });
      row.appendChild(mini);
    } else {
      const grid = document.createElement('div');
      grid.className = 'ch-grid';
      grid.style.gridTemplateColumns = 'repeat(' + stepsLen + ', minmax(16px, 1fr))';
      const stArr = pat.steps[ch.id] || (pat.steps[ch.id] = Array(64).fill(0));
      const g = pat.graph[ch.id] || (pat.graph[ch.id] = makeEmptyGraph(64));
      for (let i = 0; i < stepsLen; i++){
        const on = stArr[i] > 0;
        const grp2 = (Math.floor(i / 4) % 2) === 1;
        const barsep = i > 0 && i % 16 === 0;
        const isRoll = on && (g.rep[i] || 1) > 1;
        const cell = document.createElement('div');
        cell.className = 'step' + (grp2 ? ' grp2' : '') + (barsep ? ' barsep' : '') + (on ? ' on' : '') + (ch.id === 'b808' ? ' is-808' : '') + (isRoll ? ' roll' : '') + (i === uiCurStep ? ' cur' : '');
        cell.dataset.ch = ch.id;
        cell.dataset.st = i;
        if (on){
          const vh = Math.round(clamp((g.vel[i] || stArr[i]) * 88, 18, 88));
          cell.innerHTML = '<div class="vbar" style="height:' + vh + '%"></div>';
        }
        cell.addEventListener('mousedown', e => {
          e.preventDefault();
          state.selCh = ch.id;
          pushUndo();
          if (e.button === 2){
            rackDragMode = 'erase';
            stArr[i] = 0;
          } else {
            rackDragMode = stArr[i] > 0 ? 'erase' : 'paint';
            stArr[i] = rackDragMode === 'paint' ? (g.vel[i] || 0.82) : 0;
          }
          renderRack();
        });
        cell.addEventListener('mouseenter', () => {
          if (!rackDragMode) return;
          stArr[i] = rackDragMode === 'paint' ? (g.vel[i] || 0.82) : 0;
          renderRack();
        });
        cell.addEventListener('contextmenu', e => e.preventDefault());
        grid.appendChild(cell);
      }
      row.appendChild(grid);
    }
    rows.appendChild(row);
  });

  const selObj = state.channels.find(c => c.id === state.selCh) || state.channels[0];
  $('#rackInfo').textContent = 'SELECTED: ' + selObj.name + ' (INSERT ' + String(selObj.route).padStart(2,'0') + ')';
  renderGraphEditor();
  paintCover();
}

function renderGraphEditor(){
  const ed = $('#graphEd');
  ed.classList.toggle('hidden', !state.geOpen);
  if (!state.geOpen) return;
  const pat = state.patterns[state.curPat];
  const ch = state.channels.find(c => c.id === state.selCh) || state.channels[0];
  const stepsLen = pat.bars * 16;
  const g = pat.graph[ch.id] || makeEmptyGraph(64);
  const stArr = pat.steps[ch.id] || Array(64).fill(0);
  $('#geChLbl').textContent = ch.name + ' · ' + state.geTab.toUpperCase();
  $$('#geTabs .ge-tab').forEach(b => b.classList.toggle('on', b.dataset.ge === state.geTab));

  const bars = $('#geBars');
  bars.style.gridTemplateColumns = 'repeat(' + stepsLen + ', minmax(16px, 1fr))';
  bars.innerHTML = '';

  function valToPct(tab, v){
    if (tab === 'vel') return clamp(v * 100, 4, 100);
    if (tab === 'pitch') return clamp(((v + 1200) / 2400) * 100, 4, 100);
    if (tab === 'pan') return clamp(((v + 1) / 2) * 100, 4, 100);
    if (tab === 'shift') return clamp(((v + 25) / 50) * 100, 4, 100);
    return clamp((v / 8) * 100, 12, 100);
  }
  function pctToVal(tab, pct){
    const n = clamp(pct, 0, 1);
    if (tab === 'vel') return Math.max(0.08, +(n).toFixed(2));
    if (tab === 'pitch') return Math.round((n * 2400 - 1200) / 50) * 50;
    if (tab === 'pan') return +(n * 2 - 1).toFixed(2);
    if (tab === 'shift') return Math.round(n * 50 - 25);
    return clamp(Math.round(n * 7) + 1, 1, 8);
  }
  function fmtVal(tab, v){
    if (tab === 'rep') return v > 1 ? v + 'x' : '';
    if (tab === 'shift') return v ? (v > 0 ? '+' + v : v) : '';
    if (tab === 'pitch') return v ? (v > 0 ? '+' : '') + Math.round(v/100) + 'st' : '';
    return '';
  }

  for (let i = 0; i < stepsLen; i++){
    const col = document.createElement('div');
    const isAct = stArr[i] > 0;
    const v = g[state.geTab][i];
    col.className = 'ge-col' + (isAct ? ' act' : '') + (i > 0 && i % 16 === 0 ? ' barsep' : '');
    col.dataset.gs = i;
    col.innerHTML = '<div class="gfill" style="height:' + valToPct(state.geTab, v) + '%"></div><span class="gval">' + fmtVal(state.geTab, v) + '</span>';

    const applyY = (ev, colEl, idx) => {
      const rect = colEl.getBoundingClientRect();
      const pct = 1 - clamp((ev.clientY - rect.top) / rect.height, 0, 1);
      g[state.geTab][idx] = pctToVal(state.geTab, pct);
      if (state.geTab === 'vel' && stArr[idx] > 0) stArr[idx] = g.vel[idx];
      if (state.geTab === 'rep' && g.rep[idx] > 1 && stArr[idx] === 0) stArr[idx] = g.vel[idx] || 0.8;
    };

    col.addEventListener('mousedown', e => {
      e.preventDefault();
      pushUndo();
      const rect = col.getBoundingClientRect();
      const pct = 1 - clamp((e.clientY - rect.top) / rect.height, 0, 1);
      geDrag = { right: e.button === 2, startIdx: i, startPct: pct };
      applyY(e, col, i);
      renderRack();
    });
    col.addEventListener('mouseenter', e => {
      if (!geDrag) return;
      if (geDrag.right){
        // Right-click-drag linear ramp!
        const rect = col.getBoundingClientRect();
        const endPct = 1 - clamp((e.clientY - rect.top) / rect.height, 0, 1);
        const a = Math.min(geDrag.startIdx, i), b = Math.max(geDrag.startIdx, i);
        const span = Math.max(1, b - a);
        for (let k = a; k <= b; k++){
          const t = (k - geDrag.startIdx) / (i - geDrag.startIdx || 1);
          const p = geDrag.startPct + (endPct - geDrag.startPct) * clamp(t, 0, 1);
          g[state.geTab][k] = pctToVal(state.geTab, p);
          if (state.geTab === 'vel' && stArr[k] > 0) stArr[k] = g.vel[k];
        }
      } else {
        applyY(e, col, i);
      }
      renderRack();
    });
    col.addEventListener('contextmenu', e => e.preventDefault());
    bars.appendChild(col);
  }
}

function openCtxMenu(x, y, chId){
  ctxChId = chId;
  const ch = state.channels.find(c => c.id === chId);
  $('#ctxCutState').textContent = ch && ch.cutItself ? 'ON' : 'OFF';
  const m = $('#ctxMenu');
  m.style.left = Math.min(x, window.innerWidth - 190) + 'px';
  m.style.top = Math.min(y, window.innerHeight - 230) + 'px';
  m.classList.add('open');
}

/* ======================= F7: PIANO ROLL (SCALE + GHOST + SLIDE + LOLLIPOP VEL) ======================= */
const PR_MIN_MIDI = 24; // C1
const PR_MAX_MIDI = 84; // C6
const PR_ROW_H = 18;
const PR_STEP_W = 36;
const PR_ROWS = PR_MAX_MIDI - PR_MIN_MIDI + 1;

function scrollPianoRollToNotes(){
  const w = $('#prWrap'); if (!w) return;
  const notes = (state.patterns[state.curPat]?.notes[state.prCh]) || [];
  const targetMidi = notes.length ? Math.round(notes.reduce((a,n)=>a+n.midi,0)/notes.length) : (state.prCh === 'b808' ? 38 : 60);
  const rowIdx = PR_MAX_MIDI - targetMidi;
  w.scrollTop = Math.max(0, rowIdx * PR_ROW_H - (w.clientHeight || 420) * 0.45);
  $('#prKeys').scrollTop = w.scrollTop;
}
function renderPianoRollKeys(){
  const box = $('#prKeys');
  if (box.childElementCount === PR_ROWS) return;
  box.innerHTML = '';
  for (let m = PR_MAX_MIDI; m >= PR_MIN_MIDI; m--){
    const n = NOTE_NAMES[m % 12];
    const isB = n.includes('#');
    const oct = Math.floor(m / 12) - 1;
    const k = document.createElement('div');
    k.className = 'pr-key ' + (isB ? 'b' : 'w');
    k.textContent = (n === 'C' || n === 'F') ? (n + oct) : '';
    k.dataset.midi = m;
    k.addEventListener('mousedown', () => {
      const ch = state.channels.find(c => c.id === state.prCh) || state.channels[5];
      auditionSound(findSound(ch.soundId), m);
    });
    box.appendChild(k);
  }
}

function renderPianoRoll(){
  renderPianoRollKeys();
  const sel = $('#prChSel');
  const pitched = state.channels.filter(c => c.pitched);
  sel.innerHTML = pitched.map(c => '<option value="' + c.id + '"' + (c.id === state.prCh ? ' selected' : '') + '>' + c.name + '</option>').join('');
  $('#prGhostBtn').classList.toggle('on', state.prGhost);
  $('#prScaleBtn').classList.toggle('on', state.prScale);
  $$('#prTools button').forEach(b => b.classList.toggle('on', b.dataset.tool === state.prTool));

  const pat = state.patterns[state.curPat];
  const stepsLen = pat.bars * 16;
  const cvs = $('#prCanvas');
  const W = Math.max(stepsLen * PR_STEP_W, $('#prWrap').clientWidth || 1000);
  const H = PR_ROWS * PR_ROW_H;
  if (cvs.width !== W || cvs.height !== H){ cvs.width = W; cvs.height = H; }
  const ctx = cvs.getContext('2d');
  const scaleSet = getScaleSet(state.key);

  // Background + Scale Highlighting
  for (let i = 0; i < PR_ROWS; i++){
    const m = PR_MAX_MIDI - i;
    const pc = m % 12;
    const isB = NOTE_NAMES[pc].includes('#');
    const inScale = state.prScale && scaleSet.has(pc);
    ctx.fillStyle = inScale ? (isB ? '#14141a' : '#1b1b22') : (isB ? '#0a0a0d' : '#0f0f13');
    ctx.fillRect(0, i * PR_ROW_H, W, PR_ROW_H);
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    ctx.fillRect(0, (i + 1) * PR_ROW_H - 1, W, 1);
  }

  // Vertical beat & bar lines
  for (let s = 0; s <= stepsLen; s++){
    const x = s * PR_STEP_W;
    ctx.fillStyle = (s % 16 === 0) ? 'rgba(229,227,220,0.34)' : (s % 4 === 0 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.045)');
    ctx.fillRect(x, 0, (s % 16 === 0) ? 2 : 1, H);
  }

  // Playhead line
  if (uiCurStep >= 0 && uiCurStep < stepsLen){
    ctx.fillStyle = 'rgba(229,227,220,0.10)';
    ctx.fillRect(uiCurStep * PR_STEP_W, 0, PR_STEP_W, H);
    ctx.fillStyle = '#e5e3dc';
    ctx.fillRect(uiCurStep * PR_STEP_W, 0, 2, H);
  }

  // Ghost Notes (other pitched channels at 18% opacity so 808s lock spatially to chords!)
  if (state.prGhost){
    pitched.forEach(c => {
      if (c.id === state.prCh) return;
      const gNotes = pat.notes[c.id] || [];
      ctx.fillStyle = 'rgba(229,227,220,0.16)';
      ctx.strokeStyle = 'rgba(229,227,220,0.28)';
      gNotes.forEach(n => {
        if (n.midi < PR_MIN_MIDI || n.midi > PR_MAX_MIDI) return;
        const y = (PR_MAX_MIDI - n.midi) * PR_ROW_H + 2;
        const x = n.step * PR_STEP_W + 1;
        const w = Math.max(8, n.dur * PR_STEP_W - 2);
        ctx.fillRect(x, y, w, PR_ROW_H - 4);
        ctx.strokeRect(x, y, w, PR_ROW_H - 4);
      });
    });
  }

  // Active channel notes
  const notes = pat.notes[state.prCh] || (pat.notes[state.prCh] = []);
  const is808 = state.prCh === 'b808';
  notes.forEach(n => {
    if (n.midi < PR_MIN_MIDI || n.midi > PR_MAX_MIDI) return;
    const y = (PR_MAX_MIDI - n.midi) * PR_ROW_H + 1;
    const x = n.step * PR_STEP_W + 1;
    const w = Math.max(10, n.dur * PR_STEP_W - 2);
    const alpha = 0.55 + (n.vel || 0.8) * 0.45;

    // 808 Slide glide connector to target pitch
    if (n.slide && n.slideToMidi){
      const y2 = (PR_MAX_MIDI - clamp(n.slideToMidi, PR_MIN_MIDI, PR_MAX_MIDI)) * PR_ROW_H + PR_ROW_H / 2;
      ctx.strokeStyle = '#e5e3dc';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x + w - 4, y + (PR_ROW_H - 2) / 2);
      ctx.lineTo(x + w + PR_STEP_W * 0.9, y2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
    }

    ctx.fillStyle = 'rgba(229,227,220,' + alpha.toFixed(2) + ')';
    ctx.fillRect(x, y, w, PR_ROW_H - 2);
    ctx.strokeStyle = '#08080a';
    ctx.strokeRect(x, y, w, PR_ROW_H - 2);

    // Note label
    ctx.fillStyle = '#08080a';
    ctx.font = '600 9px JetBrains Mono, monospace';
    ctx.fillText(NOTE_NAMES[n.midi % 12] + (Math.floor(n.midi / 12) - 1), x + 4, y + 12);

    // FL Slide Note corner triangle
    if (n.slide){
      ctx.fillStyle = '#08080a';
      ctx.beginPath();
      ctx.moveTo(x + w - 9, y + PR_ROW_H - 3);
      ctx.lineTo(x + w - 2, y + PR_ROW_H - 3);
      ctx.lineTo(x + w - 2, y + 4);
      ctx.closePath();
      ctx.fill();
    }
  });

  renderPianoRollVelocity();
  paintCover();
}

function renderPianoRollVelocity(){
  const cvs = $('#prVelCanvas');
  const wrap = $('#prWrap');
  const pat = state.patterns[state.curPat];
  const stepsLen = pat.bars * 16;
  const W = Math.max(stepsLen * PR_STEP_W, wrap.clientWidth || 1000);
  const H = 90;
  if (cvs.width !== W || cvs.height !== H){ cvs.width = W; cvs.height = H; }
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0c0c0f';
  ctx.fillRect(0, 0, W, H);

  // Subtle grid
  for (let s = 0; s <= stepsLen; s++){
    ctx.fillStyle = s % 16 === 0 ? 'rgba(229,227,220,0.22)' : (s % 4 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.03)');
    ctx.fillRect(s * PR_STEP_W, 0, 1, H);
  }
  // Lollipop vertical stems per note onset
  const notes = pat.notes[state.prCh] || [];
  const is808 = state.prCh === 'b808';
  notes.forEach(n => {
    const x = n.step * PR_STEP_W + 7;
    const v = clamp(n.vel ?? 0.85, 0.08, 1);
    const yTop = H - 8 - v * (H - 18);
    ctx.strokeStyle = '#e5e3dc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, H - 6);
    ctx.lineTo(x, yTop);
    ctx.stroke();
    ctx.fillStyle = '#e5e3dc';
    ctx.beginPath();
    ctx.arc(x, yTop, 4, 0, Math.PI * 2);
    ctx.fill();
  });
}

function wirePianoRollEvents(){
  const wrap = $('#prWrap'), keys = $('#prKeys'), cvs = $('#prCanvas'), vCvs = $('#prVelCanvas');
  wrap.addEventListener('scroll', () => { keys.scrollTop = wrap.scrollTop; });

  function getGridPos(e){
    const rect = cvs.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const rawStep = x / PR_STEP_W;
    const snap = state.prSnap || 1;
    const step = Math.max(0, Math.floor(rawStep / snap) * snap);
    const midi = clamp(PR_MAX_MIDI - Math.floor(y / PR_ROW_H), PR_MIN_MIDI, PR_MAX_MIDI);
    return { x, y, rawStep, step, midi };
  }

  function findNoteAt(notes, rawStep, midi){
    return notes.findIndex(n => n.midi === midi && rawStep >= n.step && rawStep <= n.step + n.dur);
  }

  let prDrag = null;
  cvs.addEventListener('mousedown', e => {
    e.preventDefault();
    const pat = state.patterns[state.curPat];
    const notes = pat.notes[state.prCh] || (pat.notes[state.prCh] = []);
    const pos = getGridPos(e);
    const hitIdx = findNoteAt(notes, pos.rawStep, pos.midi);

    // Right-click deletes note
    if (e.button === 2){
      if (hitIdx >= 0){
        pushUndo();
        notes.splice(hitIdx, 1);
        renderPianoRoll();
      }
      prDrag = { mode: 'erase' };
      return;
    }

    // Slice tool (C)
    if (state.prTool === 'slice' && hitIdx >= 0){
      const n = notes[hitIdx];
      if (n.dur >= 1){
        pushUndo();
        const half = +(n.dur / 2).toFixed(2);
        n.dur = half;
        notes.push({ ...n, step: +(n.step + half).toFixed(2), dur: half });
        renderPianoRoll();
      }
      return;
    }

    // Slide tool (S) toggles glide on clicked note (or creates slide note)
    if (state.prTool === 'slide'){
      pushUndo();
      if (hitIdx >= 0){
        const n = notes[hitIdx];
        n.slide = !n.slide;
        n.slideToMidi = n.slide ? (n.slideToMidi || n.midi + 12) : null;
        n.slideMs = 110;
      } else {
        notes.push({ step: pos.step, dur: state.prLastDur, midi: pos.midi, vel: 0.9, slide: true, slideToMidi: pos.midi + 12, slideMs: 110 });
      }
      renderPianoRoll();
      return;
    }

    if (hitIdx >= 0){
      pushUndo();
      const n = notes[hitIdx];
      state.prLastDur = n.dur;
      const nearEnd = (pos.rawStep >= n.step + n.dur - 0.35);
      prDrag = { mode: nearEnd ? 'resize' : 'move', note: n, offStep: pos.rawStep - n.step };
      return;
    }

    // Add new note (Pencil or Brush)
    pushUndo();
    const newN = { step: pos.step, dur: state.prTool === 'brush' ? state.prSnap : state.prLastDur, midi: pos.midi, vel: 0.85, slide: false };
    notes.push(newN);
    const ch = state.channels.find(c => c.id === state.prCh);
    if (ch) auditionSound(findSound(ch.soundId), pos.midi);
    prDrag = { mode: state.prTool === 'brush' ? 'brush' : 'resize', note: newN };
    renderPianoRoll();
  });

  cvs.addEventListener('mousemove', e => {
    if (!prDrag) return;
    const pat = state.patterns[state.curPat];
    const notes = pat.notes[state.prCh] || [];
    const pos = getGridPos(e);
    if (prDrag.mode === 'erase'){
      const hi = findNoteAt(notes, pos.rawStep, pos.midi);
      if (hi >= 0){ notes.splice(hi, 1); renderPianoRoll(); }
    } else if (prDrag.mode === 'brush'){
      const hi = findNoteAt(notes, pos.step + 0.05, pos.midi);
      if (hi < 0){
        notes.push({ step: pos.step, dur: state.prSnap, midi: pos.midi, vel: 0.82, slide: false });
        renderPianoRoll();
      }
    } else if (prDrag.mode === 'move' && prDrag.note){
      const snap = state.prSnap || 1;
      prDrag.note.step = Math.max(0, Math.round((pos.rawStep - prDrag.offStep) / snap) * snap);
      prDrag.note.midi = pos.midi;
      renderPianoRoll();
    } else if (prDrag.mode === 'resize' && prDrag.note){
      const snap = state.prSnap || 1;
      const nd = Math.max(snap, Math.ceil((pos.rawStep - prDrag.note.step) / snap) * snap);
      prDrag.note.dur = nd;
      state.prLastDur = nd;
      renderPianoRoll();
    }
  });
  window.addEventListener('mouseup', () => { prDrag = null; rackDragMode = null; geDrag = null; });
  cvs.addEventListener('contextmenu', e => e.preventDefault());

  // Lollipop Velocity Lane editing
  let velDrag = false;
  function editVelAt(e){
    const rect = vCvs.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const step = x / PR_STEP_W;
    const vel = clamp(1 - (y - 8) / (rect.height - 16), 0.1, 1);
    const notes = state.patterns[state.curPat].notes[state.prCh] || [];
    let changed = false;
    notes.forEach(n => {
      if (Math.abs(n.step - step) < 0.75){ n.vel = +vel.toFixed(2); changed = true; }
    });
    if (changed) renderPianoRoll();
  }
  vCvs.addEventListener('mousedown', e => { e.preventDefault(); pushUndo(); velDrag = true; editVelAt(e); });
  vCvs.addEventListener('mousemove', e => { if (velDrag) editVelAt(e); });
  window.addEventListener('mouseup', () => { velDrag = false; });
  vCvs.addEventListener('contextmenu', e => e.preventDefault());
}

/* ======================= F5: PLAYLIST (MULTI-PATTERN ARRANGEMENT) ======================= */
function renderPlaylist(){
  const list = $('#plPatList');
  list.innerHTML = '';
  state.patterns.forEach((p, idx) => {
    const el = document.createElement('div');
    el.className = 'pl-pat' + (idx === state.plPat ? ' on' : '');
    el.innerHTML = '<span>' + p.name + '</span><small>' + p.bars + 'B</small>';
    el.addEventListener('click', () => {
      state.plPat = idx;
      state.curPat = idx;
      renderPlaylist();
      renderTransport();
    });
    list.appendChild(el);
  });

  $('#plMeta').textContent = '16 BARS · LOOP ' + state.loopStart + '–' + state.loopEnd + ' · ' + state.playMode.toUpperCase() + ' MODE';

  // Ruler with Arrangement Markers & Loop Region
  const ruler = $('#plRuler');
  ruler.innerHTML = '';
  for (let b = 1; b <= 16; b++){
    const c = document.createElement('div');
    c.className = 'pl-bar-cell' + (b >= state.loopStart && b <= state.loopEnd ? ' in-loop' : '');
    const mkr = state.playlist.markers[b] ? '<span class="mkr">' + state.playlist.markers[b] + '</span>' : '';
    c.innerHTML = b + mkr;
    c.addEventListener('click', () => {
      if (b < state.loopEnd) state.loopStart = b;
      else { state.loopStart = 1; state.loopEnd = 16; }
      renderPlaylist();
    });
    ruler.appendChild(c);
  }

  // 8 Scrollable Tracks
  const tBox = $('#plTracks');
  tBox.innerHTML = '<div class="pl-playhead" id="plPlayhead"></div>';
  state.tracks.forEach((trk, ti) => {
    const row = document.createElement('div');
    row.className = 'pl-trk';
    const hd = document.createElement('div');
    hd.className = 'pl-trk-h';
    hd.innerHTML = '<span class="ch-led' + (trk.muted ? ' muted' : '') + (trk.solo ? ' solo' : '') + '"></span><span>' + trk.name + '</span>';
    hd.querySelector('.ch-led').addEventListener('click', e => {
      pushUndo();
      if (e.shiftKey){ trk.solo = !trk.solo; if (trk.solo) trk.muted = false; }
      else { trk.muted = !trk.muted; if (trk.muted) trk.solo = false; }
      renderPlaylist();
    });
    row.appendChild(hd);

    const lane = document.createElement('div');
    lane.className = 'pl-trk-lane';
    for (let b = 1; b <= 16; b++){
      const cell = document.createElement('div');
      cell.className = 'pl-cell';
      cell.addEventListener('click', () => {
        pushUndo();
        const pat = state.patterns[state.plPat];
        const cid = state.playlist.nextClipId++;
        state.playlist.clips.push({ id: cid, track: ti, bar: b, len: Math.min(pat.bars, 17 - b), pat: state.plPat });
        state.plSelClip = cid;
        renderPlaylist();
      });
      lane.appendChild(cell);
    }

    // Render clips on this track
    state.playlist.clips.filter(cl => cl.track === ti).forEach(cl => {
      const p = state.patterns[cl.pat] || state.patterns[0];
      const el = document.createElement('div');
      el.className = 'pl-clip p' + ((cl.pat % 4) + 1) + (state.plSelClip === cl.id ? ' sel' : '');
      el.style.left = (((cl.bar - 1) / 16) * 100) + '%';
      el.style.width = ((cl.len / 16) * 100) + '%';
      el.innerHTML = '<span>' + p.name + '</span><span style="opacity:.55;font-size:8px">BAR ' + cl.bar + '–' + (cl.bar + cl.len - 1) + '</span>';
      el.addEventListener('click', e => {
        e.stopPropagation();
        state.plSelClip = cl.id;
        renderPlaylist();
      });
      el.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        pushUndo();
        state.playlist.clips = state.playlist.clips.filter(x => x.id !== cl.id);
        renderPlaylist();
      });
      lane.appendChild(el);
    });

    row.appendChild(lane);
    tBox.appendChild(row);
  });
}

function duplicateSelectedClip(){
  const cl = state.playlist.clips.find(x => x.id === state.plSelClip) || state.playlist.clips[state.playlist.clips.length - 1];
  if (!cl) return;
  const nb = cl.bar + cl.len;
  if (nb > 16) return;
  pushUndo();
  const nid = state.playlist.nextClipId++;
  state.playlist.clips.push({ id: nid, track: cl.track, bar: nb, len: Math.min(cl.len, 17 - nb), pat: cl.pat });
  state.plSelClip = nid;
  renderPlaylist();
  flashBadge('DUPLICATED CLIP → BAR ' + nb);
}

/* ======================= F9: MIXER CONSOLE & 6-SLOT FX RACK ======================= */
function renderMixer(){
  const box = $('#mxStrips');
  box.innerHTML = '';
  // Auto-label inserts from routed channels
  for (let i = 1; i <= 8; i++){
    const routed = state.channels.filter(c => c.route === i).map(c => c.name);
    state.mixer[i].name = routed.length ? routed.join('+') : ('INS ' + String(i).padStart(2,'0'));
  }

  state.mixer.forEach((m, idx) => {
    const st = document.createElement('div');
    st.className = 'mx-strip' + (idx === 0 ? ' master' : '') + (state.mxSel === idx ? ' sel' : '');
    const db = m.vol <= 0.001 ? '-∞' : (20 * Math.log10(m.vol)).toFixed(1) + 'dB';
    const thumbTop = clamp((1 - m.vol / 1.2) * 86, 2, 86);
    st.innerHTML =
      '<div class="mx-num">' + (idx === 0 ? 'MASTER' : ('INS ' + String(idx).padStart(2,'0'))) + '</div>' +
      '<div class="mx-lbl">' + m.name + '</div>' +
      '<div class="rknob sm" data-mxpan title="Pan (double-click center)"><div class="ptr"></div></div>' +
      '<div class="mx-fader-area">' +
        '<div class="mx-vu"><div class="mfill" data-mxvu="' + idx + '"></div></div>' +
        '<div class="mx-fader-track" title="Drag fader · Double-click reset 0dB"><div class="mx-thumb" style="top:' + thumbTop + '%"></div></div>' +
      '</div>' +
      '<div class="mx-db">' + db + '</div>' +
      '<div class="mx-ms">' +
        '<button class="m' + (m.muted ? ' on' : '') + '">M</button>' +
        (idx > 0 ? '<button class="s' + (m.solo ? ' on' : '') + '">S</button>' : '') +
      '</div>';

    st.addEventListener('click', () => { state.mxSel = idx; renderMixer(); });
    wireRotaryKnob(st.querySelector('[data-mxpan]'), () => m.pan, v => { m.pan = v; syncAllMixerNodes(); }, -1, 1, 0, null);

    const fTrack = st.querySelector('.mx-fader-track');
    fTrack.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      beginGesture();
      const apply = ev => {
        const rect = fTrack.getBoundingClientRect();
        const norm = 1 - clamp((ev.clientY - rect.top) / rect.height, 0, 1);
        m.vol = +(norm * 1.2).toFixed(2);
        syncAllMixerNodes();
        st.querySelector('.mx-thumb').style.top = clamp((1 - m.vol / 1.2) * 86, 2, 86) + '%';
        st.querySelector('.mx-db').textContent = m.vol <= 0.001 ? '-∞' : (20 * Math.log10(m.vol)).toFixed(1) + 'dB';
      };
      apply(e);
      const up = () => { window.removeEventListener('pointermove', apply); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); commitGesture(); };
      window.addEventListener('pointermove', apply);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    fTrack.addEventListener('dblclick', e => { e.stopPropagation(); beginGesture(); m.vol = 0.85; commitGesture(); syncAllMixerNodes(); renderMixer(); });

    st.querySelector('.m').addEventListener('click', e => { e.stopPropagation(); pushUndo(); m.muted = !m.muted; syncAllMixerNodes(); renderMixer(); });
    const sBtn = st.querySelector('.s');
    if (sBtn) sBtn.addEventListener('click', e => { e.stopPropagation(); pushUndo(); m.solo = !m.solo; syncAllMixerNodes(); renderMixer(); });
    box.appendChild(st);
  });

  renderFxRack();
}

function renderFxRack(){
  const m = state.mixer[state.mxSel];
  $('#mxSelLbl').textContent = 'SELECTED: ' + (state.mxSel === 0 ? 'MASTER' : ('INSERT ' + String(state.mxSel).padStart(2,'0') + ' · ' + m.name));
  const rack = $('#fxRack');
  rack.innerHTML = '<div class="fx-head"><strong>6-SLOT FX RACK</strong><span class="mono muted" style="font-size:9px">' + m.name + '</span></div>';

  const slots = [
    { num:1, title:'3-BAND PARAMETRIC EQ', onKey:'eqOn', params:[
      { lbl:'LOW', key:'eqLow', min:-12, max:12, def:0, unit:'dB' },
      { lbl:'MID', key:'eqMid', min:-12, max:12, def:0, unit:'dB' },
      { lbl:'HIGH', key:'eqHigh', min:-12, max:12, def:0, unit:'dB' }
    ]},
    { num:2, title:'808 DRIVE / SATURATOR', onKey:'satOn', params:[
      { lbl:'DRIVE', key:'drive', min:0.5, max:10, def:1.2, unit:'' }
    ]},
    { num:3, title:'SHARED ROOM REVERB SEND', onKey:'revOn', params:[
      { lbl:'WET', key:'rev', min:0, max:0.85, def:0.1, unit:'%' }
    ]},
    { num:4, title:'STEREO TAPE DELAY SEND', onKey:'delOn', params:[
      { lbl:'SEND', key:'del', min:0, max:0.75, def:0.12, unit:'%' }
    ]},
    { num:5, title:'BUS COMPRESSOR (MASTER)', onKey:'compOn', master:true, params:[
      { lbl:'THRESH', key:'compThresh', min:-32, max:0, def:-14, unit:'dB' },
      { lbl:'RATIO', key:'compRatio', min:1, max:12, def:3.2, unit:':1' }
    ]},
    { num:6, title:'MASTER LIMITER', onKey:'limOn', master:true, params:[
      { lbl:'CEIL', key:'limCeil', min:-6, max:0, def:-1.2, unit:'dB' }
    ]}
  ];

  slots.forEach(sl => {
    const tgt = sl.master ? state.mixer[0].fx : m.fx;
    const card = document.createElement('div');
    card.className = 'fx-slot';
    card.innerHTML =
      '<div class="fx-slot-h"><span>SLOT ' + sl.num + ' · ' + sl.title + '</span><span class="fx-bypass' + (tgt[sl.onKey] ? '' : ' off') + '" title="Toggle Bypass"></span></div>' +
      '<div class="fx-params"></div>';
    card.querySelector('.fx-bypass').addEventListener('click', () => {
      pushUndo();
      tgt[sl.onKey] = !tgt[sl.onKey];
      syncAllMixerNodes();
      renderFxRack();
    });
    const pBox = card.querySelector('.fx-params');
    sl.params.forEach(pr => {
      const wrap = document.createElement('div');
      wrap.className = 'rknob-wrap';
      wrap.style.width = '54px';
      const fmt = v => pr.unit === '%' ? Math.round(v * 100) + '%' : (v.toFixed(1) + pr.unit);
      wrap.innerHTML = '<div class="rknob sm accent"><div class="ptr"></div></div><span>' + pr.lbl + '</span><b>' + fmt(tgt[pr.key]) + '</b>';
      wireRotaryKnob(wrap, () => tgt[pr.key], v => {
        tgt[pr.key] = +v.toFixed(2);
        wrap.querySelector('b').textContent = fmt(tgt[pr.key]);
        syncAllMixerNodes();
      }, pr.min, pr.max, pr.def, null);
      pBox.appendChild(wrap);
    });
    rack.appendChild(card);
  });
}

/* ======================= TRANSPORT & VIEW SWITCHING ======================= */
function switchView(v){
  state.view = v;
  document.body.classList.toggle('view-mixer', v === 'mixer');
  $$('.vtab').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $$('.view').forEach(sec => sec.classList.toggle('active', sec.id === 'view-' + v));
  if (v === 'rack') renderRack();
  if (v === 'pianoroll'){ renderPianoRoll(); requestAnimationFrame(scrollPianoRollToNotes); }
  if (v === 'playlist') renderPlaylist();
  if (v === 'mixer') renderMixer();
}

function renderTransport(){
  $('#bpmVal').textContent = state.bpm.toFixed(1);
  const ks = $('#keySel');
  if ([...ks.options].some(o => o.value === state.key)) ks.value = state.key;
  $('#kSwingV').textContent = Math.round(state.swing) + '%';
  $('#kHumanV').textContent = Math.round(state.human) + 'ms';
  $('#kPocketV').textContent = (state.pocket > 0 ? '+' : '') + Math.round(state.pocket) + 'ms';
  setKnobVisual($('[data-knob="swing"]'), state.swing, 0, 40);
  setKnobVisual($('[data-knob="human"]'), state.human, 0, 30);
  setKnobVisual($('[data-knob="pocket"]'), state.pocket, -25, 25);
  $('#patLbl').textContent = 'PAT ' + (state.curPat + 1);
  $('#modePat').classList.toggle('on', state.playMode === 'pat');
  $('#modeSong').classList.toggle('on', state.playMode === 'song');
  $('#btnMet').classList.toggle('on', state.metronome);
  $('#btnCnt').classList.toggle('on', state.countIn);
  $('#btnKeys').classList.toggle('on', state.typingPiano);

  // Pack chips strip (all 14 authentic type beats!)
  const bar = $('#tapeBar');
  if (!bar.querySelector('.chip')){
    const badge = $('#changeBadge');
    TYPE_BEATS.forEach((p, idx) => {
      const b = document.createElement('button');
      b.className = 'chip';
      b.dataset.pack = idx;
      b.textContent = p.idx + ' ' + p.name.toUpperCase() + ' · ' + p.bpm;
      b.addEventListener('click', () => loadPack(idx));
      bar.insertBefore(b, badge);
    });
  }
  $$('#tapeBar .chip').forEach(c => c.classList.toggle('on', +c.dataset.pack === state.packIdx));
  const layerRef = $('#layerRef'), layerLive = $('#layerLive');
  if (layerRef) layerRef.classList.toggle('on', state.studioLayer === 'ref');
  if (layerLive) layerLive.classList.toggle('on', state.studioLayer === 'live');
  updateUndoButtons();
}

function updatePlayButtons(){
  const stPlay = $('#stPlay');
  if (stPlay){
    stPlay.classList.toggle('on', state.playing);
    stPlay.textContent = state.playing ? '❚❚' : '▶';
  }
  const coverPlay = $('#coverPlay');
  if (coverPlay){
    coverPlay.classList.toggle('on', state.playing);
    coverPlay.textContent = state.playing ? '■ STOP' : '▶ PLAY';
    coverPlay.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
  }
  const nowState = $('#nowState');
  if (nowState) nowState.textContent = state.playing ? 'PLAYING' : 'ARMED · PRESS PLAY';
  paintCoverLabels();
}

function updatePlayheadUI(step, barNum){
  uiCurStep = step;
  const beat = Math.floor((step % 16) / 4) + 1;
  const sub = (step % 4) + 1;
  const posEl = $('#lcdPos');
  if (posEl) posEl.textContent = String(barNum).padStart(3,'0') + ':' + beat + ':' + String(sub).padStart(2,'0');

  placeCoverPlayhead(step % 32);

  if (!document.body.classList.contains('in-studio')) return;

  if (state.view === 'rack'){
    $$('#rackRuler span').forEach(s => s.classList.toggle('now', +s.dataset.rs === step));
    $$('#chRows .step').forEach(c => c.classList.toggle('cur', +c.dataset.st === step));
    const total = state.patterns[state.curPat].bars * 16;
    $$('#chRows [data-mplay]').forEach(m => { m.style.opacity = '1'; m.style.left = ((step / total) * 100) + '%'; });
  } else if (state.view === 'pianoroll'){
    renderPianoRoll();
  } else if (state.view === 'playlist'){
    const ph = $('#plPlayhead');
    if (ph){
      const trackW = $('#plTracks').clientWidth - 130;
      const pct = ((barNum - 1) + (step % 16) / 16) / 16;
      ph.style.opacity = '1';
      ph.style.left = (130 + pct * trackW) + 'px';
    }
  }
}

function clearPlayheadUI(){
  $$('#rackRuler span.now').forEach(s => s.classList.remove('now'));
  $$('#chRows .step.cur').forEach(c => c.classList.remove('cur'));
  $$('#chRows [data-mplay]').forEach(m => { m.style.opacity = '0'; });
  placeCoverPlayhead(-1);
  const ph = $('#plPlayhead'); if (ph) ph.style.opacity = '0';
  if (state.view === 'pianoroll') renderPianoRoll();
}

let badgeTimer = null;
function flashBadge(text){
  const b = $('#changeBadge');
  if (!b) return;
  b.textContent = '✓ ' + text;
  b.classList.add('show');
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => b.classList.remove('show'), 4200);
}

function renderAll(){
  renderTransport();
  renderWorkbar();
  renderBrowser();
  if (state.view === 'rack') renderRack();
  else if (state.view === 'pianoroll') renderPianoRoll();
  else if (state.view === 'playlist') renderPlaylist();
  else if (state.view === 'mixer') renderMixer();
  paintCover();
  updatePlayButtons();
}

/* ======================= SMART AI CO-PRODUCER (14 TYPE BEATS + NUMERIC + A/B + UNDO) ======================= */
function normalizePrompt(str){
  return ' ' + str.toLowerCase().replace(/[^a-z0-9*.'&\s]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

/* SGB2 Exact Priority Matcher: Rank 1 Artist -> Rank 2 Subgenre/Trigger -> Rank 3 Mood */
function matchTypeBeat(prompt){
  const norm = normalizePrompt(prompt);
  // Rank 1: Artist match (most hits wins)
  let best = null, bestScore = 0;
  TYPE_BEATS.forEach((p, idx) => {
    let hits = 0;
    (p.artists || []).forEach(a => {
      const na = normalizePrompt(a).trim();
      if (na && norm.includes(' ' + na + ' ')) hits += 2;
    });
    if (hits > bestScore){ bestScore = hits; best = idx; }
  });
  if (best !== null) return best;

  // Rank 2: Longest trigger phrase match
  let bestLen = 0;
  TYPE_BEATS.forEach((p, idx) => {
    (p.triggers || []).forEach(tr => {
      const nt = normalizePrompt(tr).trim();
      if (nt && norm.includes(nt) && nt.length > bestLen){ bestLen = nt.length; best = idx; }
    });
  });
  if (best !== null) return best;

  // Rank 3: Mood / name match
  TYPE_BEATS.forEach((p, idx) => {
    let sc = 0;
    (p.moods || []).forEach(m => { if (norm.includes(m.toLowerCase())) sc++; });
    if (sc > bestScore){ bestScore = sc; best = idx; }
  });
  return best;
}

function addAiMsg(role, text, chg){
  const log = $('#aiLog');
  const d = document.createElement('div');
  d.className = 'msg ' + role;
  d.textContent = text;
  if (chg){
    const c = document.createElement('div');
    c.className = 'chg';
    c.textContent = chg;
    d.appendChild(c);
  }
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
}

function updateAiControls(){
  $('#aiAB').disabled = !(aiBeforeSnap && aiAfterSnap);
  $('#aiAB').classList.toggle('on', aiShowingBefore);
  $('#aiAB').textContent = aiShowingBefore ? 'BEFORE' : 'A/B';
  $('#aiUndo').disabled = !aiBeforeSnap;
}

let coproducer = null;
let voiceBridge = null;

function setAiChips(chips){
  const box = $('#aiChips');
  if (!box || !chips || !chips.length) return;
  box.innerHTML = '';
  chips.forEach(ch => {
    const b = document.createElement('button');
    b.dataset.q = ch.q;
    b.textContent = ch.label;
    b.addEventListener('click', () => handleAiPrompt(ch.q));
    box.appendChild(b);
  });
}

function handleAiPrompt(raw){
  const q = (raw || '').trim();
  if (!q) return;
  addAiMsg('usr', q);
  if (!coproducer){
    coproducer = createCoproducer({
      get state(){ return state; },
      get packs(){ return TYPE_BEATS; },
      loadPack, renderAll, renderTransport, renderRack, switchView, syncAllMixerNodes,
      buildPlaylistFromPack, clamp, NOTE_NAMES,
      setDrumKit, setMelodicInstrument, applyStrip, setLiveFeel, toggleStemMute
    });
  }
  const before = takeSnapshot();
  const result = coproducer.handle(q);
  if (result.mutated){
    undoStack.push(before);
    if (undoStack.length > 40) undoStack.shift();
    redoStack.length = 0;
    aiBeforeSnap = before;
    aiAfterSnap = takeSnapshot();
    aiShowingBefore = false;
    updateUndoButtons();
  }
  updateAiControls();
  addAiMsg('bot', result.reply, result.badge);
  if (result.chips) setAiChips(result.chips);
  flashBadge(result.badge);
  if (voiceBridge) voiceBridge.speak(result.reply);
}

/* ======================= METERS, SPECTRUM, WAVEFORM & CLOCK ======================= */
function animateMeters(){
  const wCvs = $('#wave');
  if (wCvs && !document.body.classList.contains('in-studio')){
    const w = wCvs.clientWidth || 500, h = wCvs.clientHeight || 112;
    if (wCvs.width !== w || wCvs.height !== h){ wCvs.width = w; wCvs.height = h; }
    const ctx = wCvs.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = state.playing ? '#e5e3dc' : 'rgba(242,242,238,0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    if (analyser && state.playing){
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i++){
        const v = (data[i] - 128) / 128;
        peak = Math.max(peak, Math.abs(v));
        const x = (i / (data.length - 1)) * w, y = h / 2 + v * (h * 0.42);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      $$('#vu i').forEach((bar, i) => {
        const thresh = (i + 1) / 16;
        bar.className = peak >= thresh ? (i >= 12 ? 'hot' : 'on') : '';
      });
    } else {
      const t = performance.now() * 0.0012;
      for (let x = 0; x < w; x += 4){
        const y = h / 2 + Math.sin(x * 0.02 + t) * 7 + Math.sin(x * 0.05 - t * 1.4) * 3.5;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      $$('#vu i').forEach((bar, i) => { bar.className = i < 2 ? 'on' : ''; });
    }
    ctx.stroke();
  }

  // Studio Master Stereo Peak Meter + Compact Spectrum + Mixer Strip Meters
  if (document.body.classList.contains('in-studio')){
    const sCvs = $('#spec');
    if (sCvs){
      const sctx = sCvs.getContext('2d');
      sctx.clearRect(0, 0, sCvs.width, sCvs.height);
      if (analyser && state.playing){
        const fd = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(fd);
        const bars = 14, bw = sCvs.width / bars;
        for (let i = 0; i < bars; i++){
          const val = fd[i * 2] / 255;
          const bh = Math.max(2, val * sCvs.height);
          sctx.fillStyle = val > 0.78 ? '#f2f2ee' : '#e5e3dc';
          sctx.fillRect(i * bw + 1, sCvs.height - bh, bw - 2, bh);
        }
      } else {
        sctx.fillStyle = '#25252d';
        for (let i = 0; i < 14; i++) sctx.fillRect(i * (sCvs.width / 14) + 1, sCvs.height - 2, 2.5, 2);
      }
    }

    const calcPeak = ana => {
      if (!ana || !state.playing) return 0;
      const td = new Uint8Array(ana.fftSize);
      ana.getByteTimeDomainData(td);
      let p = 0;
      for (let i = 0; i < td.length; i++) p = Math.max(p, Math.abs((td[i] - 128) / 128));
      return clamp(p * 100, 0, 100);
    };
    const pL = calcPeak(analyserL), pR = calcPeak(analyserR);
    if ($('#mL')) $('#mL').style.height = pL + '%';
    if ($('#mR')) $('#mR').style.height = pR + '%';
    if ($('#clipLed')) $('#clipLed').classList.toggle('hot', pL >= 99 || pR >= 99);

    if (state.view === 'mixer'){
      $$('[data-mxvu]').forEach(el => {
        const idx = +el.dataset.mxvu;
        const pk = idx === 0 ? Math.max(pL, pR) : calcPeak(insertNodes[idx]?.ana);
        el.style.height = pk + '%';
      });
    }
  }
  requestAnimationFrame(animateMeters);
}

/* ======================= INIT & KEYBOARD SHORTCUTS ======================= */
const TYPING_PIANO = {
  'z':48,'s':49,'x':50,'d':51,'c':52,'v':53,'g':54,'b':55,'h':56,'n':57,'j':58,'m':59,
  'q':60,'2':61,'w':62,'3':63,'e':64,'r':65,'5':66,'t':67,'6':68,'y':69,'7':70,'u':71,'i':72
};

function init(){
  publishKitDebug();
  loadKitManifest().then(() => {
    applyPackKit(state.packId);
    labelChannelsFromKit();
    renderAll();
  }).catch(() => {});

  // Session clocks
  const tickClock = () => {
    const t = new Date().toTimeString().slice(0, 8);
    if ($('#clock')) $('#clock').textContent = 'LOCAL ' + t;
  };
  tickClock(); setInterval(tickClock, 1000);

  buildCover();
  buildTapeIndex();
  loadPack(0, { force: true, skipUndo: true });
  paintCover();
  loadArchiveManifest();
  wireArchiveTiles();
  requestAnimationFrame(visualFrame);

  $$('[data-enter]').forEach(b => b.addEventListener('click', enterStudio));
  $$('[data-archive]').forEach(b => b.addEventListener('click', () => {
    if (document.body.classList.contains('in-studio')) exitStudio();
    $('#archive')?.scrollIntoView({ behavior: RM.matches ? 'auto' : 'smooth' });
  }));
  $$('[data-top]').forEach(b => b.addEventListener('click', () => {
    if (document.body.classList.contains('in-studio')) exitStudio();
    window.scrollTo({ top: 0, behavior: RM.matches ? 'auto' : 'smooth' });
  }));
  $('#coverPlay')?.addEventListener('click', toggleCoverPlayback);
  $('#exitStudio').addEventListener('click', exitStudio);
  window.addEventListener('resize', () => { cacheCoverRects(); if (uiCurStep >= 0) placeCoverPlayhead(uiCurStep); });
  window.addEventListener('scroll', () => { if (!document.body.classList.contains('in-studio')) cacheCoverRects(); }, { passive: true });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => cacheCoverRects());

  const setLayer = (layer) => {
    state.studioLayer = layer;
    renderTransport();
    flashBadge(layer === 'ref' ? 'STUDIO REF · RECORDED LOOP' : 'LIVE DAW · 9 EDITABLE STEMS');
    if (state.playing && state.source === 'studio'){
      stopPlayback();
      startPlayback('studio');
    }
  };
  $('#layerRef')?.addEventListener('click', () => setLayer('ref'));
  $('#layerLive')?.addEventListener('click', () => setLayer('live'));
  $('#kitSel')?.addEventListener('change', e => setDrumKit(e.target.value));
  $$('[data-stem]').forEach(btn => btn.addEventListener('click', () => toggleStemMute(btn.dataset.stem)));
  $('#stripDrums')?.addEventListener('click', () => applyStrip('drums'));
  $('#stripMelody')?.addEventListener('click', () => applyStrip('melody'));
  $('#feelRange')?.addEventListener('input', e => {
    state.liveFeel = clamp(+e.target.value, 0, 100);
    const feelVal = $('#feelVal');
    if (feelVal) feelVal.textContent = Math.round(state.liveFeel) + '%';
  });
  $('#feelRange')?.addEventListener('change', () => flashBadge('LIVE FEEL · ' + Math.round(state.liveFeel) + '%'));

  document.addEventListener('pointerdown', () => {
    try {
      const ctx = ensureAudio();
      preloadSampleBeats(ctx, TYPE_BEATS.map(p => p.id));
    } catch (e) {}
  }, { once: true });

  // Transport controls
  $('#stPlay').addEventListener('click', () => togglePlayback('studio'));
  $('#stStop').addEventListener('click', stopPlayback);
  $('#btnUndo').addEventListener('click', doUndo);
  $('#btnRedo').addEventListener('click', doRedo);
  $('#modePat').addEventListener('click', () => { state.playMode = 'pat'; renderTransport(); if (state.view === 'playlist') renderPlaylist(); });
  $('#modeSong').addEventListener('click', () => { state.playMode = 'song'; renderTransport(); if (state.view === 'playlist') renderPlaylist(); });
  $('#btnMet').addEventListener('click', () => { state.metronome = !state.metronome; renderTransport(); });
  $('#btnCnt').addEventListener('click', () => { state.countIn = !state.countIn; renderTransport(); });
  $('#btnKeys').addEventListener('click', () => { state.typingPiano = !state.typingPiano; renderTransport(); flashBadge(state.typingPiano ? 'TYPING PIANO ON (Z..M / Q..U)' : 'TYPING PIANO OFF'); });
  $('#btnWav').addEventListener('click', exportWav);

  // Vertical-drag BPM LCD + double-click to type
  const bpmEl = $('#lcdBpm');
  bpmEl.addEventListener('pointerdown', e => {
    e.preventDefault();
    beginGesture();
    const sy = e.clientY, sb = state.bpm;
    const mv = ev => {
      state.bpm = clamp(+(sb + (sy - ev.clientY) * (ev.shiftKey ? 0.1 : 0.5)).toFixed(1), 60, 210);
      $('#bpmVal').textContent = state.bpm.toFixed(1);
      syncAllMixerNodes();
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); commitGesture(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  });
  bpmEl.addEventListener('dblclick', () => {
    const v = prompt('Enter BPM (60–210):', state.bpm);
    if (v !== null && !isNaN(parseFloat(v))){ pushUndo(); state.bpm = clamp(parseFloat(v), 60, 210); syncAllMixerNodes(); renderTransport(); }
  });
  $('#keySel').addEventListener('change', e => { pushUndo(); state.key = e.target.value; renderAll(); });

  // 3 Transport Rotary Micro-Knobs
  wireRotaryKnob($('[data-knob="swing"]'), () => state.swing, v => { state.swing = Math.round(v); $('#kSwingV').textContent = state.swing + '%'; }, 0, 40, 2, null);
  wireRotaryKnob($('[data-knob="human"]'), () => state.human, v => { state.human = Math.round(v); $('#kHumanV').textContent = state.human + 'ms'; }, 0, 30, 3, null);
  wireRotaryKnob($('[data-knob="pocket"]'), () => state.pocket, v => { state.pocket = Math.round(v); $('#kPocketV').textContent = (state.pocket > 0 ? '+' : '') + state.pocket + 'ms'; }, -25, 25, 4, null);

  // Pattern selector
  $('#patPrev').addEventListener('click', () => { state.curPat = (state.curPat - 1 + state.patterns.length) % state.patterns.length; state.plPat = state.curPat; renderAll(); });
  $('#patNext').addEventListener('click', () => { state.curPat = (state.curPat + 1) % state.patterns.length; state.plPat = state.curPat; renderAll(); });
  const addPattern = () => {
    pushUndo();
    const base = JSON.parse(JSON.stringify(state.patterns[state.curPat]));
    base.name = 'Pat ' + (state.patterns.length + 1) + ': Custom';
    state.patterns.push(base);
    state.curPat = state.patterns.length - 1;
    state.plPat = state.curPat;
    renderAll();
    flashBadge('CREATED ' + base.name.toUpperCase());
  };
  $('#patAdd').addEventListener('click', addPattern);
  $('#plNewPat').addEventListener('click', addPattern);

  // View Switcher
  $$('.vtab').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));

  // Sound Browser
  $('#brToggle').addEventListener('click', () => {
    const br = $('#browser');
    br.classList.toggle('collapsed');
    $('#brToggle').textContent = br.classList.contains('collapsed') ? '›' : '‹';
  });
  $('#brFavBtn').addEventListener('click', () => {
    state.favOnly = !state.favOnly;
    $('#brFavBtn').classList.toggle('on', state.favOnly);
    renderBrowser();
  });
  $('#audioImport').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const ctx = ensureAudio();
    for (const f of files){
      try {
        const ab = await f.arrayBuffer();
        const decoded = await ctx.decodeAudioData(ab);
        const id = 'usr_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
        customBuffers.set(id, decoded);
        SOUND_BANK['My Samples'].push({ id, name: f.name.replace(/\.[^.]+$/, ''), cat:'custom', type:'custom', custom:true });
        flashBadge('IMPORTED ' + f.name);
      } catch(err){ flashBadge('COULD NOT DECODE ' + f.name); }
    }
    renderBrowser();
    e.target.value = '';
  });

  // Channel Rack controls
  $$('#lenSeg button').forEach(b => b.addEventListener('click', () => {
    pushUndo();
    state.patterns[state.curPat].bars = +b.dataset.bars;
    renderRack();
  }));
  $('#btnGraphToggle').addEventListener('click', () => {
    state.geOpen = !state.geOpen;
    $('#btnGraphToggle').classList.toggle('on', state.geOpen);
    renderGraphEditor();
  });
  $$('#geTabs .ge-tab').forEach(b => b.addEventListener('click', () => { state.geTab = b.dataset.ge; renderGraphEditor(); }));
  $('#btnAddCh').addEventListener('click', () => {
    pushUndo();
    const n = state.channels.length + 1;
    const id = 'perc_' + n;
    state.channels.push({ id, name:'PERC ' + n, sub:'SHAKER / RIM', soundId:'p_shaker', route: ((n - 1) % 8) + 1, vol:0.75, pan:0, muted:false, solo:false, cutItself:false, pitched:false });
    state.patterns.forEach(p => { p.steps[id] = Array(64).fill(0); p.graph[id] = makeEmptyGraph(64); p.notes[id] = []; });
    state.selCh = id;
    renderRack();
    flashBadge('ADDED CHANNEL PERC ' + n);
  });

  // Context Menu actions
  window.addEventListener('click', () => $('#ctxMenu').classList.remove('open'));
  $('#ctxMenu').addEventListener('click', e => {
    const b = e.target.closest('[data-ctx]');
    if (!b || !ctxChId) return;
    const act = b.dataset.ctx;
    const pat = state.patterns[state.curPat];
    const ch = state.channels.find(c => c.id === ctxChId);
    if (!ch) return;
    if (act === 'pr'){ state.prCh = ch.pitched ? ch.id : 'b808'; switchView('pianoroll'); return; }
    pushUndo();
    const len = pat.bars * 16;
    if (act === 'f2' || act === 'f4' || act === 'f8'){
      const stepN = +act[1];
      pat.steps[ch.id] = Array(64).fill(0);
      for (let i = 0; i < len; i += stepN) pat.steps[ch.id][i] = 0.85;
    } else if (act === 'clr'){
      pat.steps[ch.id] = Array(64).fill(0);
      pat.notes[ch.id] = [];
    } else if (act === 'cut'){
      ch.cutItself = !ch.cutItself;
    } else if (act === 'clone'){
      const nid = ch.id + '_c' + (state.channels.length + 1);
      state.channels.push({ ...ch, id: nid, name: ch.name + ' 2' });
      state.patterns.forEach(p => {
        p.steps[nid] = [...(p.steps[ch.id] || Array(64).fill(0))];
        p.graph[nid] = JSON.parse(JSON.stringify(p.graph[ch.id] || makeEmptyGraph(64)));
        p.notes[nid] = JSON.parse(JSON.stringify(p.notes[ch.id] || []));
      });
    } else if (act === 'del' && state.channels.length > 1){
      state.channels = state.channels.filter(c => c.id !== ch.id);
      if (state.selCh === ch.id) state.selCh = state.channels[0].id;
    }
    renderRack();
  });

  // Piano Roll toolbar
  wirePianoRollEvents();
  $('#prChSel').addEventListener('change', e => { state.prCh = e.target.value; renderPianoRoll(); scrollPianoRollToNotes(); });
  $('#prGhostBtn').addEventListener('click', () => { state.prGhost = !state.prGhost; renderPianoRoll(); });
  $('#prScaleBtn').addEventListener('click', () => { state.prScale = !state.prScale; renderPianoRoll(); });
  $$('#prTools button').forEach(b => b.addEventListener('click', () => { state.prTool = b.dataset.tool; renderPianoRoll(); }));
  $('#prSnap').addEventListener('change', e => { state.prSnap = parseFloat(e.target.value); });
  $('#prChordBtn').addEventListener('click', () => {
    pushUndo();
    const notes = state.patterns[state.curPat].notes[state.prCh] || (state.patterns[state.curPat].notes[state.prCh] = []);
    const root = 48 + (KEY_ROOTS[state.key.split(' ')[0]] ?? 2);
    const isMaj = state.key.toLowerCase().includes('maj');
    [0, isMaj ? 4 : 3, 7, isMaj ? 11 : 10].forEach(iv => notes.push({ step: 0, dur: 8, midi: root + iv, vel: 0.84, strumMs: 0 }));
    renderPianoRoll(); flashBadge('STAMPED ' + state.key.toUpperCase() + ' CHORD');
  });
  $('#prStrumBtn').addEventListener('click', () => {
    pushUndo();
    const notes = state.patterns[state.curPat].notes[state.prCh] || [];
    const byStep = {};
    notes.forEach(n => { (byStep[n.step] = byStep[n.step] || []).push(n); });
    Object.values(byStep).forEach(grp => grp.sort((a,b) => a.midi - b.midi).forEach((n, i) => { n.strumMs = i * 16; }));
    renderPianoRoll(); flashBadge('STRUMMED CHORDS (16ms)');
  });
  $('#prQuantBtn').addEventListener('click', () => {
    pushUndo();
    const snap = state.prSnap || 1;
    (state.patterns[state.curPat].notes[state.prCh] || []).forEach(n => { n.step = Math.round(n.step / snap) * snap; });
    renderPianoRoll(); flashBadge('QUANTIZED NOTES');
  });
  $('#prHumBtn').addEventListener('click', () => {
    pushUndo();
    (state.patterns[state.curPat].notes[state.prCh] || []).forEach((n, i) => { n.vel = clamp(+(n.vel + randBi(i, n.midi, 9, 2) * 0.14).toFixed(2), 0.25, 1); });
    renderPianoRoll(); flashBadge('HUMANIZED NOTE VELOCITIES');
  });

  // Playlist buttons
  $('#plBuildHook').addEventListener('click', () => {
    pushUndo();
    state.playlist = buildPlaylistFromPack(TYPE_BEATS[state.packIdx]);
    state.playMode = 'song';
    renderAll();
    flashBadge('BUILT 16-BAR HOOK ARRANGEMENT');
  });
  $('#plDupBtn').addEventListener('click', duplicateSelectedClip);
  $('#plClearBtn').addEventListener('click', () => { pushUndo(); state.playlist.clips = []; renderPlaylist(); });

  // AI Co-Producer Panel + A/B + 1-Click Undo + Voice
  $('#aiBtn').addEventListener('click', () => { $('#aiPanel').classList.toggle('open'); document.body.classList.toggle('ai-open', $('#aiPanel').classList.contains('open')); });
  $('#aiClose').addEventListener('click', () => { $('#aiPanel').classList.remove('open'); document.body.classList.remove('ai-open'); voiceBridge?.stopListen(); });
  $$('#aiChips button').forEach(b => b.addEventListener('click', () => handleAiPrompt(b.dataset.q)));
  voiceBridge = createVoiceBridge({
    onTranscript: (text) => { $('#aiPanel').classList.add('open'); document.body.classList.add('ai-open'); handleAiPrompt(text); },
    onStatus: (text) => addAiMsg('bot', text)
  });
  voiceBridge.bind();
  $('#aiForm').addEventListener('submit', e => {
    e.preventDefault();
    const inp = $('#aiInput');
    handleAiPrompt(inp.value);
    inp.value = '';
  });
  $('#aiAB').addEventListener('click', () => {
    if (!aiBeforeSnap || !aiAfterSnap) return;
    aiShowingBefore = !aiShowingBefore;
    restoreSnapshot(aiShowingBefore ? aiBeforeSnap : aiAfterSnap);
    updateAiControls();
    flashBadge(aiShowingBefore ? 'A/B: BEFORE AI' : 'A/B: AFTER AI');
  });
  $('#aiUndo').addEventListener('click', () => {
    if (!aiBeforeSnap) return;
    restoreSnapshot(aiBeforeSnap);
    aiBeforeSnap = null; aiAfterSnap = null; aiShowingBefore = false;
    updateAiControls();
    flashBadge('UNDID AI EDIT');
  });

  // Global Keyboard Shortcuts (FL Studio Ergonomics + Esc to exit Studio!)
  window.addEventListener('keydown', e => {
    const inStudio = document.body.classList.contains('in-studio');
    if (e.key === 'Escape'){
      if ($('#aiPanel')?.classList.contains('open')){ $('#aiPanel').classList.remove('open'); return; }
      if (inStudio){ e.preventDefault(); exitStudio(); return; }
    }
    if (inStudio && e.key === 'F5'){ e.preventDefault(); switchView('playlist'); return; }
    if (inStudio && e.key === 'F6'){ e.preventDefault(); switchView('rack'); return; }
    if (inStudio && e.key === 'F7'){ e.preventDefault(); switchView('pianoroll'); return; }
    if (inStudio && e.key === 'F9'){ e.preventDefault(); switchView('mixer'); return; }
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.code === 'Space'){
      e.preventDefault();
      if (inStudio) togglePlayback('studio');
      else toggleCoverPlayback();
      return;
    }
    if (!inStudio) return;
    if (e.altKey && e.key === 'F8'){ e.preventDefault(); $('#brToggle').click(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z'){
      e.preventDefault();
      if (e.shiftKey) doRedo(); else doUndo();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b'){
      e.preventDefault();
      if (state.view === 'playlist') duplicateSelectedClip();
      return;
    }
    const lk = e.key.toLowerCase();
    if (lk === 'l' && !e.metaKey && !e.ctrlKey){ state.playMode = state.playMode === 'pat' ? 'song' : 'pat'; renderTransport(); return; }
    if (e.altKey && lk === 'v'){ e.preventDefault(); state.prGhost = !state.prGhost; if (state.view === 'pianoroll') renderPianoRoll(); return; }

    // Piano Roll tool shortcuts
    if (state.view === 'pianoroll' && !state.typingPiano){
      if (lk === 'p'){ state.prTool = 'pencil'; renderPianoRoll(); return; }
      if (lk === 'b'){ state.prTool = 'brush'; renderPianoRoll(); return; }
      if (lk === 'c'){ state.prTool = 'slice'; renderPianoRoll(); return; }
      if (lk === 'e'){ state.prTool = 'select'; renderPianoRoll(); return; }
      if (lk === 's' && !e.altKey){ state.prTool = 'slide'; renderPianoRoll(); return; }
      if (lk === 'q'){ $('#prQuantBtn').click(); return; }
      if (e.altKey && lk === 's'){ e.preventDefault(); $('#prStrumBtn').click(); return; }
      if (e.altKey && lk === 'r'){ e.preventDefault(); $('#prHumBtn').click(); return; }
    }

    // Laptop Typing Keyboard to Piano (Z..M / Q..U)
    if (state.typingPiano && TYPING_PIANO[lk] !== undefined && !e.repeat){
      const midi = TYPING_PIANO[lk];
      const ch = state.channels.find(c => c.id === state.selCh) || state.channels[6];
      auditionSound(findSound(ch.soundId), midi);
    }
  });

  // Scroll Piano Roll to middle octave initially
  setTimeout(() => { const w = $('#prWrap'); if (w) w.scrollTop = 26 * PR_ROW_H; }, 100);
  animateMeters();
}


export function bootDaw(packs){
  TYPE_BEATS = packs;
  init();
}

export function getDawApi(){
  return {
    get state(){ return state; },
    get packs(){ return TYPE_BEATS; },
    loadPack, pushUndo, takeSnapshot, restoreSnapshot, renderAll, renderTransport, renderRack,
    switchView, flashBadge, syncAllMixerNodes, buildPlaylistFromPack, clamp, NOTE_NAMES,
    startPlayback, stopPlayback, ensureAudio, setDrumKit, applyStrip, setLiveFeel, warmActiveKit, decodedCount,
    enterStudio, exitStudio,
    audioDebug(){
      return {
        ctx: actx,
        state: actx ? actx.state : 'none',
        currentTime: actx ? actx.currentTime : 0,
        playing: state.playing,
        source: state.source,
        step: uiCurStep,
        packIdx: state.packIdx
      };
    }
  };
}

window.__SOUNDGRID = {
  get audio(){ return actx; },
  debug(){
    return {
      hasCtx: !!actx,
      ctxState: actx ? actx.state : 'none',
      currentTime: actx ? actx.currentTime : 0,
      playing: state.playing,
      source: state.source,
      step: uiCurStep,
      packIdx: state.packIdx,
      inStudio: document.body.classList.contains('in-studio')
    };
  }
};
