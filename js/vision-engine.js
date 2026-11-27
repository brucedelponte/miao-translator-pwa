// On-device 2-Stage Cat Vision Engine (EfficientDet-Lite2 + EfficientNet-Lite2 + MobileNetV3 Embedder)
import {
  FilesetResolver,
  ObjectDetector,
  ImageClassifier,
  ImageEmbedder
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21";
import { getProfileByName, matchCatName, matchLearnedPose } from "./storage.js";

const FELINE_KEYWORDS = ["cat", "siamese", "persian", "tabby", "egyptian", "lynx", "cougar", "angora", "kitty"];
const FABRIC_REJECT_KEYWORDS = [
  "quilt", "pillow", "blanket", "towel", "jersey", "sweatshirt",
  "sleeping bag", "wool", "fleece", "comforter", "handkerchief",
  "diaper", "vestment", "bath", "curtain", "sheet", "pajama", "poncho"
];

export class WebCatVisionEngine {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.detector = null;
    this.classifier = null;
    this.embedder = null;
    this.running = false;
    this.timerId = null;

    this.prevCenterX = -1;
    this.prevCenterY = -1;
    this.prevArea = -1;
    this.smoothedMotion = 0;
    this.stillSinceMs = 0;

    this.cropCanvas = document.createElement("canvas");
    this.snapCanvas = document.createElement("canvas");
    this.latestState = null;
    this.latestEmbedding = [];
  }

  async ensureLoaded() {
    if (this.detector && this.classifier && this.embedder) return;
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm"
    );
    this.detector = await ObjectDetector.createFromOptions(vision, {
      baseOptions: { modelAssetPath: "./models/efficientdet_lite2.tflite" },
      runningMode: "IMAGE",
      maxResults: 8,
      scoreThreshold: 0.24
    });
    this.classifier = await ImageClassifier.createFromOptions(vision, {
      baseOptions: { modelAssetPath: "./models/efficientnet_lite2.tflite" },
      runningMode: "IMAGE",
      maxResults: 5,
      scoreThreshold: 0.04
    });
    this.embedder = await ImageEmbedder.createFromOptions(vision, {
      baseOptions: { modelAssetPath: "./models/mobilenet_v3_small.tflite" },
      runningMode: "IMAGE",
      l2Normalize: true
    });
  }

  cropBox(sourceEl, srcW, srcH, normBox, margin = 0.06) {
    const mx = (normBox.right - normBox.left) * margin;
    const my = (normBox.bottom - normBox.top) * margin;
    const left = Math.max(0, Math.floor((normBox.left - mx) * srcW));
    const top = Math.max(0, Math.floor((normBox.top - my) * srcH));
    const right = Math.min(srcW, Math.ceil((normBox.right + mx) * srcW));
    const bottom = Math.min(srcH, Math.ceil((normBox.bottom + my) * srcH));
    const cw = right - left;
    const ch = bottom - top;
    if (cw < 16 || ch < 16) return null;
    this.cropCanvas.width = cw;
    this.cropCanvas.height = ch;
    const ctx = this.cropCanvas.getContext("2d");
    ctx.drawImage(sourceEl, left, top, cw, ch, 0, 0, cw, ch);
    return this.cropCanvas;
  }

  async embedFromDataUrl(dataUrl, normBox) {
    await this.ensureLoaded();
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = dataUrl;
    });
    const target = normBox ? this.cropBox(img, img.width, img.height, normBox, 0.05) || img : img;
    const res = this.embedder.embed(target);
    const vec = res?.embeddings?.[0]?.floatEmbedding;
    return vec ? Array.from(vec) : [];
  }

  startLoop(videoEl) {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      if (!this.running) return;
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && this.detector) {
        this.analyzeFrame(videoEl);
      }
      this.timerId = setTimeout(tick, 380);
    };
    tick();
  }

  stopLoop() {
    this.running = false;
    if (this.timerId) clearTimeout(this.timerId);
    this.timerId = null;
  }

  analyzeFrame(videoEl) {
    try {
      const w = videoEl.videoWidth;
      const h = videoEl.videoHeight;
      this.snapCanvas.width = w;
      this.snapCanvas.height = h;
      const sctx = this.snapCanvas.getContext("2d");
      sctx.drawImage(videoEl, 0, 0, w, h);

      const detRes = this.detector.detect(this.snapCanvas);
      const detections = detRes?.detections || [];

      const enriched = detections
        .map((obj) => {
          const topCat = obj.categories?.[0];
          if (!topCat) return null;
          const label = topCat.categoryName;
          const score = topCat.score;
          const b = obj.boundingBox;
          const norm = {
            left: Math.max(0, Math.min(1, b.originX / w)),
            top: Math.max(0, Math.min(1, b.originY / h)),
            right: Math.max(0, Math.min(1, (b.originX + b.width) / w)),
            bottom: Math.max(0, Math.min(1, (b.originY + b.height) / h))
          };

          const lower = label.toLowerCase();
          const isAnimalCandidate = lower === "cat" || lower === "dog" || lower === "teddy bear";
          let verifierLabels = [];
          let verifiedAsCat = lower === "cat";

          if (isAnimalCandidate && this.classifier) {
            const crop = this.cropBox(this.snapCanvas, w, h, norm, 0.06);
            if (crop) {
              const clsRes = this.classifier.classify(crop);
              const cats = clsRes?.classifications?.[0]?.categories || [];
              verifierLabels = cats.map((c) => `${c.categoryName} (${Math.round(c.score * 100)}%)`);
              const topName = (cats[0]?.categoryName || "").toLowerCase();
              const topScore = cats[0]?.score || 0;
              const felineHit = cats.find((c) =>
                FELINE_KEYWORDS.some((kw) => c.categoryName.toLowerCase().includes(kw))
              );
              const isFabric =
                FABRIC_REJECT_KEYWORDS.some((kw) => topName.includes(kw)) &&
                topScore >= 0.18 &&
                !felineHit;

              verifiedAsCat = !isFabric && ((felineHit && felineHit.score >= 0.06) || lower === "cat");
            }
          }

          return {
            label: verifiedAsCat ? "cat" : label,
            score,
            boundingBox: norm,
            verifierLabels,
            verifiedAsCat
          };
        })
        .filter(Boolean);

      const catObj = enriched.filter((d) => d.verifiedAsCat).sort((a, b) => b.score - a.score)[0];
      const now = Date.now();
      let currentEmb = [];
      let state;

      if (!catObj) {
        this.prevCenterX = -1;
        this.prevCenterY = -1;
        this.prevArea = -1;
        this.stillSinceMs = 0;
        this.smoothedMotion = 0;
        const labels = enriched.slice(0, 2).map((d) => `${d.label} (${Math.round(d.score * 100)}%)`);
        state = {
          catDetected: false,
          confidence: 0,
          recognizedCatName: null,
          recognizedCatSex: "UNKNOWN",
          recognizedCatBreed: null,
          catNameConfidence: 0,
          poseLearnedFromUser: false,
          visualStateId: null,
          aspectRatio: 0,
          motionLevel: 0,
          stillSeconds: 0,
          allDetections: enriched,
          topObjectsLabel: labels.length ? `Visto: ${labels.join(", ")}` : "Nessun oggetto rilevato"
        };
      } else {
        const norm = catObj.boundingBox;
        const boxW = Math.max(0.01, norm.right - norm.left);
        const boxH = Math.max(0.01, norm.bottom - norm.top);
        const aspectRatio = boxW / boxH;
        const area = boxW * boxH;
        const cx = (norm.left + norm.right) / 2;
        const cy = (norm.top + norm.bottom) / 2;

        const delta =
          this.prevCenterX >= 0
            ? Math.hypot(cx - this.prevCenterX, cy - this.prevCenterY) + Math.abs(area - this.prevArea) * 0.6
            : 0;
        this.prevCenterX = cx;
        this.prevCenterY = cy;
        this.prevArea = area;
        this.smoothedMotion = this.smoothedMotion * 0.65 + delta * 0.35;

        if (this.smoothedMotion < 0.028) {
          if (this.stillSinceMs === 0) this.stillSinceMs = now;
        } else {
          this.stillSinceMs = 0;
        }
        const stillSeconds = this.stillSinceMs > 0 ? Math.floor((now - this.stillSinceMs) / 1000) : 0;

        if (this.embedder) {
          const crop = this.cropBox(this.snapCanvas, w, h, norm, 0.05);
          if (crop) {
            const embRes = this.embedder.embed(crop);
            const raw = embRes?.embeddings?.[0]?.floatEmbedding;
            if (raw && raw.length) currentEmb = Array.from(raw);
          }
        }

        const nameMatch = matchCatName(currentEmb);
        const profile = nameMatch ? getProfileByName(nameMatch.name) : null;
        const learnedPose = matchLearnedPose(currentEmb, aspectRatio, this.smoothedMotion);

        let heuristicId = "SLEEPING_RESTING";
        if (this.smoothedMotion >= 0.048) heuristicId = "ACTIVE_MOVING";
        else if (area > 0.45 && this.smoothedMotion >= 0.014) heuristicId = "CURIOUS_CLOSE";
        else if (stillSeconds >= 3 || aspectRatio >= 1.08) heuristicId = "SLEEPING_RESTING";
        else if (aspectRatio < 0.90) heuristicId = "ALERT_SITTING";

        state = {
          catDetected: true,
          confidence: catObj.score,
          recognizedCatName: nameMatch?.name || null,
          recognizedCatSex: profile?.sex || "UNKNOWN",
          recognizedCatBreed: profile?.breed || null,
          catNameConfidence: nameMatch?.confidence || 0,
          poseLearnedFromUser: Boolean(learnedPose),
          visualStateId: learnedPose ? learnedPose.poseId : heuristicId,
          aspectRatio,
          motionLevel: this.smoothedMotion,
          stillSeconds,
          allDetections: enriched,
          topObjectsLabel: nameMatch
            ? `${nameMatch.name} (${Math.round(nameMatch.confidence * 100)}%)`
            : `Gatto (${Math.round(catObj.score * 100)}%)`
        };
      }

      this.latestState = state;
      this.latestEmbedding = currentEmb;
      this.onUpdate(state);
    } catch (e) {
      this.onUpdate({ error: `Errore visione: ${e.message}` });
    }
  }

  captureSnapshot() {
    if (!this.snapCanvas.width || !this.latestState) return null;
    const now = Date.now();
    const d = new Date(now);
    const pad = (n) => String(n).padStart(2, "0");
    const captureId = `capture_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const imageDataUrl = this.snapCanvas.toDataURL("image/jpeg", 0.88);
    const st = this.latestState;

    return {
      captureId,
      imageDataUrl,
      diagnosis: {
        captureId,
        timestampMs: now,
        imageWidth: this.snapCanvas.width,
        imageHeight: this.snapCanvas.height,
        modelFile: "efficientdet_lite2 + efficientnet_lite2 + mobilenet_v3_small",
        catDetected: st.catDetected,
        visualState: st.visualStateId,
        aspectRatio: st.aspectRatio,
        motionLevel: st.motionLevel,
        stillSeconds: st.stillSeconds,
        detections: st.allDetections,
        userNote: "",
        recognitionCorrect: null,
        catName: st.recognizedCatName,
        catNameConfidence: st.recognizedCatName ? st.catNameConfidence : null,
        userPoseLabel: null,
        userBreed: st.recognizedCatBreed || null,
        catEmbedding: this.latestEmbedding
      }
    };
  }
}
