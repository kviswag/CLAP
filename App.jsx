   /**
 *  ClapDetect — App.jsx
 * Listens for a clap via the Web Audio API and redirects to YouTube.
 *
 * Detection Algorithm:
 *  1. AnalyserNode captures FFT frequency data (2048 bins).
 *  2. Every animation frame, we extract the average energy in the
 *     2 kHz–8 kHz band (indices ~93–372 for a 44.1 kHz sample rate).
 *  3. A rolling baseline (exponential moving average) tracks
 *     background noise so we always measure *relative* spikes.
 *  4. A spike ratio ≥ CLAP_SPIKE_RATIO AND absolute dB above
 *     CLAP_ABS_THRESHOLD confirms a clap.
 *  5. A 400 ms cooldown prevents double-triggers.
 */

import { useEffect, useRef, useState, useCallback } from "react";
import { motion, AnimatePresence, useSpring, useTransform } from "framer-motion";
import { Mic, MicOff, Zap, Radio } from "lucide-react";

// ─── Constants ────────────────────────────────────────────────────────────────
const YOUTUBE_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"; // 🎵 replace as needed
const FFT_SIZE = 2048;
const SMOOTHING = 0.75;           // AnalyserNode smoothing (0=raw, 1=frozen)
const BASELINE_ALPHA = 0.02;      // EMA speed for baseline tracking
const CLAP_SPIKE_RATIO = 3.5;     // how many × above baseline counts as clap
const CLAP_ABS_THRESHOLD = 55;    // minimum absolute dB level (ignores silence spikes)
const SOUND_HINT_THRESHOLD = 1.8; // spike ratio that shows "Sound detected..." hint
const COOLDOWN_MS = 400;          // ms between allowed detections
const REDIRECT_DELAY_MS = 1200;   // ms after flash before redirect

// ─── Helpers ──────────────────────────────────────────────────────────────────
/** Extract average energy (0–255) from a frequency sub-band */
function bandEnergy(dataArray, sampleRate, lowHz, highHz) {
  const binCount = dataArray.length;
  const nyquist = sampleRate / 2;
  const lo = Math.floor((lowHz / nyquist) * binCount);
  const hi = Math.ceil((highHz / nyquist) * binCount);
  let sum = 0;
  for (let i = lo; i <= hi; i++) sum += dataArray[i];
  return sum / (hi - lo + 1);
}

/** Map 0–255 energy to a rough dB-ish value */
const toDB = (v) => (v / 255) * 100;

// ─── Animated Ring ────────────────────────────────────────────────────────────
/**
 * Three concentric rings that pulse based on `volumeLevel` (0–1).
 * The outermost ring is the most dramatic; inner rings are subtler.
 */
function PulseRings({ volumeLevel, isListening }) {
  const spring = useSpring(0, { stiffness: 80, damping: 14 });

  useEffect(() => {
    spring.set(isListening ? volumeLevel : 0);
  }, [volumeLevel, isListening, spring]);

  const outerScale = useTransform(spring, [0, 1], [1, 2.1]);
  const midScale   = useTransform(spring, [0, 1], [1, 1.55]);
  const innerScale = useTransform(spring, [0, 1], [1, 1.25]);

  const outerOpacity = useTransform(spring, [0, 0.1, 1], [0, 0.18, 0.06]);
  const midOpacity   = useTransform(spring, [0, 0.1, 1], [0, 0.28, 0.14]);
  const innerOpacity = useTransform(spring, [0, 0.1, 1], [0, 0.45, 0.30]);

  return (
    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
      {/* Outer pulse ring */}
      <motion.div
        style={{ scale: outerScale, opacity: outerOpacity }}
        className="absolute w-72 h-72 rounded-full border border-cyan-400"
      />
      {/* Mid pulse ring */}
      <motion.div
        style={{ scale: midScale, opacity: midOpacity }}
        className="absolute w-72 h-72 rounded-full border border-cyan-300"
      />
      {/* Inner pulse ring */}
      <motion.div
        style={{ scale: innerScale, opacity: innerOpacity }}
        className="absolute w-72 h-72 rounded-full border-2 border-cyan-200"
      />
    </div>
  );
}

// ─── Frequency Bars ───────────────────────────────────────────────────────────
/**
 * 32 vertical frequency bars arranged in a semicircle arc around the mic icon.
 * Heights are driven by the real FFT data from the analyser.
 */
