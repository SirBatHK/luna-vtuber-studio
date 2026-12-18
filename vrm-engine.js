import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { Reference25DAvatar } from "./reference-avatar.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

export class VRMEngine {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.vrm = null;
    this.isVRM0 = false;
    this.avatarMode = "reference"; // "reference" (2.5D rig of user's image) | "vrm" (3D VRM 1.0)
    this.refAvatar = new Reference25DAvatar();
    this.clock = new THREE.Clock();
    this.elapsed = 0;

    // Framing anchors (auto-measured when a VRM loads)
    this.headY = 1.48;
    this.chestY = 1.24;
    this.hipsY = 0.90;
    this.currentCamPreset = "bust";

    // Tracking & expression state
    this.smoothFactor = 0.55;
    this.expressionGain = 1.15;
    this.autoBlinkEnabled = true;
    this.bodyTrackingEnabled = true;
    this.mirrorTracking = true;
    this.isTrackingFace = false;
    this.isTrackingBody = false;

    this.manualEmotion = "neutral";
    this.manualVowels = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this.audioVowels = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this.audioLevel = 0;
    this.activeVowelTag = "--";

    // Smoothed targets
    this.targetHeadEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this.smoothHeadEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this.targetSpineEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this.smoothSpineEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this.smoothLookAt = new THREE.Vector3(0, 1.48, 2.0);
    this.targetLookAt = new THREE.Vector3(0, 1.48, 2.0);
    this.smoothBlend = {};
    this.armTargets = {
      leftUpperArm: new THREE.Euler(0, 0, -1.12, "XYZ"),
      leftLowerArm: new THREE.Euler(0, 0, -0.14, "XYZ"),
      rightUpperArm: new THREE.Euler(0, 0, 1.12, "XYZ"),
      rightLowerArm: new THREE.Euler(0, 0, 0.14, "XYZ"),
    };
    this.armSmooth = {
      leftUpperArm: new THREE.Euler(0, 0, -1.12, "XYZ"),
      leftLowerArm: new THREE.Euler(0, 0, -0.14, "XYZ"),
      rightUpperArm: new THREE.Euler(0, 0, 1.12, "XYZ"),
      rightLowerArm: new THREE.Euler(0, 0, 0.14, "XYZ"),
    };

    // Blink timer
    this.nextBlinkAt = 2.5;
    this.blinkPhase = 0;

    // LookAt target Object3D
    this.lookAtObj = new THREE.Object3D();
    this.lookAtObj.position.set(0, 1.48, 2.0);

