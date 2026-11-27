import {
  CAT_INTENTS,
  CAT_VISUAL_STATES,
  CAT_SEX,
  getAllCaptures,
  saveCapture,
  deleteCaptureById,
  clearAllCaptures,
  getCatProfiles,
  getProfileByName,
  upsertCatProfile,
  updateCatProfile,
  upsertIdentitySample,
  upsertPoseSample,
  removeSamplesForCapture,
  clearAllVisionSamples,
  getAudioCalibrationSamples,
  addAudioCalibrationSample,
  clearAudioCalibration
} from "./storage.js";
import { WebCatAudioEngine } from "./audio-engine.js";
import { WebCatVisionEngine } from "./vision-engine.js";

// Register Service Worker for PWA offline caching
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// --- Global App State ---
let activeTab = "audio";
let audioHistory = [];
let latestAudioDetection = null;
let savedCaptures = [];
let catProfiles = getCatProfiles();
let cameraStream = null;
let latestVisionState = null;

// --- DOM Refs ---
const el = (id) => document.getElementById(id);

// --- Tabs ---
function switchTab(tab) {
  activeTab = tab;
  el("tabAudio").classList.toggle("hidden", tab !== "audio");
  el("tabCamera").classList.toggle("hidden", tab !== "camera");
  el("tabBtnAudio").classList.toggle("tab-active", tab === "audio");
  el("tabBtnCamera").classList.toggle("tab-active", tab === "camera");
}
el("tabBtnAudio").addEventListener("click", () => switchTab("audio"));
el("tabBtnCamera").addEventListener("click", () => switchTab("camera"));

// --- Waveform Canvas ---
function drawWaveform(bars, isListening) {
  const canvas = el("waveformCanvas");
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const gap = 4;
  const bw = Math.max(2, (w - gap * (bars.length - 1)) / bars.length);
  ctx.fillStyle = isListening ? "#818cf8" : "#334155";
  bars.forEach((amp, i) => {
    const bh = isListening ? Math.max(4, amp * (h - 8)) : 6;
    const x = i * (bw + gap);
    const y = (h - bh) / 2;
    ctx.beginPath();
    ctx.roundRect(x, y, bw, bh, bw / 2);
    ctx.fill();
  });
}
drawWaveform(new Array(36).fill(0.05), false);

// --- Audio Engine ---
const audioEngine = new WebCatAudioEngine((patch) => {
  if (patch.waveform) drawWaveform(patch.waveform, audioEngine.isListening);
  if (patch.topRawLabel) el("audioRawLabel").textContent = patch.topRawLabel;
  if (patch.statusText) el("audioRawLabel").textContent = patch.statusText;
  if (patch.error) {
    el("audioError").textContent = patch.error;
    el("audioError").classList.remove("hidden");
  } else if (patch.error === null) {
    el("audioError").classList.add("hidden");
  }
  if (typeof patch.isListening === "boolean") {
    el("audioStatusBadge").textContent = patch.isListening ? "● In ascolto (on-device)" : "○ Microfono spento";
    el("audioStatusBadge").className = patch.isListening ? "font-semibold text-emerald-400" : "font-semibold text-slate-400";
    el("btnToggleMic").textContent = patch.isListening ? "Ferma ascolto" : "Avvia traduttore live";
    el("btnToggleMic").className = patch.isListening
      ? "w-full py-3 rounded-xl bg-rose-600 hover:bg-rose-500 font-semibold text-sm transition"
      : "w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 font-semibold text-sm transition";
  }
  if (patch.newDetection) {
    latestAudioDetection = patch.newDetection;
    audioHistory = [patch.newDetection, ...audioHistory].slice(0, 25);
    renderAudioCards();
  }
});

el("audioCalCount").textContent = getAudioCalibrationSamples().length;

el("btnToggleMic").addEventListener("click", async () => {
  if (audioEngine.isListening) {
    audioEngine.stop();
  } else {
    try {
      await audioEngine.start();
    } catch (e) {
      el("audioError").textContent = `Errore microfono: ${e.message}`;
      el("audioError").classList.remove("hidden");
    }
  }
});

