// On-device Audio AI Engine (MediaPipe YAMNet + Bioacoustic F0 analyzer)
import { FilesetResolver, AudioClassifier } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.21";
import { predictCalibratedAudio } from "./storage.js";

const STRONG_CAT_LABELS = ["cat", "meow", "purr", "hiss", "caterwaul", "yowl"];

function estimatePitchHz(pcm, start, end, sampleRate) {
  const len = end - start;
  if (len < 512) return 0;
  const minLag = Math.max(8, Math.floor(sampleRate / 1200));
  const maxLag = Math.min(Math.floor(len / 2), Math.floor(sampleRate / 150));
  if (maxLag <= minLag) return 0;

  const winLen = Math.min(len, 2048);
  const offset = start + Math.floor((len - winLen) / 2);
  let zeroLag = 0;
  for (let i = 0; i < winLen; i++) {
    const v = pcm[offset + i];
    zeroLag += v * v;
  }
  if (zeroLag < 1e-5) return 0;

  let bestLag = -1, bestCorr = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = winLen - lag;
    for (let i = 0; i < limit; i++) {
      corr += pcm[offset + i] * pcm[offset + i + lag];
    }
    const norm = corr / zeroLag;
    if (norm > bestCorr) {
      bestCorr = norm;
      bestLag = lag;
    }
  }
  return bestLag > 0 && bestCorr > 0.22 ? sampleRate / bestLag : 0;
}

function extractFeatures(pcm, sampleRate, yamnetLabel, yamnetScore) {
  let sumSq = 0, zc = 0;
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i];
    sumSq += s * s;
    if (i > 0 && ((pcm[i - 1] >= 0 && s < 0) || (pcm[i - 1] < 0 && s >= 0))) zc++;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, pcm.length));
  const zcr = zc / Math.max(1, pcm.length);
  const thr = Math.max(0.015, rms * 0.45);
  let first = 0, last = pcm.length - 1;
  while (first < pcm.length && Math.abs(pcm[first]) < thr) first++;
  while (last > first && Math.abs(pcm[last]) < thr) last--;
  const activeLen = Math.max(1, last - first + 1);
  const durationMs = Math.round((activeLen * 1000) / sampleRate);
  const mid = first + Math.floor(activeLen / 2);
  const p1 = estimatePitchHz(pcm, first, mid, sampleRate);
  const p2 = estimatePitchHz(pcm, mid, last + 1, sampleRate);
  const pitchHz = p1 > 0 && p2 > 0 ? (p1 + p2) / 2 : p1 > 0 ? p1 : p2 > 0 ? p2 : estimatePitchHz(pcm, 0, pcm.length, sampleRate);
  const pitchSlope = p1 > 0 && p2 > 0 ? p2 - p1 : 0;
  return { pitchHz, pitchSlope, durationMs, rmsEnergy: rms, zeroCrossingRate: zcr, yamnetLabel, yamnetScore };
}

function classifyIntent(features) {
  const cal = predictCalibratedAudio(features);
  if (cal) return { intentId: cal.intentId, confidence: cal.confidence, isCalibrated: true };

  const lbl = features.yamnetLabel.toLowerCase();
  const base = Math.min(0.95, Math.max(0.35, features.yamnetScore));
  if (lbl.includes("purr")) return { intentId: "PURRING", confidence: Math.max(0.65, base * 0.95), isCalibrated: false };
  if (lbl.includes("hiss") || lbl.includes("growl") || lbl.includes("snarl")) return { intentId: "ANNOYED", confidence: Math.max(0.68, base * 0.95), isCalibrated: false };
  if (lbl.includes("caterwaul") || lbl.includes("yowl")) return { intentId: "COMPLAINT", confidence: Math.max(0.62, base * 0.9), isCalibrated: false };

  let intentId = "ATTENTION";
  if (features.zeroCrossingRate > 0.24 && features.pitchHz < 220) intentId = "ANNOYED";
  else if (features.durationMs < 360 && features.pitchSlope >= 25) intentId = "GREETING";
  else if (features.rmsEnergy > 0.11 || (features.pitchHz > 620 && features.durationMs >= 320)) intentId = "HUNGRY";
  else if (features.durationMs > 520 && features.pitchSlope < -35) intentId = "COMPLAINT";

  return { intentId, confidence: Math.min(0.90, Math.max(0.55, 0.55 + base * 0.35)), isCalibrated: false };
}

