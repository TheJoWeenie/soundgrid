# SoundGrid

Streetwear-inspired online beatmaking studio and FL Studio-style web DAW.

## Run

```bash
npm install
npm run dev
```

Open `http://localhost:4173`.

## What’s inside

- Homepage lookbook (`WE ARE SOUNDGRID.`), Tape Deck, and dark smoky `STUDIO A` hallway transition
- Homepage `▶ PLAY` streams the real studio-recorded 8-bar MP3 for each featured pack, with live waveform / VU meters
- Studio `STUDIO REF / LIVE DAW` toggle: audition the recording, or edit the 9-channel DAW with real decoded studio samples from `/sounds/`
- Hot-swap drum kits, 4-stem mute pills, Strip to Drums / Melody, and a Live Feel dial
- F5 Playlist, F6 Channel Rack + 5-tab Graph Editor, F7 Piano Roll, F9 Mixer + 6-slot FX rack
- Offline WAV export through `mIn → dcBlock → comp → lim → mOut`
- Conversational AI Co-Producer with hold-to-talk / toggle mic and optional voice reply

## Data

- `public/data/type-beats-engine.json` — 14 Type Beat Packs
- `public/audio/sample-beats/` — matching studio MP3 loops
- `public/sounds/` — 538 studio drum, bass, piano, Rhodes, and guitar samples plus `web-manifest.json`