    this._initScene();
    this._animate();
  }

  _initScene() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    this.scene.add(this.lookAtObj);

    this.camera = new THREE.PerspectiveCamera(28, 16 / 9, 0.1, 30);
    this.camera.position.set(0, 1.42, 1.85);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 1.32, 0);
    this.controls.minDistance = 0.45;
    this.controls.maxDistance = 5.5;
    this.controls.update();

    // Warm daylight 3-point studio rig
    const hemi = new THREE.HemisphereLight(0xfffaf4, 0xd9d2c8, 1.15);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff6ec, 1.35);
    key.position.set(1.8, 2.6, 2.4);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xeef3ff, 0.72);
    rim.position.set(-2.2, 1.8, -1.8);
    this.scene.add(rim);

    // Subtle soft studio floor disc
    const floorGeo = new THREE.CircleGeometry(1.1, 48);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0xdad5cc,
      transparent: true,
      opacity: 0.35,
    });
    this.floorDisc = new THREE.Mesh(floorGeo, floorMat);
    this.floorDisc.rotation.x = -Math.PI / 2;
    this.floorDisc.position.y = 0.001;
    this.scene.add(this.floorDisc);

    this.setBackground("studio");

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.canvas.parentElement);
    this.resize();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  setBackground(mode) {
    const frame = this.canvas.parentElement;
    if (mode === "green") {
      this.scene.background = new THREE.Color(0x00b140);
      this.floorDisc.visible = false;
      if (frame) frame.style.background = "#00b140";
    } else if (mode === "cozy") {
      this.scene.background = new THREE.Color(0xf3ebe1);
      this.floorDisc.visible = true;
      this.floorDisc.material.color.setHex(0xd6c7b4);
      if (frame) frame.style.background = "#f3ebe1";
    } else if (mode === "dark") {
      this.scene.background = new THREE.Color(0x212328);
      this.floorDisc.visible = true;
      this.floorDisc.material.color.setHex(0x16171a);
      if (frame) frame.style.background = "#212328";
    } else {
      // Studio porcelain
      this.scene.background = new THREE.Color(0xf2efe9);
      this.floorDisc.visible = true;
      this.floorDisc.material.color.setHex(0xdad5cc);
      if (frame) frame.style.background = "radial-gradient(circle at 50% 35%, #ffffff 0%, #edeae3 100%)";
    }
  }

  setCameraPreset(preset) {
    this.currentCamPreset = preset;
    if (preset === "face") {
      this.camera.position.set(0, this.headY + 0.02, 0.88);
      this.controls.target.set(0, this.headY - 0.01, 0);
    } else if (preset === "full") {
      this.camera.position.set(0, this.hipsY + 0.04, 3.85);
      this.controls.target.set(0, this.hipsY - 0.08, 0);
    } else {
      // Bust framing
      this.camera.position.set(0, this.headY - 0.09, 1.55);
      this.controls.target.set(0, this.chestY + 0.14, 0);
    }
    this.controls.update();
  }

  async loadReferenceAvatar(imageUrl, label = "Reference Avatar") {
    this.callbacks.onStatus?.("loading", `Loading ${label}...`);
    if (!this.refAvatar.group.parent) {
      this.scene.add(this.refAvatar.group);
    }
    await this.refAvatar.load(imageUrl);
    this.setAvatarMode("reference");
    this.callbacks.onStatus?.("ready", `${label} (2.5D Rig)`);
    this.callbacks.onVRMLoaded?.({
      name: label,
      version: "2.5D Live Rig",
      expressionCount: 16,
      expressions: ["happy", "angry", "sad", "relaxed", "surprised", "blink", "blink_smile", "wink", "aa", "ih", "ou", "ee", "oh"],
      isCharakuruFormat: false,
      isReferenceAvatar: true,
    });
  }

  setAvatarMode(mode) {
    this.avatarMode = mode;
    if (this.refAvatar) {
      this.refAvatar.group.visible = mode === "reference";
    }
    if (this.vrm) {
      this.vrm.scene.visible = mode === "vrm";
    }
    if (mode === "reference" && this.refAvatar?.ready) {
      this.headY = this.refAvatar.headY;
      this.chestY = this.refAvatar.chestY;
      this.hipsY = this.refAvatar.hipsY;
      this.setCameraPreset(this.currentCamPreset);
    } else if (mode === "vrm" && this.vrm) {
      this._measureVRMHeights(this.vrm);
      this.setCameraPreset(this.currentCamPreset);
    }
  }

  _measureVRMHeights(vrm) {
    vrm.scene.updateMatrixWorld(true);
    const headNode = vrm.humanoid?.getNormalizedBoneNode("head");
    const chestNode = vrm.humanoid?.getNormalizedBoneNode("chest") || vrm.humanoid?.getNormalizedBoneNode("spine");
    const hipsNode = vrm.humanoid?.getNormalizedBoneNode("hips");
    const tmp = new THREE.Vector3();
    if (headNode) {
      headNode.getWorldPosition(tmp);
      this.headY = tmp.y;
    }
    if (chestNode) {
      chestNode.getWorldPosition(tmp);
      this.chestY = tmp.y;
    }
    if (hipsNode) {
      hipsNode.getWorldPosition(tmp);
      this.hipsY = tmp.y;
    }
  }

  async loadVRM(url, label = "VRM Model") {
    this.callbacks.onStatus?.("loading", `Loading ${label}...`);

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    return new Promise((resolve, reject) => {
      loader.load(
        url,
        (gltf) => {
          const vrm = gltf.userData.vrm;
          if (!vrm) {
            reject(new Error("File is not a valid VRM model."));
            return;
          }

          if (this.vrm) {
            this.scene.remove(this.vrm.scene);
            VRMUtils.deepDispose(this.vrm.scene);
          }

          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.removeUnnecessaryJoints(gltf.scene);

          // Rotate VRM 0.x models to face +Z camera cleanly; VRM 1.0 already faces +Z
          this.isVRM0 = vrm.meta?.metaVersion === "0";
          if (this.isVRM0) {
            VRMUtils.rotateVRM0(vrm);
          }

          vrm.scene.traverse((obj) => {
            obj.frustumCulled = false;
          });

          this.vrm = vrm;
          this.scene.add(vrm.scene);

          if (vrm.lookAt) {
            vrm.lookAt.target = this.lookAtObj;
          }

          // Place avatar into relaxed A-pose instead of T-pose and switch to VRM mode
          this._resetRestPose();
          this.setAvatarMode("vrm");

          const exprNames = vrm.expressionManager
            ? vrm.expressionManager.expressions.map((e) => e.expressionName)
            : [];
          const hasCharakuruCustom = exprNames.includes("blink_smile") || exprNames.includes("happy_eye");
          const metaName = vrm.meta?.name || label;
          const vrmVer = this.isVRM0 ? "VRM 0.x" : "VRM 1.0";

          this.callbacks.onStatus?.("ready", `${metaName} (${vrmVer})`);
          this.callbacks.onVRMLoaded?.({
            name: metaName,
            version: vrmVer,
            expressionCount: exprNames.length,
            expressions: exprNames,
            isCharakuruFormat: hasCharakuruCustom,
            isReferenceAvatar: false,
          });
          resolve(vrm);
        },
        undefined,
        (err) => {
          this.callbacks.onStatus?.("idle", "Failed to load VRM");
          reject(err);
        }
      );
    });
  }

  _resetRestPose() {
    if (!this.vrm?.humanoid) return;
    this.armTargets.leftUpperArm.set(0, 0, -1.12);
    this.armTargets.leftLowerArm.set(0, 0, -0.14);
    this.armTargets.rightUpperArm.set(0, 0, 1.12);
    this.armTargets.rightLowerArm.set(0, 0, 0.14);
    for (const k of Object.keys(this.armSmooth)) {
      this.armSmooth[k].copy(this.armTargets[k]);
    }
  }

  setManualEmotion(emotion) {
    this.manualEmotion = emotion;
  }

  setManualVowel(vowel, value) {
    this.manualVowels[vowel] = clamp(value, 0, 1);
  }

  /**
   * Apply MediaPipe FaceLandmarker result (52 ARKit blendshapes + 4x4 matrix).
   */
  applyFaceTracking(faceResult) {
    if (!faceResult || !faceResult.faceBlendshapes || faceResult.faceBlendshapes.length === 0) {
      this.isTrackingFace = false;
      return;
    }
    this.isTrackingFace = true;

    const cats = faceResult.faceBlendshapes[0].categories;
    const bs = {};
    for (let i = 0; i < cats.length; i++) {
      bs[cats[i].categoryName] = cats[i].score;
    }

    // Smooth blendshape dict
    const alpha = 1.0 - clamp(this.smoothFactor, 0.1, 0.92);
    for (const [k, v] of Object.entries(bs)) {
      this.smoothBlend[k] = lerp(this.smoothBlend[k] ?? v, v, alpha);
    }

    // Head rotation from facial transformation matrix
    if (faceResult.facialTransformationMatrixes && faceResult.facialTransformationMatrixes.length > 0) {
      const matData = faceResult.facialTransformationMatrixes[0].data;
      const m = new THREE.Matrix4().fromArray(matData);
      const euler = new THREE.Euler().setFromRotationMatrix(m, "YXZ");
      const mirror = this.mirrorTracking ? -1 : 1;
      const vrmSign = this.isVRM0 ? -1 : 1;
      this.targetHeadEuler.set(
        clamp(euler.x * 0.85, -0.65, 0.65),
        clamp(euler.y * 0.95 * mirror * vrmSign, -0.85, 0.85),
        clamp(euler.z * 0.85 * mirror * vrmSign, -0.55, 0.55),
        "YXZ"
      );
    }

    // Eye gaze target
    const lookX =
      ((this.smoothBlend.eyeLookOutLeft || 0) - (this.smoothBlend.eyeLookInLeft || 0) +
        (this.smoothBlend.eyeLookInRight || 0) - (this.smoothBlend.eyeLookOutRight || 0)) *
      0.5;
    const lookY =
      ((this.smoothBlend.eyeLookUpLeft || 0) + (this.smoothBlend.eyeLookUpRight || 0) -
        (this.smoothBlend.eyeLookDownLeft || 0) - (this.smoothBlend.eyeLookDownRight || 0)) *
      0.5;
    const mirror = this.mirrorTracking ? -1 : 1;
    this.targetLookAt.set(lookX * 1.4 * mirror, this.headY + lookY * 0.8, 2.0);
  }

  /**
   * Apply MediaPipe PoseLandmarker upper-body landmarks to spine and arms.
   */
  applyPoseTracking(poseResult) {
    if (!this.bodyTrackingEnabled || !poseResult || !poseResult.landmarks || poseResult.landmarks.length === 0) {
      this.isTrackingBody = false;
      return;
    }
    const lm = poseResult.landmarks[0];
    if (!lm || lm.length < 17) {
      this.isTrackingBody = false;
      return;
    }
    this.isTrackingBody = true;

    const lShoulder = lm[11];
    const rShoulder = lm[12];
    const lElbow = lm[13];
    const rElbow = lm[14];
    const lWrist = lm[15];
    const rWrist = lm[16];

    const mirror = this.mirrorTracking ? -1 : 1;
    const sign = this.isVRM0 ? -1 : 1;

    // Shoulder tilt -> gentle torso roll & yaw
    const dx = rShoulder.x - lShoulder.x;
    const dy = rShoulder.y - lShoulder.y;
    const dz = (rShoulder.z || 0) - (lShoulder.z || 0);
    const shoulderRoll = clamp(Math.atan2(dy, Math.abs(dx) + 1e-4) * 0.65, -0.35, 0.35);
    const shoulderYaw = clamp(dz * 0.75, -0.45, 0.45);
    this.targetSpineEuler.set(0, shoulderYaw * mirror * sign, shoulderRoll * mirror * sign, "YXZ");

    // Arms (only drive when elbows are visible in frame, else relax naturally)
    const driveArm = (shoulder, elbow, wrist, isLeft) => {
      const vis = Math.min(shoulder.visibility ?? 1, elbow.visibility ?? 1);
      const restZ = isLeft ? -1.12 : 1.12;
      if (vis < 0.45) {
        return {
          upper: new THREE.Euler(0, 0, restZ, "XYZ"),
          lower: new THREE.Euler(0, 0, isLeft ? -0.14 : 0.14, "XYZ"),
        };
      }
      const vx = (elbow.x - shoulder.x) * (this.mirrorTracking ? -1 : 1);
      const vy = -(elbow.y - shoulder.y); // up is positive
      const angle = Math.atan2(vy, Math.abs(vx) + 0.08);
      // In VRM normalized bones: +Z lifts left arm up, -Z lowers left arm down; opposite for right arm
      const upperZ = isLeft
        ? clamp(angle * 0.9, -1.32, 1.15)
        : clamp(-angle * 0.9, -1.15, 1.32);
      const upperX = clamp(((elbow.z || 0) - (shoulder.z || 0)) * -1.4, -0.8, 0.8);

      let lowerZ = isLeft ? -0.18 : 0.18;
      if ((wrist.visibility ?? 0) > 0.45) {
        const fx = (wrist.x - elbow.x) * (this.mirrorTracking ? -1 : 1);
        const fy = -(wrist.y - elbow.y);
        const foreAngle = Math.atan2(fy, Math.abs(fx) + 0.08);
        const bend = clamp(foreAngle - angle, -1.2, 1.2);
        lowerZ = (isLeft ? bend : -bend) * 0.75;
      }

      return {
        upper: new THREE.Euler(upperX, 0, upperZ, "XYZ"),
        lower: new THREE.Euler(0, 0, lowerZ, "XYZ"),
      };
    };

    // When mirrored, user's right arm moves avatar's left arm like a mirror
    const leftData = this.mirrorTracking
      ? driveArm(rShoulder, rElbow, rWrist, true)
      : driveArm(lShoulder, lElbow, lWrist, true);
    const rightData = this.mirrorTracking
      ? driveArm(lShoulder, lElbow, lWrist, false)
      : driveArm(rShoulder, rElbow, rWrist, false);

    this.armTargets.leftUpperArm.copy(leftData.upper);
    this.armTargets.leftLowerArm.copy(leftData.lower);
    this.armTargets.rightUpperArm.copy(rightData.upper);
    this.armTargets.rightLowerArm.copy(rightData.lower);
  }

  /**
   * Analyze live WebAudio AnalyserNode for audio-driven anime vowel lip-sync.
   */
  updateAudioLipSync(analyser) {
    if (!analyser) {
      this.audioLevel = lerp(this.audioLevel, 0, 0.25);
      for (const k of Object.keys(this.audioVowels)) {
        this.audioVowels[k] = lerp(this.audioVowels[k], 0, 0.25);
      }
      this.activeVowelTag = "--";
      return { level: this.audioLevel, vowel: this.activeVowelTag };
    }

    const bins = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(bins);

    // Frequency bands (approx 48kHz / 1024 FFT -> ~47 Hz per bin)
    const bandAvg = (lo, hi) => {
      let sum = 0;
      const end = Math.min(hi, bins.length - 1);
      for (let i = lo; i <= end; i++) sum += bins[i];
      return sum / Math.max(1, end - lo + 1) / 255;
    };

    const low = bandAvg(4, 14);    // 200-650 Hz (F1: OU/OH/AA)
    const mid = bandAvg(15, 34);   // 700-1600 Hz (AA/OH)
    const hiMid = bandAvg(35, 68); // 1650-3200 Hz (EE/IH)
    const energy = clamp((low * 0.45 + mid * 0.4 + hiMid * 0.25) * 2.2, 0, 1);
    this.audioLevel = lerp(this.audioLevel, energy, 0.45);

    const next = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    let tag = "--";
    if (this.audioLevel > 0.08) {
      if (mid > low * 0.9 && mid > hiMid * 1.05) {
        next.aa = clamp(this.audioLevel * 1.15, 0, 1);
        tag = "AA";
      } else if (hiMid > mid * 1.15) {
        next.ih = clamp(this.audioLevel * 0.95, 0, 1);
        next.ee = clamp(this.audioLevel * 0.45, 0, 1);
        tag = "IH";
      } else if (low > mid * 1.15) {
        next.ou = clamp(this.audioLevel * 0.95, 0, 1);
        next.oh = clamp(this.audioLevel * 0.4, 0, 1);
        tag = "OU";
      } else {
        next.ee = clamp(this.audioLevel * 0.85, 0, 1);
        next.aa = clamp(this.audioLevel * 0.4, 0, 1);
        tag = "EE";
      }
    }

    for (const k of Object.keys(next)) {
      this.audioVowels[k] = lerp(this.audioVowels[k], next[k], 0.42);
    }
    this.activeVowelTag = tag;
    return { level: this.audioLevel, vowel: tag };
  }

  _setExpr(name, value) {
    if (!this.vrm?.expressionManager) return;
    if (this.vrm.expressionManager.getExpression(name)) {
      this.vrm.expressionManager.setValue(name, clamp(value, 0, 1));
    }
  }

  _updateAvatar(dt) {
    const damp = 1.0 - Math.exp(-dt * lerp(18, 5, this.smoothFactor));

    // Gentle idle breathing + micro sway
    const breath = Math.sin(this.elapsed * 2.0) * 0.018;
    const idleSway = Math.sin(this.elapsed * 0.9) * 0.025;

    if (!this.isTrackingFace) {
      this.targetHeadEuler.set(breath * 0.8, Math.sin(this.elapsed * 0.6) * 0.04, idleSway * 0.5, "YXZ");
      this.targetLookAt.set(Math.sin(this.elapsed * 0.45) * 0.12, this.headY, 2.0);
    }
    if (!this.isTrackingBody) {
      this.targetSpineEuler.set(breath * 0.6, 0, idleSway * 0.4, "YXZ");
      this.armTargets.leftUpperArm.set(0, 0, -1.12 - breath * 0.5);
      this.armTargets.rightUpperArm.set(0, 0, 1.12 + breath * 0.5);
      this.armTargets.leftLowerArm.set(0, 0, -0.14);
      this.armTargets.rightLowerArm.set(0, 0, 0.14);
    }

    // Smoothly interpolate head & spine rotations
    this.smoothHeadEuler.x = lerp(this.smoothHeadEuler.x, this.targetHeadEuler.x, damp);
    this.smoothHeadEuler.y = lerp(this.smoothHeadEuler.y, this.targetHeadEuler.y, damp);
    this.smoothHeadEuler.z = lerp(this.smoothHeadEuler.z, this.targetHeadEuler.z, damp);

    this.smoothSpineEuler.x = lerp(this.smoothSpineEuler.x, this.targetSpineEuler.x, damp);
    this.smoothSpineEuler.y = lerp(this.smoothSpineEuler.y, this.targetSpineEuler.y, damp);
    this.smoothSpineEuler.z = lerp(this.smoothSpineEuler.z, this.targetSpineEuler.z, damp);

    for (const boneName of ["leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm"]) {
      this.armSmooth[boneName].x = lerp(this.armSmooth[boneName].x, this.armTargets[boneName].x, damp);
      this.armSmooth[boneName].y = lerp(this.armSmooth[boneName].y, this.armTargets[boneName].y, damp);
      this.armSmooth[boneName].z = lerp(this.armSmooth[boneName].z, this.armTargets[boneName].z, damp);
    }

    // LookAt eye gaze
    this.smoothLookAt.lerp(this.targetLookAt, damp);
    this.lookAtObj.position.copy(this.smoothLookAt);

    // Compute unified facial expressions & lip-sync vowels
    const expr = {
      blinkLeft: 0,
      blinkRight: 0,
      blinkSmile: 0,
      happy: 0,
      angry: 0,
      sad: 0,
      relaxed: 0,
      surprised: 0,
      vowels: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
    };

    const g = this.expressionGain;

    if (this.isTrackingFace) {
      const bs = this.smoothBlend;
      const blinkL = clamp((bs.eyeBlinkLeft || 0) * 1.25, 0, 1);
      const blinkR = clamp((bs.eyeBlinkRight || 0) * 1.25, 0, 1);
      const smile = clamp(((bs.mouthSmileLeft || 0) + (bs.mouthSmileRight || 0)) * 0.55 * g, 0, 1);
      const browDown = clamp(((bs.browDownLeft || 0) + (bs.browDownRight || 0)) * 0.6 * g, 0, 1);
      const browUp = clamp((bs.browInnerUp || 0) * 0.85 * g, 0, 1);
      const eyeWide = clamp(((bs.eyeWideLeft || 0) + (bs.eyeWideRight || 0)) * 0.55 * g, 0, 1);
      const jawOpen = clamp((bs.jawOpen || 0) * 1.25 * g, 0, 1);
      const funnel = clamp((bs.mouthFunnel || 0) * 1.15 * g, 0, 1);
      const pucker = clamp((bs.mouthPucker || 0) * 1.15 * g, 0, 1);
      const stretch = clamp(((bs.mouthStretchLeft || 0) + (bs.mouthStretchRight || 0)) * 0.7 * g, 0, 1);

      expr.blinkLeft = this.mirrorTracking ? blinkR : blinkL;
      expr.blinkRight = this.mirrorTracking ? blinkL : blinkR;

      if (smile > 0.45 && expr.blinkLeft > 0.55 && expr.blinkRight > 0.55) {
        expr.blinkSmile = Math.min(expr.blinkLeft, expr.blinkRight);
      }
      if (smile > 0.15) expr.happy = smile * 0.85;
      if (browDown > 0.22) expr.angry = browDown * 0.85;
      if (eyeWide > 0.35 && jawOpen > 0.25) {
        expr.surprised = Math.min(eyeWide, jawOpen) * 0.9;
      } else if (browUp > 0.38 && smile < 0.2) {
        expr.sad = browUp * 0.7;
      }

      expr.vowels.aa = Math.max(jawOpen * (1 - pucker * 0.5), this.audioVowels.aa);
      expr.vowels.ou = Math.max(pucker * 0.95, this.audioVowels.ou);
      expr.vowels.oh = Math.max(funnel * 0.9, this.audioVowels.oh);
      expr.vowels.ih = Math.max(stretch * 0.85, this.audioVowels.ih);
      expr.vowels.ee = Math.max(smile * jawOpen * 0.8, this.audioVowels.ee);
    } else {
      if (this.manualEmotion === "wink") {
        expr.blinkRight = 1.0;
        expr.happy = 0.55;
      } else if (this.manualEmotion === "blink_smile") {
        expr.blinkSmile = 1.0;
        expr.happy = 0.85;
      } else if (this.manualEmotion !== "neutral" && this.manualEmotion in expr) {
        expr[this.manualEmotion] = 0.9;
      }

      if (this.autoBlinkEnabled && this.manualEmotion !== "wink" && this.manualEmotion !== "blink_smile") {
        if (this.elapsed >= this.nextBlinkAt) {
          this.blinkPhase += dt * 9.5;
          const b = Math.sin(Math.min(this.blinkPhase, Math.PI));
          expr.blinkLeft = b;
          expr.blinkRight = b;
          if (this.blinkPhase >= Math.PI) {
            this.blinkPhase = 0;
            this.nextBlinkAt = this.elapsed + 2.4 + Math.random() * 3.4;
          }
        }
      }

      for (const v of ["aa", "ih", "ou", "ee", "oh"]) {
        expr.vowels[v] = Math.max(this.manualVowels[v], this.audioVowels[v]);
      }
    }

    // === MODE A: 2.5D Live2D-style Reference Avatar (user's IMG_5519.jpeg) ===
    if (this.avatarMode === "reference" && this.refAvatar?.ready) {
      const leftLift = clamp((this.armSmooth.leftUpperArm.z + 1.12) / 1.5, -0.3, 1.0);
      const rightLift = clamp((1.12 - this.armSmooth.rightUpperArm.z) / 1.5, -0.3, 1.0);
      this.refAvatar.update(dt, this.elapsed, {
        headYaw: this.smoothHeadEuler.y,
        headPitch: this.smoothHeadEuler.x,
        headRoll: this.smoothHeadEuler.z,
        bodyRoll: this.smoothSpineEuler.z,
        bodyYaw: this.smoothSpineEuler.y,
        leftArmLift: leftLift,
        rightArmLift: rightLift,
        blinkLeft: expr.blinkLeft,
        blinkRight: expr.blinkRight,
        blinkSmile: expr.blinkSmile,
        happy: expr.happy,
        angry: expr.angry,
        sad: expr.sad,
        relaxed: expr.relaxed,
        surprised: expr.surprised,
        vowels: expr.vowels,
        lookX: clamp(this.smoothLookAt.x, -1, 1),
        lookY: clamp(this.smoothLookAt.y - this.headY, -1, 1),
      });
      return;
    }

    // === MODE B: 3D VRM 1.0 Avatar ===
    if (!this.vrm) return;
    const h = this.vrm.humanoid;
    const em = this.vrm.expressionManager;

    if (h) {
      const neck = h.getNormalizedBoneNode("neck");
      const head = h.getNormalizedBoneNode("head");
      if (neck) {
        neck.rotation.set(this.smoothHeadEuler.x * 0.35, this.smoothHeadEuler.y * 0.35, this.smoothHeadEuler.z * 0.35);
      }
      if (head) {
        head.rotation.set(this.smoothHeadEuler.x * 0.65, this.smoothHeadEuler.y * 0.65, this.smoothHeadEuler.z * 0.65);
      }

      const spine = h.getNormalizedBoneNode("spine");
      const chest = h.getNormalizedBoneNode("chest");
      const upperChest = h.getNormalizedBoneNode("upperChest");
      if (spine) {
        spine.rotation.set(this.smoothSpineEuler.x * 0.5 + breath, this.smoothSpineEuler.y * 0.4, this.smoothSpineEuler.z * 0.5);
      }
      if (chest) {
        chest.rotation.set(this.smoothSpineEuler.x * 0.35 + breath * 0.8, this.smoothSpineEuler.y * 0.4, this.smoothSpineEuler.z * 0.35);
      }
      if (upperChest) {
        upperChest.rotation.set(breath * 0.4, this.smoothSpineEuler.y * 0.2, this.smoothSpineEuler.z * 0.2);
      }

      for (const boneName of ["leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm"]) {
        const node = h.getNormalizedBoneNode(boneName);
        if (node) node.rotation.copy(this.armSmooth[boneName]);
      }
    }

    if (em) {
      const allKeys = [
        "happy", "angry", "sad", "relaxed", "surprised",
        "blink", "blinkLeft", "blinkRight",
        "blink_smile", "blink_smile_L", "blink_smile_R",
        "aa", "ih", "ou", "ee", "oh",
      ];
      for (const k of allKeys) this._setExpr(k, 0);

      if (expr.blinkSmile > 0.1 && em.getExpression("blink_smile")) {
        this._setExpr("blink_smile", expr.blinkSmile);
      } else if (Math.abs(expr.blinkLeft - expr.blinkRight) < 0.05 && expr.blinkLeft > 0.01 && !this.isTrackingFace) {
        this._setExpr("blink", expr.blinkLeft);
      } else {
        this._setExpr("blinkLeft", expr.blinkLeft);
        this._setExpr("blinkRight", expr.blinkRight);
      }

      this._setExpr("happy", expr.happy);
      this._setExpr("angry", expr.angry);
      this._setExpr("sad", expr.sad);
      this._setExpr("relaxed", expr.relaxed);
      this._setExpr("surprised", expr.surprised);

      for (const v of ["aa", "ih", "ou", "ee", "oh"]) {
        this._setExpr(v, expr.vowels[v]);
      }
    }

    this.vrm.update(dt);
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.elapsed += dt;

    this.controls.update();
    this._updateAvatar(dt);
    this.renderer.render(this.scene, this.camera);
  }
}