el("sensitivitySlider").addEventListener("input", (e) => {
  const pct = Number(e.target.value);
  el("sensitivityVal").textContent = `${pct}%`;
  audioEngine.setSensitivity(pct / 100);
});

el("btnResetAudioCal").addEventListener("click", () => {
  const count = getAudioCalibrationSamples().length;
  if (!count) return;
  if (confirm(`Azzerare i ${count} esempi audio salvati per il tuo gatto?`)) {
    clearAudioCalibration();
    el("audioCalCount").textContent = "0";
  }
});

function renderAudioCards() {
  const card = el("latestAudioCard");
  if (!latestAudioDetection) return;
  const det = latestAudioDetection;
  const intent = CAT_INTENTS[det.intentId] || CAT_INTENTS.ATTENTION;
  const conf = Math.round(det.confidence * 100);
  const slope = det.features.pitchSlope > 20 ? "↗ ascendente" : det.features.pitchSlope < -20 ? "↘ discendente" : "→ stabile";
  const badge = det.isCalibrated ? " · ✨ Calibrato" : "";

  card.className = "rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-3 text-left";
  card.innerHTML = `
    <div class="flex items-center gap-3">
      <div class="text-3xl p-2.5 rounded-xl bg-slate-800">${intent.emoji}</div>
      <div class="flex-1">
        <div class="font-bold text-lg" style="color:${intent.color}">${intent.title}</div>
        <div class="text-xs text-slate-400">Confidenza: ${conf}% (${det.features.yamnetLabel})${badge}</div>
      </div>
    </div>
    <p class="text-xs text-slate-300">${intent.description}</p>
    <div class="text-[11px] text-slate-400">
      Pitch: ${Math.round(det.features.pitchHz)} Hz · Durata: ${det.features.durationMs} ms · ${slope}
    </div>
    <div class="grid grid-cols-2 gap-2 pt-1">
      <button id="btnAudioConfirm" class="py-2 rounded-xl bg-indigo-600/80 text-xs font-semibold" ${det.userConfirmed ? "disabled" : ""}>
        ${det.userConfirmed ? "Confermato ✓" : "Giusto ✓"}
      </button>
      <button id="btnAudioCorrect" class="py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs font-semibold">
        Correggi
      </button>
    </div>
  `;
  el("btnAudioConfirm")?.addEventListener("click", () => confirmAudio(det.id, det.intentId));
  el("btnAudioCorrect")?.addEventListener("click", () => openAudioCorrectionModal(det));

  if (audioHistory.length) {
    el("audioHistoryWrap").classList.remove("hidden");
    el("audioHistoryList").innerHTML = audioHistory
      .map((item) => {
        const it = CAT_INTENTS[item.intentId] || CAT_INTENTS.ATTENTION;
        const t = new Date(item.timestampMs).toLocaleTimeString();
        return `
          <div data-audio-id="${item.id}" class="flex items-center gap-3 p-3 rounded-xl bg-slate-900 border border-slate-800 cursor-pointer">
            <span class="text-2xl">${it.emoji}</span>
            <div class="flex-1">
              <div class="text-sm font-semibold">${it.title}</div>
              <div class="text-[11px] text-slate-400">${t} · ${item.features.yamnetLabel} · ${Math.round(item.features.pitchHz)} Hz</div>
            </div>
            <span class="text-xs font-bold" style="color:${it.color}">${item.userConfirmed ? "✓" : Math.round(item.confidence * 100) + "%"}</span>
          </div>
        `;
      })
      .join("");
    el("audioHistoryList").querySelectorAll("[data-audio-id]").forEach((row) => {
      row.addEventListener("click", () => {
        const found = audioHistory.find((x) => x.id === row.dataset.audioId);
        if (found) openAudioCorrectionModal(found);
      });
    });
  }
}

