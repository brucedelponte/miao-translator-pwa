// Local storage (IndexedDB for captures + localStorage for cat profiles & embeddings)

export const CAT_INTENTS = {
  HUNGRY: {
    id: "HUNGRY",
    title: "Fame / Urgenza",
    emoji: "🍽️",
    description: "Miagolio energico, insistente o prolungato: probabilmente vuole cibo o qualcosa subito.",
    color: "#ea580c"
  },
  GREETING: {
    id: "GREETING",
    title: "Saluto / Trillo",
    emoji: "👋",
    description: "Suono breve e ascendente: saluto amichevole o felicità nel vederti.",
    color: "#16a34a"
  },
  ATTENTION: {
    id: "ATTENTION",
    title: "Richiesta di attenzione",
    emoji: "👀",
    description: "Miagolio melodico o interrogativo: cerca gioco, coccole o interazione.",
    color: "#2563eb"
  },
  PURRING: {
    id: "PURRING",
    title: "Fusa / Relax",
    emoji: "😌",
    description: "Vibrazione ritmica a bassa frequenza: tranquillità, affetto o auto-conforto.",
    color: "#9333ea"
  },
  ANNOYED: {
    id: "ANNOYED",
    title: "Fastidio / Avvertimento",
    emoji: "😾",
    description: "Soffio, ringhio o vocalizzazione aspra: vuole spazio o qualcosa lo infastidisce.",
    color: "#dc2626"
  },
  COMPLAINT: {
    id: "COMPLAINT",
    title: "Lamento / Disagio",
    emoji: "😿",
    description: "Miagolio lungo e discendente: noia, porta chiusa o leggera frustrazione.",
    color: "#475569"
  }
};

export const CAT_VISUAL_STATES = {
  SLEEPING_RESTING: {
    id: "SLEEPING_RESTING",
    title: "Riposo / Sonno",
    emoji: "😴",
    description: "Immobile e disteso o raggomitolato: sta dormendo o si sta rilassando.",
    color: "#7c3aed"
  },
  ALERT_SITTING: {
    id: "ALERT_SITTING",
    title: "Vigile / Osservazione",
    emoji: "👀",
    description: "Postura eretta e ferma: osserva la stanza o controlla cosa fai.",
    color: "#0891b2"
  },
  CURIOUS_CLOSE: {
    id: "CURIOUS_CLOSE",
    title: "Curioso / Vicino",
    emoji: "🔍",
    description: "Molto vicino all'obiettivo o in avvicinamento: cerca contatto o esplora.",
    color: "#ea580c"
  },
  ACTIVE_MOVING: {
    id: "ACTIVE_MOVING",
    title: "Attivo / Gioco",
    emoji: "🐾",
    description: "Movimento evidente nell'inquadratura: sta camminando o giocando.",
    color: "#16a34a"
  },
  EATING_DRINKING: {
    id: "EATING_DRINKING",
    title: "Mangia / Beve",
    emoji: "🍽️",
    description: "Vicino alla ciotola o intento a mangiare o bere.",
    color: "#d97706"
  },
  GROOMING: {
    id: "GROOMING",
    title: "Si lava / Toeletta",
    emoji: "🧼",
    description: "Sta pulendo il pelo in tranquillità.",
    color: "#0284c7"
  }
};

export const CAT_SEX = {
  UNKNOWN: { id: "UNKNOWN", label: "Non specificato", symbol: "" },
  MALE: { id: "MALE", label: "Maschio", symbol: "♂️" },
  FEMALE: { id: "FEMALE", label: "Femmina", symbol: "♀️" }
};