function FreqBars({ freqData, isListening }) {
  const BAR_COUNT = 32;
  if (!isListening) return null;

  return (
    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
      {Array.from({ length: BAR_COUNT }).map((_, i) => {
        const angle = (i / BAR_COUNT) * 360;
        const rad   = (angle * Math.PI) / 180;
        const r     = 148; // px from center to bar base
        const x     = Math.cos(rad - Math.PI / 2) * r;
        const y     = Math.sin(rad - Math.PI / 2) * r;

        // Map bar index → FFT bin in the vocal/clap range (200 Hz – 8 kHz)
        const binIndex = freqData
          ? Math.floor((i / BAR_COUNT) * (freqData.length * 0.18))
          : 0;
        const raw  = freqData ? freqData[binIndex] / 255 : 0;
        const h    = 4 + raw * 36; // min 4px, max 40px

        return (
          <motion.div
            key={i}
            animate={{ height: h }}
            transition={{ duration: 0.05, ease: "easeOut" }}
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: 2,
              transformOrigin: "50% 100%",
              transform: `translate(${x}px, ${y}px) rotate(${angle}deg) translateX(-50%)`,
              background: `rgba(103, 232, 249, ${0.3 + raw * 0.7})`,
              borderRadius: 2,
            }}
          />
        );
      })}
    </div>
  );
}