function confirmAudio(id, chosenIntentId) {
  const target = audioHistory.find((x) => x.id === id);
  if (!target) return;
  const count = addAudioCalibrationSample(chosenIntentId, target.features);
  el("audioCalCount").textContent = String(count);
  target.intentId = chosenIntentId;
  target.userConfirmed = true;
  target.isCalibrated = true;
  target.confidence = 1;
  if (latestAudioDetection?.id === id) latestAudioDetection = target;
  renderAudioCards();
}

function openAudioCorrectionModal(det) {
  showModal(`
    <h3 class="font-bold text-base">Cosa voleva dire il tuo gatto?</h3>
    <p class="text-xs text-slate-400">Salverò questo esempio nel profilo audio del tuo gatto.</p>
    <div class="space-y-2 pt-1">
      ${Object.values(CAT_INTENTS)
        .map(
          (it) => `
        <button data-pick-intent="${it.id}" class="w-full flex items-center gap-3 p-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-left text-sm">
          <span class="text-xl">${it.emoji}</span>
          <span class="font-medium">${it.title}</span>
        </button>`
        )
        .join("")}
    </div>
    <button id="btnCloseModal" class="w-full py-2 text-xs text-slate-400">Chiudi</button>
  `);
  el("modalContent").querySelectorAll("[data-pick-intent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      confirmAudio(det.id, btn.dataset.pickIntent);
      hideModal();
    });
  });
  el("btnCloseModal").addEventListener("click", hideModal);
}

// --- Vision Engine & Camera ---
const visionEngine = new WebCatVisionEngine((state) => {
  if (state.error) {
    el("cameraOverlayBadge").textContent = state.error;
    return;
  }
  latestVisionState = state;
  drawLiveOverlay(state);
  renderVisionStatus(state);
});

el("btnStartCamera").addEventListener("click", async () => {
  const btn = el("btnStartCamera");
  btn.textContent = "Caricamento modelli AI...";
  btn.disabled = true;
  try {
    await visionEngine.ensureLoaded();
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false
    });
    const video = el("cameraVideo");
    video.srcObject = cameraStream;
    await video.play();
    el("cameraStartOverlay").classList.add("hidden");
    el("btnCaptureFrame").disabled = false;
    visionEngine.startLoop(video);
  } catch (e) {
    btn.textContent = "Riprova fotocamera";
    btn.disabled = false;
    el("cameraOverlayBadge").textContent = `Errore: ${e.message}`;
  }
});

function drawLiveOverlay(state) {
  const canvas = el("overlayCanvas");
  const rect = canvas.getBoundingClientRect();
  if (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height)) {
    canvas.width = Math.max(1, Math.round(rect.width));
    canvas.height = Math.max(1, Math.round(rect.height));
  }
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const visual = state.visualStateId ? CAT_VISUAL_STATES[state.visualStateId] : null;
  const catColor = visual?.color || "#22c55e";

  (state.allDetections || []).forEach((det) => {
    const b = det.boundingBox;
    const x = b.left * canvas.width;
    const y = b.top * canvas.height;
    const w = (b.right - b.left) * canvas.width;
    const h = (b.bottom - b.top) * canvas.height;
    ctx.save();
    ctx.strokeStyle = det.verifiedAsCat ? catColor : "#f59e0b";
    ctx.lineWidth = det.verifiedAsCat ? 3 : 2;
    if (!det.verifiedAsCat) ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.stroke();
    ctx.restore();
  });

  if (state.catDetected && visual) {
    const sexSym = CAT_SEX[state.recognizedCatSex]?.symbol ? ` ${CAT_SEX[state.recognizedCatSex].symbol}` : "";
    const breedPart = state.recognizedCatBreed ? ` (${state.recognizedCatBreed})` : "";
    const who = state.recognizedCatName ? `🐱 ${state.recognizedCatName}${sexSym}${breedPart} · ` : "";
    el("cameraOverlayBadge").textContent = `${who}${visual.emoji} ${visual.title}`;
  } else {
    el("cameraOverlayBadge").textContent = state.topObjectsLabel || "Inquadra il tuo gatto...";
  }
}