const DB_NAME = "miao_translator_pwa_db";
const DB_VERSION = 1;
const STORE_CAPTURES = "captures";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CAPTURES)) {
        db.createObjectStore(STORE_CAPTURES, { keyPath: "captureId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllCaptures() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CAPTURES, "readonly");
    const req = tx.objectStore(STORE_CAPTURES).getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => (b.diagnosis?.timestampMs || 0) - (a.diagnosis?.timestampMs || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveCapture(captureObj) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CAPTURES, "readwrite");
    tx.objectStore(STORE_CAPTURES).put(captureObj);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCaptureById(captureId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CAPTURES, "readwrite");
    tx.objectStore(STORE_CAPTURES).delete(captureId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllCaptures() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CAPTURES, "readwrite");
    tx.objectStore(STORE_CAPTURES).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- Profiles, Identity & Pose Embeddings, Audio Calibration ---

const KEY_PROFILES = "miao_cat_profiles_v1";
const KEY_ID_SAMPLES = "miao_id_samples_v1";
const KEY_POSE_SAMPLES = "miao_pose_samples_v1";
const KEY_AUDIO_SAMPLES = "miao_audio_samples_v1";

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function getCatProfiles() {
  return readJson(KEY_PROFILES, []);
}

export function getProfileByName(name) {
  if (!name) return null;
  const lower = name.trim().toLowerCase();
  return getCatProfiles().find((p) => p.name.toLowerCase() === lower) || null;
}

export function upsertCatProfile(name, sex = "UNKNOWN", breed = "") {
  const cleaned = (name || "").trim();
  if (!cleaned) return getCatProfiles();
  const cleanedBreed = (breed || "").trim();
  const list = getCatProfiles();
  const idx = list.findIndex((p) => p.name.toLowerCase() === cleaned.toLowerCase());
  if (idx >= 0) {
    list[idx] = {
      ...list[idx],
      sex: sex && sex !== "UNKNOWN" ? sex : list[idx].sex,
      breed: cleanedBreed || list[idx].breed
    };
  } else {
    list.push({ name: cleaned, sex: sex || "UNKNOWN", breed: cleanedBreed });
  }
  writeJson(KEY_PROFILES, list);
  return list;
}

export function updateCatProfile(name, sex, breed) {
  const cleaned = (name || "").trim().toLowerCase();
  const list = getCatProfiles().map((p) =>
    p.name.toLowerCase() === cleaned ? { ...p, sex, breed: (breed || "").trim() } : p
  );
  writeJson(KEY_PROFILES, list);
  return list;
}

export function upsertIdentitySample(captureId, catName, embedding) {
  const filtered = readJson(KEY_ID_SAMPLES, []).filter((s) => s.captureId !== captureId);
  if (catName && embedding && embedding.length > 0) {
    upsertCatProfile(catName);
    filtered.push({ captureId, catName: catName.trim(), embedding });
  }
  writeJson(KEY_ID_SAMPLES, filtered.slice(-120));
}

export function upsertPoseSample(captureId, poseId, embedding, aspectRatio, motionLevel) {
  const filtered = readJson(KEY_POSE_SAMPLES, []).filter((s) => s.captureId !== captureId);
  if (poseId && embedding && embedding.length > 0) {
    filtered.push({ captureId, poseId, embedding, aspectRatio, motionLevel });
  }
  writeJson(KEY_POSE_SAMPLES, filtered.slice(-120));
}

export function removeSamplesForCapture(captureId) {
  writeJson(KEY_ID_SAMPLES, readJson(KEY_ID_SAMPLES, []).filter((s) => s.captureId !== captureId));
  writeJson(KEY_POSE_SAMPLES, readJson(KEY_POSE_SAMPLES, []).filter((s) => s.captureId !== captureId));
}

export function clearAllVisionSamples() {
  localStorage.removeItem(KEY_ID_SAMPLES);
  localStorage.removeItem(KEY_POSE_SAMPLES);
}

function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-8 ? dot / denom : 0;
}

export function matchCatName(embedding) {
  if (!embedding || !embedding.length) return null;
  const samples = readJson(KEY_ID_SAMPLES, []);
  if (!samples.length) return null;

  const scored = samples
    .filter((s) => s.embedding && s.embedding.length === embedding.length)
    .map((s) => ({ catName: s.catName, sim: cosineSimilarity(embedding, s.embedding) }))
    .sort((a, b) => b.sim - a.sim);

  const top = scored.slice(0, 3);
  if (!top.length || top[0].sim < 0.60) return null;

  const votes = {};
  let totalWeight = 0;
  for (const item of top) {
    if (item.sim < 0.54) continue;
    const w = item.sim * item.sim;
    votes[item.catName] = (votes[item.catName] || 0) + w;
    totalWeight += w;
  }
  let bestName = null, bestW = -1;
  for (const [name, w] of Object.entries(votes)) {
    if (w > bestW) { bestW = w; bestName = name; }
  }
  if (!bestName) return null;
  const topSim = top.find((x) => x.catName === bestName).sim;
  const share = Math.min(1, Math.max(0.4, bestW / Math.max(0.001, totalWeight)));
  const confidence = Math.min(0.99, Math.max(0.55, topSim * 0.75 + share * 0.25));
  return { name: bestName, confidence };
}

export function matchLearnedPose(embedding, aspectRatio, motionLevel) {
  if (!embedding || !embedding.length) return null;
  const samples = readJson(KEY_POSE_SAMPLES, []);
  if (!samples.length) return null;

  const scored = samples
    .filter((s) => s.embedding && s.embedding.length === embedding.length)
    .map((s) => {
      const visSim = cosineSimilarity(embedding, s.embedding);
      const rDiff = Math.min(1, Math.abs(aspectRatio - s.aspectRatio) / 1.2);
      const mDiff = Math.min(1, Math.abs(motionLevel - s.motionLevel) / 0.08);
      const kinSim = 1 - (rDiff * 0.6 + mDiff * 0.4);
      return { poseId: s.poseId, score: visSim * 0.72 + kinSim * 0.28 };
    })
    .sort((a, b) => b.score - a.score);

  if (!scored.length || scored[0].score < 0.72) return null;
  return scored[0];
}

// --- Audio Calibration ---
export function getAudioCalibrationSamples() {
  return readJson(KEY_AUDIO_SAMPLES, []);
}

export function addAudioCalibrationSample(intentId, features) {
  const list = getAudioCalibrationSamples();
  list.push({ intentId, features });
  writeJson(KEY_AUDIO_SAMPLES, list.slice(-60));
  return list.length;
}

export function clearAudioCalibration() {
  localStorage.removeItem(KEY_AUDIO_SAMPLES);
}

export function predictCalibratedAudio(features) {
  const samples = getAudioCalibrationSamples();
  if (!samples.length) return null;
  const scored = samples
    .map((s) => {
      const a = features, b = s.features;
      const dPitch = (a.pitchHz - b.pitchHz) / 300;
      const dSlope = (a.pitchSlope - b.pitchSlope) / 180;
      const dDur = (a.durationMs - b.durationMs) / 450;
      const dEnergy = (a.rmsEnergy - b.rmsEnergy) / 0.15;
      const dZcr = (a.zeroCrossingRate - b.zeroCrossingRate) / 0.12;
      const pen = a.yamnetLabel.toLowerCase() === b.yamnetLabel.toLowerCase() ? 0 : 0.45;
      const dist = Math.sqrt(dPitch ** 2 + dSlope ** 2 + dDur ** 2 + dEnergy ** 2 + dZcr ** 2 + pen ** 2);
      return { intentId: s.intentId, dist };
    })
    .sort((a, b) => a.dist - b.dist);

  const nearest = scored.slice(0, 3);
  if (nearest[0].dist > 1.15) return null;
  const votes = {};
  let totalW = 0;
  for (const n of nearest) {
    const w = 1 / (n.dist + 0.08);
    votes[n.intentId] = (votes[n.intentId] || 0) + w;
    totalW += w;
  }
  let bestId = null, bestW = -1;
  for (const [id, w] of Object.entries(votes)) {
    if (w > bestW) { bestW = w; bestId = id; }
  }
  const closeness = Math.min(0.96, Math.max(0.55, 1 - nearest[0].dist / 1.15));
  const share = Math.min(1, Math.max(0.4, bestW / totalW));
  return { intentId: bestId, confidence: Math.min(0.97, Math.max(0.55, closeness * 0.6 + share * 0.4)) };
}