// ─── Flash Overlay ────────────────────────────────────────────────────────────
function ClapFlash({ show }) {
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          key="flash"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 0.9, 0] }}
          exit={{ opacity: 0 }}
          transition={{ duration: 1.1, times: [0, 0.1, 0.4, 1] }}
          style={{ background: "radial-gradient(ellipse at center, #22d3ee88 0%, #06b6d420 40%, transparent 70%)" }}
        >
          {/* White burst flash */}
          <motion.div
            className="absolute inset-0 bg-white"
            initial={{ opacity: 0.9 }}
            animate={{ opacity: 0 }}
            transition={{ duration: 0.35 }}
          />

          {/* Center icon burst */}
          <motion.div
            initial={{ scale: 0.5, opacity: 0 }}
            animate={{ scale: [0.5, 1.8, 1.4], opacity: [0, 1, 0] }}
            transition={{ duration: 0.9 }}
            className="relative z-10 text-cyan-300"
          >
            <Zap size={96} strokeWidth={1.5} />
          </motion.div>

          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: [0, 1, 1, 0], y: [16, 0, 0, -8] }}
            transition={{ duration: 1.0, times: [0, 0.2, 0.7, 1] }}
            className="relative z-10 mt-4 text-xl font-light tracking-[0.25em] text-cyan-100 uppercase"
            style={{ fontFamily: "'Courier New', monospace" }}
          >
            Clap detected — redirecting
          </motion.p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const [phase, setPhase]           = useState("idle");      // idle | listening | flash
  const [hint, setHint]             = useState("");           // "Sound detected..." text
  const [volumeLevel, setVolume]    = useState(0);            // 0–1 for rings
  const [freqData, setFreqData]     = useState(null);         // Uint8Array from analyser

  // Audio refs (not state — no re-renders needed)
  const ctxRef      = useRef(null);
  const analyserRef = useRef(null);
  const rafRef      = useRef(null);
  const baselineRef = useRef(20);    // EMA baseline energy
  const lastClapRef = useRef(0);     // timestamp of last confirmed clap
  const hintTimerRef = useRef(null);

  // ── Clean up audio context on unmount
  useEffect(() => () => stopListening(), []);

  // ── Core detection loop (runs every animation frame while listening)
  const detectLoop = useCallback(() => {
    if (!analyserRef.current) return;

    const analyser   = analyserRef.current;
    const dataArray  = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(dataArray);

    // Store freq data for visualisation
    setFreqData(new Uint8Array(dataArray));

    const sampleRate = ctxRef.current.sampleRate;

    // Energy in clap-dominant band: 2 kHz – 8 kHz
    const clapEnergy = bandEnergy(dataArray, sampleRate, 2000, 8000);
    // Full-spectrum energy for volume rings
    const fullEnergy = bandEnergy(dataArray, sampleRate, 20, 20000);

    // Update visual volume (normalized, smoothed)
    setVolume(Math.min(fullEnergy / 180, 1));

    // Update rolling baseline using EMA (tracks background noise)
    baselineRef.current =
      baselineRef.current * (1 - BASELINE_ALPHA) + clapEnergy * BASELINE_ALPHA;

    const baseline    = Math.max(baselineRef.current, 1);
    const spikeRatio  = clapEnergy / baseline;
    const absDB       = toDB(clapEnergy);

    const isClap = spikeRatio >= CLAP_SPIKE_RATIO && absDB >= CLAP_ABS_THRESHOLD;
    const isLoud = spikeRatio >= SOUND_HINT_THRESHOLD && absDB > 20;

    const now = Date.now();

    if (isClap && now - lastClapRef.current > COOLDOWN_MS) {
      // ── Clap confirmed!
      lastClapRef.current = now;
      triggerClapSequence();
      return; // stop the loop
    } else if (isLoud) {
      // ── Loud sound but not a clap — show hint
      clearTimeout(hintTimerRef.current);
      setHint("Sound detected…");
      hintTimerRef.current = setTimeout(() => setHint(""), 800);
    }

    rafRef.current = requestAnimationFrame(detectLoop);
  }, []);

  // ── Start microphone + audio pipeline
  const startListening = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });

      const ctx      = new (window.AudioContext || window.webkitAudioContext)();
      const source   = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();

      analyser.fftSize            = FFT_SIZE;
      analyser.smoothingTimeConstant = SMOOTHING;

      source.connect(analyser);
      // Note: we intentionally do NOT connect analyser → ctx.destination
      // so the mic audio is never played back (avoids feedback).

      ctxRef.current      = ctx;
      analyserRef.current = analyser;
      baselineRef.current = 20; // reset baseline

      setPhase("listening");
      rafRef.current = requestAnimationFrame(detectLoop);
    } catch (err) {
      console.error("Microphone access denied:", err);
      setHint("Microphone access denied. Please allow mic permissions.");
    }
  }, [detectLoop]);

  // ── Stop and clean up
  const stopListening = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    if (ctxRef.current) {
      ctxRef.current.close().catch(() => {});
      ctxRef.current = null;
    }
    analyserRef.current = null;
  }, []);

  // ── Clap confirmed → flash → redirect
  const triggerClapSequence = useCallback(() => {
    stopListening();
    setPhase("flash");
    setTimeout(() => {
      window.location.href = YOUTUBE_URL;
    }, REDIRECT_DELAY_MS);
  }, [stopListening]);

  // ─── Render ────────────────────────────────────────────────────────────────
  const isListening = phase === "listening";

  return (
    <div
      className="relative min-h-screen w-full flex items-center justify-center overflow-hidden"
      style={{
        background: "radial-gradient(ellipse 80% 60% at 50% 40%, #0a1628 0%, #050a12 60%, #020408 100%)",
        fontFamily: "'Courier New', Courier, monospace",
      }}
    >
      {/* ── Static background grid */}
      <div
        className="absolute inset-0 opacity-[0.04]"
        style={{
          backgroundImage:
            "linear-gradient(rgba(103,232,249,1) 1px, transparent 1px), linear-gradient(90deg, rgba(103,232,249,1) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      {/* ── Ambient glow blob */}
      <div
        className="absolute rounded-full pointer-events-none"
        style={{
          width: 600,
          height: 600,
          background: "radial-gradient(circle, rgba(6,182,212,0.07) 0%, transparent 70%)",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -55%)",
        }}
      />

      {/* ── Flash overlay */}
      <ClapFlash show={phase === "flash"} />

      {/* ── Main glass card */}
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex flex-col items-center gap-8 px-10 py-12 rounded-3xl"
        style={{
          background: "rgba(10, 22, 40, 0.55)",
          backdropFilter: "blur(24px)",
          WebkitBackdropFilter: "blur(24px)",
          border: "1px solid rgba(103, 232, 249, 0.12)",
          boxShadow: "0 0 60px rgba(6, 182, 212, 0.08), inset 0 1px 0 rgba(255,255,255,0.05)",
          minWidth: 340,
        }}
      >
        {/* ── Top label */}
        <motion.p
          className="text-xs tracking-[0.35em] uppercase text-cyan-500/60"
          animate={isListening ? { opacity: [0.6, 1, 0.6] } : { opacity: 0.6 }}
          transition={isListening ? { duration: 2.4, repeat: Infinity } : {}}
        >
          {isListening ? "Active — clap to trigger" : "Clap Detector"}
        </motion.p>

        {/* ── Central mic orb with rings */}
        <div className="relative w-72 h-72 flex items-center justify-center">
          {/* Pulse rings */}
          <PulseRings volumeLevel={volumeLevel} isListening={isListening} />

          {/* Frequency bars */}
          <FreqBars freqData={freqData} isListening={isListening} />

          {/* Static background circle */}
          <div
            className="absolute w-40 h-40 rounded-full"
            style={{
              background: "radial-gradient(circle, rgba(6,182,212,0.1) 0%, rgba(6,182,212,0.03) 60%, transparent 100%)",
              border: "1px solid rgba(103,232,249,0.15)",
            }}
          />

          {/* Mic icon button / orb */}
          <motion.button
            onClick={isListening ? undefined : startListening}
            whileHover={!isListening ? { scale: 1.06 } : {}}
            whileTap={!isListening ? { scale: 0.96 } : {}}
            animate={
              isListening
                ? { boxShadow: ["0 0 20px rgba(6,182,212,0.2)", "0 0 40px rgba(6,182,212,0.45)", "0 0 20px rgba(6,182,212,0.2)"] }
                : { boxShadow: "0 0 20px rgba(6,182,212,0.1)" }
            }
            transition={isListening ? { duration: 1.8, repeat: Infinity } : { duration: 0.3 }}
            className="relative z-10 w-28 h-28 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: isListening
                ? "radial-gradient(circle, rgba(6,182,212,0.25) 0%, rgba(6,182,212,0.08) 100%)"
                : "radial-gradient(circle, rgba(30,58,100,0.8) 0%, rgba(10,22,40,0.9) 100%)",
              border: `1.5px solid rgba(103,232,249,${isListening ? 0.5 : 0.2})`,
              transition: "background 0.4s, border-color 0.4s",
            }}
            aria-label={isListening ? "Listening for clap" : "Start listening"}
          >
            {isListening ? (
              <motion.div
                animate={{ scale: [1, 1.12, 1] }}
                transition={{ duration: 1.2, repeat: Infinity }}
              >
                <Radio size={40} className="text-cyan-300" strokeWidth={1.2} />
              </motion.div>
            ) : (
              <Mic size={40} className="text-cyan-400/70" strokeWidth={1.2} />
            )}
          </motion.button>
        </div>

        {/* ── Status / hint text */}
        <div className="h-6 flex items-center justify-center">
          <AnimatePresence mode="wait">
            {hint ? (
              <motion.p
                key="hint"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2 }}
                className="text-xs tracking-widest text-amber-300/70 uppercase"
              >
                {hint}
              </motion.p>
            ) : (
              <motion.p
                key="status"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="text-xs tracking-widest text-cyan-500/40 uppercase"
              >
                {isListening ? "Monitoring audio…" : "Tap to start"}
              </motion.p>
            )}
          </AnimatePresence>
        </div>

        {/* ── CTA button (idle state only) */}
        <AnimatePresence>
          {!isListening && (
            <motion.button
              key="cta"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.35 }}
              onClick={startListening}
              className="group flex items-center gap-2.5 px-7 py-3 rounded-full text-sm tracking-[0.18em] uppercase transition-all duration-300"
              style={{
                background: "rgba(6,182,212,0.1)",
                border: "1px solid rgba(103,232,249,0.25)",
                color: "rgba(103,232,249,0.85)",
                letterSpacing: "0.18em",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "rgba(6,182,212,0.2)";
                e.currentTarget.style.borderColor = "rgba(103,232,249,0.5)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "rgba(6,182,212,0.1)";
                e.currentTarget.style.borderColor = "rgba(103,232,249,0.25)";
              }}
            >
              <Mic size={14} strokeWidth={2} />
              Start Listening
            </motion.button>
          )}
        </AnimatePresence>

        {/* ── Stop button (listening state only) */}
        <AnimatePresence>
          {isListening && (
            <motion.button
              key="stop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => { stopListening(); setPhase("idle"); setVolume(0); setFreqData(null); }}
              className="flex items-center gap-2 text-xs tracking-widest uppercase text-cyan-700/50 hover:text-cyan-500/70 transition-colors"
            >
              <MicOff size={12} strokeWidth={1.5} />
              Stop
            </motion.button>
          )}
        </AnimatePresence>
      </motion.div>

      {/* ── Bottom watermark */}
      <p
        className="absolute bottom-6 text-[10px] tracking-[0.3em] uppercase text-cyan-900/50"
        style={{ fontFamily: "monospace" }}
      >
        Web Audio API · 2–8 kHz detection
      </p>
    </div>
  );
}