function renderVisionStatus(state) {
  const card = el("visionStatusCard");
  const visual = state.visualStateId ? CAT_VISUAL_STATES[state.visualStateId] : null;
  if (!state.catDetected || !visual) {
    card.innerHTML = `
      <div class="flex items-center gap-3">
        <span class="text-3xl">🔍</span>
        <div>
          <div class="font-bold text-sm">Cerco il felino...</div>
          <div class="text-xs text-slate-400">${state.topObjectsLabel || ""}</div>
        </div>
      </div>
    `;
    return;
  }

  const sexSym = CAT_SEX[state.recognizedCatSex]?.symbol ? ` ${CAT_SEX[state.recognizedCatSex].symbol}` : "";
  const breedPart = state.recognizedCatBreed ? ` · ${state.recognizedCatBreed}` : "";
  const heading = state.recognizedCatName ? `🐱 ${state.recognizedCatName}${sexSym}${breedPart}` : visual.title;
  const posture = state.aspectRatio >= 1.05 ? "disteso/orizzontale" : "seduto/verticale";
  const learned = state.poseLearnedFromUser ? " · ✨ Appreso" : "";
  const idConf = state.recognizedCatName ? ` · Identità: ${Math.round(state.catNameConfidence * 100)}%` : "";

  card.innerHTML = `
    <div class="flex items-center gap-3">
      <div class="text-3xl p-2.5 rounded-xl bg-slate-800">${visual.emoji}</div>
      <div class="flex-1">
        <div class="font-bold text-base" style="color:${visual.color}">${heading}</div>
        ${state.recognizedCatName ? `<div class="text-xs font-semibold" style="color:${visual.color}">${visual.emoji} ${visual.title}</div>` : ""}
        <div class="text-[11px] text-slate-400">Visione: ${Math.round(state.confidence * 100)}%${idConf}${learned}</div>
      </div>
    </div>
    <p class="text-xs text-slate-300">${visual.description}</p>
    <div class="text-[11px] text-slate-400">
      Postura: ${posture} · Fermo da: ${state.stillSeconds}s · Movimento: ${Math.round(state.motionLevel * 1000)}
    </div>
  `;
}

// --- Captures & Roster ---
el("btnCaptureFrame").addEventListener("click", async () => {
  const snap = visionEngine.captureSnapshot();
  if (!snap) return;
  await saveCapture(snap);
  await reloadCaptures();
  const banner = el("captureBanner");
  banner.textContent = `✅ Salvato ${snap.captureId}`;
  banner.classList.remove("hidden");
});

el("btnExportJson").addEventListener("click", async () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    catProfiles: getCatProfiles(),
    captures: savedCaptures.map((c) => ({ ...c, imageDataUrl: undefined }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `miao_dataset_${Date.now()}.json`;
  a.click();
});

el("btnDeleteAllCaptures").addEventListener("click", async () => {
  if (!savedCaptures.length) return;
  if (!confirm(`Eliminare tutti i ${savedCaptures.length} scatti salvati?`)) return;
  await clearAllCaptures();
  clearAllVisionSamples();
  el("captureBanner").classList.add("hidden");
  await reloadCaptures();
});

async function reloadCaptures() {
  savedCaptures = await getAllCaptures();
  catProfiles = getCatProfiles();
  el("savedCaptureCount").textContent = String(savedCaptures.length);
  el("historyCountLabel").textContent = String(savedCaptures.length);
  renderRoster();
  renderLatestAndHistory();
}

function renderRoster() {
  const wrap = el("catRosterCard");
  if (!catProfiles.length) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");
  el("catRosterChips").innerHTML = catProfiles
    .map((p) => {
      const s = CAT_SEX[p.sex]?.symbol ? ` ${CAT_SEX[p.sex].symbol}` : "";
      const b = p.breed ? ` · ${p.breed}` : "";
      return `<button data-edit-cat="${p.name}" class="chip chip-selected">🐱 ${p.name}${s}${b}</button>`;
    })
    .join("");
  el("catRosterChips").querySelectorAll("[data-edit-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prof = getProfileByName(btn.dataset.editCat);
      if (prof) openEditProfileModal(prof);
    });
  });
}

