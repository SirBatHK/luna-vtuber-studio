/**
 * MediaPipe Tasks Vision FaceLandmarker (52 ARKit blendshapes + 3D head pose)
 * and PoseLandmarker (upper-body & arm motion) engine for iPhone videos and live cameras.
 */

const MEDIAPIPE_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18";
const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const POSE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

export class TrackingEngine {
  constructor() {
    this.faceLandmarker = null;
    this.poseLandmarker = null;
    this.ready = false;
    this.initializing = null;
    this.lastTimestamp = -1;
  }

  async init(onProgress) {
    if (this.ready) return;
    if (this.initializing) return this.initializing;

    this.initializing = (async () => {
      onProgress?.("Loading MediaPipe Vision WASM...");
      const vision = await import(`${MEDIAPIPE_CDN}/vision_bundle.mjs`);
      const filesetResolver = await vision.FilesetResolver.forVisionTasks(`${MEDIAPIPE_CDN}/wasm`);

      onProgress?.("Loading FaceLandmarker (52 ARKit blendshapes)...");
      this.faceLandmarker = await vision.FaceLandmarker.createFromOptions(filesetResolver, {
        baseOptions: {
          modelAssetPath: FACE_MODEL_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });

      onProgress?.("Loading PoseLandmarker (upper-body motion)...");
      this.poseLandmarker = await vision.PoseLandmarker.createFromOptions(filesetResolver, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numPoses: 1,
      });

      this.ready = true;
      onProgress?.("MediaPipe tracking ready");
    })();

    return this.initializing;
  }

  detectFrame(videoEl, includePose = true) {
    if (!this.ready || !videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
      return { face: null, pose: null };
    }

    // MediaPipe VIDEO mode requires strictly monotonically increasing integer ms timestamps
    let nowMs = Math.round(performance.now());
    if (nowMs <= this.lastTimestamp) {
      nowMs = this.lastTimestamp + 1;
    }
    this.lastTimestamp = nowMs;

    let face = null;
    let pose = null;
    try {
      face = this.faceLandmarker.detectForVideo(videoEl, nowMs);
    } catch (_) {
      face = null;
    }
    if (includePose && this.poseLandmarker) {
      try {
        pose = this.poseLandmarker.detectForVideo(videoEl, nowMs);
      } catch (_) {
        pose = null;
      }
    }
    return { face, pose };
  }

  drawOverlay(canvas, videoEl, face, pose) {
    if (!canvas || !videoEl || videoEl.videoWidth === 0) return;
    if (canvas.width !== videoEl.videoWidth || canvas.height !== videoEl.videoHeight) {
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Draw upper-body pose skeleton
    if (pose?.landmarks?.[0]) {
      const lm = pose.landmarks[0];
      const edges = [
        [11, 12],
        [11, 13],
        [13, 15],
        [12, 14],
        [14, 16],
      ];
      ctx.strokeStyle = "rgba(29, 138, 114, 0.9)";
      ctx.lineWidth = Math.max(2, canvas.width * 0.005);
      for (const [a, b] of edges) {
        if (!lm[a] || !lm[b]) continue;
        if ((lm[a].visibility ?? 1) < 0.4 || (lm[b].visibility ?? 1) < 0.4) continue;
        ctx.beginPath();
        ctx.moveTo(lm[a].x * canvas.width, lm[a].y * canvas.height);
        ctx.lineTo(lm[b].x * canvas.width, lm[b].y * canvas.height);
        ctx.stroke();
      }
    }

    // Draw subtle face anchor dots (eyes, nose, mouth contour)
    if (face?.faceLandmarks?.[0]) {
      const flm = face.faceLandmarks[0];
      const keyIndices = [1, 33, 133, 263, 362, 61, 291, 13, 14, 159, 145, 386, 374];
      ctx.fillStyle = "rgba(217, 79, 109, 0.95)";
      const r = Math.max(2, canvas.width * 0.006);
      for (const idx of keyIndices) {
        const pt = flm[idx];
        if (!pt) continue;
        ctx.beginPath();
        ctx.arc(pt.x * canvas.width, pt.y * canvas.height, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