export class WebCatAudioEngine {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.classifier = null;
    this.audioCtx = null;
    this.stream = null;
    this.processor = null;
    this.isListening = false;
    this.sensitivity = 0.28;
    this.waveform = new Array(36).fill(0.05);
    this.ringBuffer = new Float32Array(16000);
    this.ringOffset = 0;
    this.lastClassifyMs = 0;
    this.lastDetectionMs = 0;
  }

  setSensitivity(v) {
    this.sensitivity = Math.min(0.70, Math.max(0.10, v));
  }

  async ensureLoaded() {
    if (this.classifier) return;
    const audio = await FilesetResolver.forAudioTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.21/wasm"
    );
    this.classifier = await AudioClassifier.createFromOptions(audio, {
      baseOptions: { modelAssetPath: "./models/yamnet.tflite" },
      maxResults: 5,
      scoreThreshold: 0.08
    });
  }

  async start() {
    if (this.isListening) return;
    this.onUpdate({ statusText: "Caricamento modello YAMNet..." });
    await this.ensureLoaded();

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx({ sampleRate: 16000 });
    const source = this.audioCtx.createMediaStreamSource(this.stream);
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    const sampleRate = this.audioCtx.sampleRate;

    this.isListening = true;
    this.onUpdate({ isListening: true, statusText: `Ascolto attivo (${Math.round(sampleRate / 1000)} kHz)...`, error: null });

    this.processor.onaudioprocess = (ev) => {
      if (!this.isListening) return;
      const input = ev.inputBuffer.getChannelData(0);

      // Compute level for live waveform
      let sum = 0;
      for (let i = 0; i < input.length; i += 4) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / (input.length / 4));
      const level = Math.min(1, Math.max(0.05, rms * 5.5));
      this.waveform = [...this.waveform.slice(1), level];

      // Append to ~1s ring buffer
      if (input.length >= this.ringBuffer.length) {
        this.ringBuffer.set(input.subarray(input.length - this.ringBuffer.length));
      } else {
        this.ringBuffer.copyWithin(0, input.length);
        this.ringBuffer.set(input, this.ringBuffer.length - input.length);
      }

      const now = Date.now();
      if (now - this.lastClassifyMs < 260) {
        this.onUpdate({ waveform: this.waveform });
        return;
      }
      this.lastClassifyMs = now;

      try {
        const res = this.classifier.classify(this.ringBuffer, sampleRate);
        const cats = res?.[0]?.classifications?.[0]?.categories || [];
        const topCat = cats.find((c) => STRONG_CAT_LABELS.some((k) => c.categoryName.toLowerCase().includes(k)));
        const topAny = cats[0];
        const topRawLabel = topCat
          ? `${topCat.categoryName} (${Math.round(topCat.score * 100)}%)`
          : topAny
            ? `${topAny.categoryName} (${Math.round(topAny.score * 100)}%)`
            : "Silenzio";

        let newDetection = null;
        if (topCat && topCat.score >= this.sensitivity && now - this.lastDetectionMs > 1600) {
          this.lastDetectionMs = now;
          const features = extractFeatures(this.ringBuffer, sampleRate, topCat.categoryName, topCat.score);
          const { intentId, confidence, isCalibrated } = classifyIntent(features);
          newDetection = {
            id: crypto.randomUUID ? crypto.randomUUID() : `a_${now}`,
            timestampMs: now,
            intentId,
            confidence,
            features,
            isCalibrated,
            userConfirmed: false
          };
        }

        this.onUpdate({ waveform: this.waveform, topRawLabel, newDetection });
      } catch (e) {
        this.onUpdate({ waveform: this.waveform, error: `Errore YAMNet: ${e.message}` });
      }
    };

    source.connect(this.processor);
    this.processor.connect(this.audioCtx.destination);
  }

  stop() {
    this.isListening = false;
    try { this.processor?.disconnect(); } catch {}
    try { this.audioCtx?.close(); } catch {}
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch {}
    this.processor = null;
    this.audioCtx = null;
    this.stream = null;
    this.onUpdate({ isListening: false, topRawLabel: "In pausa" });
  }
}