function verdictHtml(captureId, verdict, compact = false) {
  const okCls = verdict === true ? "bg-emerald-600 text-white" : "bg-slate-800 text-slate-300";
  const errCls = verdict === false ? "bg-rose-600 text-white" : "bg-slate-800 text-slate-300";
  return `
    <div class="flex items-center gap-1.5">
      <button data-verdict-ok="${captureId}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold ${okCls}">
        ${compact ? "✓" : "✅ Corretto"}
      </button>
      <button data-verdict-err="${captureId}" class="px-2.5 py-1.5 rounded-lg text-xs font-bold ${errCls}">
        ${compact ? "✕" : "❌ Errato"}
      </button>
    </div>
  `;
}

function renderLatestAndHistory() {
  const latestWrap = el("latestCaptureWrap");
  const histWrap = el("captureHistoryWrap");

  if (!savedCaptures.length) {
    latestWrap.classList.add("hidden");
    histWrap.classList.add("hidden");
    return;
  }

  const latest = savedCaptures[0];
  const d = latest.diagnosis;
  const vis = d?.visualState ? CAT_VISUAL_STATES[d.visualState] : null;
  const namePrefix = d?.catName ? `🏷️ ${d.catName} · ` : "";
  const title = d?.catDetected && vis ? `${namePrefix}${vis.emoji} ${vis.title}` : namePrefix || "Nessun gatto confermato";
  const timeStr = new Date(d.timestampMs).toLocaleTimeString();

  latestWrap.classList.remove("hidden");
  latestWrap.innerHTML = `
    <div class="rounded-2xl bg-indigo-950/50 border border-indigo-800/60 p-4 space-y-3">
      <div class="flex items-center justify-between">
        <span class="text-xs font-bold text-indigo-200">📌 Ultimo scatto · ${timeStr}</span>
        <button data-del-cap="${latest.captureId}" class="text-xs text-rose-400 font-semibold">Elimina</button>
      </div>
      <div data-open-cap="${latest.captureId}" class="flex gap-3 cursor-pointer">
        <img src="${latest.imageDataUrl}" class="w-20 h-20 rounded-xl object-cover bg-black shrink-0" />
        <div class="flex-1 space-y-1 text-xs">
          <div class="font-bold text-sm">${title}</div>
          ${(d.detections || [])
            .slice(0, 3)
            .map((det) => `<div class="text-slate-300">${det.verifiedAsCat ? "🐱" : "•"} ${det.label} ${Math.round(det.score * 100)}%${det.verifierLabels?.[0] ? " → " + det.verifierLabels[0] : ""}</div>`)
            .join("")}
          ${d.userNote ? `<div class="text-indigo-300 font-medium">📝 ${d.userNote}</div>` : ""}
        </div>
      </div>
      ${verdictHtml(latest.captureId, d.recognitionCorrect, false)}
    </div>
  `;

  histWrap.classList.remove("hidden");
  el("captureHistoryList").innerHTML = savedCaptures
    .map((cap) => {
      const cd = cap.diagnosis;
      const cv = cd?.visualState ? CAT_VISUAL_STATES[cd.visualState] : null;
      const np = cd?.catName ? `🏷️ ${cd.catName} · ` : "";
      const rowTitle = cd?.catDetected && cv ? `${np}${cv.emoji} ${cv.title}` : np || (cd?.detections?.[0]?.label || "Nessun oggetto");
      return `
        <div class="flex items-center gap-2.5 p-2.5 rounded-xl bg-slate-900 border border-slate-800">
          <img data-open-cap="${cap.captureId}" src="${cap.imageDataUrl}" class="w-12 h-12 rounded-lg object-cover bg-black cursor-pointer shrink-0" />
          <div data-open-cap="${cap.captureId}" class="flex-1 min-w-0 cursor-pointer">
            <div class="text-xs font-semibold truncate">${rowTitle}</div>
            <div class="text-[11px] text-slate-400">${new Date(cd.timestampMs).toLocaleTimeString()}</div>
            ${cd.userNote ? `<div class="text-[11px] text-indigo-300 truncate">📝 ${cd.userNote}</div>` : ""}
          </div>
          ${verdictHtml(cap.captureId, cd.recognitionCorrect, true)}
          <button data-del-cap="${cap.captureId}" class="px-1.5 py-1 text-sm">🗑️</button>
        </div>
      `;
    })
    .join("");

  bindCaptureActions(latestWrap);
  bindCaptureActions(el("captureHistoryList"));
}

