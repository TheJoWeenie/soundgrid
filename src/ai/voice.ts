type VoiceHandlers = {
  onTranscript: (text: string) => void;
  onStatus?: (text: string) => void;
};

type Recog = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

function getSpeechRecognition(): (new () => Recog) | null {
  const w = window as Window & {
    SpeechRecognition?: new () => Recog;
    webkitSpeechRecognition?: new () => Recog;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function createVoiceBridge(handlers: VoiceHandlers) {
  const Ctor = getSpeechRecognition();
  let recog: Recog | null = null;
  let listening = false;
  let holdMode = false;
  let voiceReply = false;

  function setListeningUi(on: boolean) {
    const btn = document.getElementById('aiMic');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.textContent = on ? '● MIC' : 'MIC';
    }
  }

  function stopListen() {
    listening = false;
    holdMode = false;
    setListeningUi(false);
    if (recog) {
      try { recog.stop(); } catch { /* noop */ }
    }
  }

  function startListen(hold: boolean) {
    if (!Ctor) {
      handlers.onStatus?.('Mic is not available in this browser. Type the vibe instead.');
      return;
    }
    if (listening && !hold) {
      stopListen();
      return;
    }
    holdMode = hold;
    if (!recog) {
      recog = new Ctor();
      recog.continuous = true;
      recog.interimResults = true;
      recog.lang = 'en-US';
      recog.onresult = (ev) => {
        let finalText = '';
        for (let i = 0; i < ev.results.length; i++) {
          const row = ev.results[i];
          if (row.isFinal) finalText += row[0].transcript + ' ';
        }
        const spoken = finalText.trim();
        if (spoken) handlers.onTranscript(spoken);
      };
      recog.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          handlers.onStatus?.('Mic permission is blocked. Allow the mic, or type the request.');
        }
        stopListen();
      };
      recog.onend = () => {
        if (listening && !holdMode) {
          try { recog?.start(); } catch { stopListen(); }
        } else {
          listening = false;
          setListeningUi(false);
        }
      };
    }
    try {
      recog.start();
      listening = true;
      setListeningUi(true);
      handlers.onStatus?.('Listening… talk the pocket, artist, or tweak.');
    } catch {
      handlers.onStatus?.('Could not start the mic. Try again or type.');
      stopListen();
    }
  }

  function speak(text: string) {
    if (!voiceReply || !window.speechSynthesis) return;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(clean.slice(0, 220));
    u.rate = 1.04;
    u.pitch = 0.96;
    window.speechSynthesis.speak(u);
  }

  function bind() {
    const mic = document.getElementById('aiMic');
    const reply = document.getElementById('aiVoiceReply');
    if (!mic) return;

    let holdTimer = 0;
    let held = false;
    mic.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      held = false;
      holdTimer = window.setTimeout(() => {
        held = true;
        startListen(true);
      }, 180);
    });
    const endHold = () => {
      window.clearTimeout(holdTimer);
      if (held) stopListen();
    };
    mic.addEventListener('pointerup', endHold);
    mic.addEventListener('pointerleave', endHold);
    mic.addEventListener('pointercancel', endHold);
    mic.addEventListener('click', (e) => {
      e.preventDefault();
      if (held) return;
      startListen(false);
    });

    reply?.addEventListener('click', () => {
      voiceReply = !voiceReply;
      reply.classList.toggle('on', voiceReply);
      reply.setAttribute('aria-pressed', voiceReply ? 'true' : 'false');
      if (!voiceReply) window.speechSynthesis?.cancel();
    });
  }

  return {
    bind,
    speak,
    stopListen,
    isVoiceReply: () => voiceReply,
    supported: !!Ctor
  };
}