function bindCaptureActions(container) {
  container.querySelectorAll("[data-open-cap]").forEach((node) => {
    node.addEventListener("click", () => {
      const cap = savedCaptures.find((c) => c.captureId === node.dataset.openCap);
      if (cap) openCaptureDetailModal(cap);
    });
  });
  container.querySelectorAll("[data-del-cap]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.dataset.delCap;
      await deleteCaptureById(id);
      removeSamplesForCapture(id);
      await reloadCaptures();
    });
  });
  container.querySelectorAll("[data-verdict-ok]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await toggleVerdict(btn.dataset.verdictOk, true);
    });
  });
  container.querySelectorAll("[data-verdict-err]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await toggleVerdict(btn.dataset.verdictErr, false);
    });
  });
}

async function toggleVerdict(captureId, value) {
  const cap = savedCaptures.find((c) => c.captureId === captureId);
  if (!cap) return;
  cap.diagnosis.recognitionCorrect = cap.diagnosis.recognitionCorrect === value ? null : value;
  await saveCapture(cap);
  await reloadCaptures();
}

// --- Modals ---
function showModal(html) {
  el("modalContent").innerHTML = html;
  el("modalBackdrop").classList.remove("hidden");
}
function hideModal() {
  el("modalBackdrop").classList.add("hidden");
}
el("modalBackdrop").addEventListener("click", (e) => {
  if (e.target === el("modalBackdrop")) hideModal();
});

function openEditProfileModal(profile) {
  let sex = profile.sex || "UNKNOWN";
  showModal(`
    <h3 class="font-bold text-base">Modifica profilo: ${profile.name}</h3>
    <div class="space-y-2">
      <div class="text-xs text-slate-400 font-semibold">Sesso</div>
      <div class="flex gap-2">
        <button id="editSexM" class="chip ${sex === "MALE" ? "chip-selected" : ""}">♂️ Maschio</button>
        <button id="editSexF" class="chip ${sex === "FEMALE" ? "chip-selected" : ""}">♀️ Femmina</button>
      </div>
      <div class="text-xs text-slate-400 font-semibold pt-1">Razza</div>
      <input id="editProfBreed" type="text" value="${profile.breed || ""}" placeholder="Es. Ragdoll, Europeo..." class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-sm" />
    </div>
    <div class="flex justify-end gap-2 pt-2">
      <button id="btnCancelProf" class="px-4 py-2 text-xs text-slate-400">Annulla</button>
      <button id="btnSaveProf" class="px-4 py-2 rounded-xl bg-indigo-600 text-xs font-semibold">Salva</button>
    </div>
  `);
  const refreshSex = () => {
    el("editSexM").classList.toggle("chip-selected", sex === "MALE");
    el("editSexF").classList.toggle("chip-selected", sex === "FEMALE");
  };
  el("editSexM").addEventListener("click", () => { sex = sex === "MALE" ? "UNKNOWN" : "MALE"; refreshSex(); });
  el("editSexF").addEventListener("click", () => { sex = sex === "FEMALE" ? "UNKNOWN" : "FEMALE"; refreshSex(); });
  el("btnCancelProf").addEventListener("click", hideModal);
  el("btnSaveProf").addEventListener("click", async () => {
    updateCatProfile(profile.name, sex, el("editProfBreed").value);
    await reloadCaptures();
    hideModal();
  });
}

function openCaptureDetailModal(cap) {
  const d = cap.diagnosis;
  let newSex = "UNKNOWN";

  showModal(`
    <div class="flex items-center justify-between">
      <h3 class="font-bold text-sm">${cap.captureId}</h3>
      <button id="btnCloseDetail" class="text-xs text-slate-400">Chiudi</button>
    </div>
    <img src="${cap.imageDataUrl}" class="w-full max-h-60 object-contain rounded-xl bg-black" />
    <div class="text-[11px] text-slate-400">
      Stato: <strong class="text-slate-200">${d.visualState || "—"}</strong> · Fermo: ${d.stillSeconds}s · Ratio: ${(d.aspectRatio || 0).toFixed(2)}
    </div>

    <div class="space-y-1.5">
      <div class="text-xs font-semibold text-slate-300">Chi è questo gatto?</div>
      <div id="detailCatChips" class="flex flex-wrap gap-1.5">
        ${catProfiles
          .map((p) => {
            const sel = d.catName && d.catName.toLowerCase() === p.name.toLowerCase();
            const s = CAT_SEX[p.sex]?.symbol ? ` ${CAT_SEX[p.sex].symbol}` : "";
            return `<button data-assign-cat="${p.name}" class="chip ${sel ? "chip-selected" : ""}">🐱 ${p.name}${s}</button>`;
          })
          .join("")}
      </div>
      <div class="space-y-1.5 pt-1">
        <input id="inpNewCatName" type="text" placeholder="Nuovo gatto (es. Luna)" class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs" />
        <div class="flex items-center gap-1.5">
          <button id="btnNewSexM" class="chip">♂️ Maschio</button>
          <button id="btnNewSexF" class="chip">♀️ Femmina</button>
        </div>
        <div class="flex gap-2">
          <input id="inpNewCatBreed" type="text" placeholder="Razza (opz. es. Ragdoll)" class="flex-1 px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs" />
          <button id="btnAddNewCat" class="px-3 py-2 rounded-xl bg-indigo-600 text-xs font-semibold">+ Aggiungi</button>
        </div>
      </div>
    </div>

    <div class="space-y-1.5">
      <div class="text-xs font-semibold text-slate-300">Razza del gatto</div>
      <div class="flex gap-2">
        <input id="inpBreedEdit" type="text" value="${d.userBreed || ""}" placeholder="Es. Ragdoll, Europeo..." class="flex-1 px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs" />
        <button id="btnSaveBreed" class="px-3 py-2 rounded-xl bg-slate-700 text-xs font-semibold">Salva</button>
      </div>
    </div>

    <div class="space-y-1.5">
      <div class="text-xs font-semibold text-slate-300">Atteggiamento reale</div>
      <div class="flex flex-wrap gap-1.5">
        ${Object.values(CAT_VISUAL_STATES)
          .map((st) => `<button data-assign-pose="${st.id}" class="chip ${d.userPoseLabel === st.id ? "chip-selected" : ""}">${st.emoji} ${st.title.split(" /")[0]}</button>`)
          .join("")}
      </div>
    </div>

    <div class="space-y-1.5">
      <div class="text-xs font-semibold text-slate-300">Riconoscimento corretto?</div>
      <div id="detailVerdictSlot">${verdictHtml(cap.captureId, d.recognitionCorrect, false)}</div>
    </div>

    <div class="space-y-1.5">
      <div class="text-xs font-semibold text-slate-300">Nota sullo scatto</div>
      <textarea id="inpNoteEdit" rows="2" placeholder="Es. Ragdoll che dorme sul divano..." class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs">${d.userNote || ""}</textarea>
      <div class="flex justify-between items-center">
        <button id="btnDeleteDetail" class="px-3 py-2 rounded-xl bg-rose-950/60 border border-rose-800 text-xs text-rose-300 font-semibold">Elimina</button>
        <button id="btnSaveNote" class="px-4 py-2 rounded-xl bg-indigo-600 text-xs font-semibold">Salva nota</button>
      </div>
    </div>
  `);

  el("btnCloseDetail").addEventListener("click", hideModal);

  const ensureEmb = async () => {
    if (d.catEmbedding && d.catEmbedding.length) return d.catEmbedding;
    const box = d.detections?.find((x) => x.verifiedAsCat)?.boundingBox || d.detections?.[0]?.boundingBox || null;
    const emb = await visionEngine.embedFromDataUrl(cap.imageDataUrl, box);
    d.catEmbedding = emb;
    return emb;
  };

  const assignCat = async (name) => {
    const cleaned = name ? name.trim() : null;
    const changed = (d.catName || "").toLowerCase() !== (cleaned || "").toLowerCase();
    const emb = cleaned ? await ensureEmb() : d.catEmbedding || [];
    const prof = cleaned ? getProfileByName(cleaned) : null;
    d.catName = cleaned;
    d.catNameConfidence = cleaned ? 1 : null;
    if (prof?.breed && !d.userBreed) d.userBreed = prof.breed;
    if (changed) d.recognitionCorrect = false;
    await saveCapture(cap);
    upsertIdentitySample(cap.captureId, cleaned, emb);
    await reloadCaptures();
    openCaptureDetailModal(cap);
  };

  el("detailCatChips").querySelectorAll("[data-assign-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetName = btn.dataset.assignCat;
      const isSame = d.catName && d.catName.toLowerCase() === targetName.toLowerCase();
      assignCat(isSame ? null : targetName);
    });
  });

  el("btnNewSexM").addEventListener("click", () => {
    newSex = newSex === "MALE" ? "UNKNOWN" : "MALE";
    el("btnNewSexM").classList.toggle("chip-selected", newSex === "MALE");
    el("btnNewSexF").classList.remove("chip-selected");
  });
  el("btnNewSexF").addEventListener("click", () => {
    newSex = newSex === "FEMALE" ? "UNKNOWN" : "FEMALE";
    el("btnNewSexF").classList.toggle("chip-selected", newSex === "FEMALE");
    el("btnNewSexM").classList.remove("chip-selected");
  });

  el("btnAddNewCat").addEventListener("click", async () => {
    const nm = el("inpNewCatName").value.trim();
    if (!nm) return;
    upsertCatProfile(nm, newSex, el("inpNewCatBreed").value.trim());
    catProfiles = getCatProfiles();
    await assignCat(nm);
  });

  el("btnSaveBreed").addEventListener("click", async () => {
    const br = el("inpBreedEdit").value.trim() || null;
    const changed = (d.userBreed || "").toLowerCase() !== (br || "").toLowerCase();
    d.userBreed = br;
    if (changed && br) d.recognitionCorrect = false;
    if (d.catName && br) {
      const existing = getProfileByName(d.catName);
      if (existing) updateCatProfile(d.catName, existing.sex, br);
    }
    await saveCapture(cap);
    await reloadCaptures();
    openCaptureDetailModal(cap);
  });

  el("modalContent").querySelectorAll("[data-assign-pose]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.assignPose;
      const chosen = d.userPoseLabel === pid ? null : pid;
      const changed = chosen && chosen !== d.visualState;
      const emb = chosen ? await ensureEmb() : d.catEmbedding || [];
      d.userPoseLabel = chosen;
      if (chosen) d.visualState = chosen;
      if (changed) d.recognitionCorrect = false;
      await saveCapture(cap);
      upsertPoseSample(cap.captureId, chosen, emb, d.aspectRatio || 1, d.motionLevel || 0);
      await reloadCaptures();
      openCaptureDetailModal(cap);
    });
  });

  el("detailVerdictSlot").querySelector("[data-verdict-ok]")?.addEventListener("click", async () => {
    await toggleVerdict(cap.captureId, true);
    openCaptureDetailModal(cap);
  });
  el("detailVerdictSlot").querySelector("[data-verdict-err]")?.addEventListener("click", async () => {
    await toggleVerdict(cap.captureId, false);
    openCaptureDetailModal(cap);
  });

  el("btnSaveNote").addEventListener("click", async () => {
    d.userNote = el("inpNoteEdit").value.trim();
    await saveCapture(cap);
    await reloadCaptures();
    hideModal();
  });

  el("btnDeleteDetail").addEventListener("click", async () => {
    await deleteCaptureById(cap.captureId);
    removeSamplesForCapture(cap.captureId);
    await reloadCaptures();
    hideModal();
  });
}

// Initial load
reloadCaptures();
