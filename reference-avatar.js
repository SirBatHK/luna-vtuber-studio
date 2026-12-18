import * as THREE from "three";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Calibrated facial & body anchor points for assets/luna_avatar_cutout.png (IMG_5519.jpeg)
 * Coordinates are normalized [0..1] in image space (x: left->right, y: top->bottom).
 */
const DEFAULT_RIG = {
  // Viewer's left eye (character's right eye)
  leftEye: { cx: 0.452, cy: 0.1105, rx: 0.0205, ry: 0.0092, tilt: -0.06 },
  // Viewer's right eye (character's left eye)
  rightEye: { cx: 0.520, cy: 0.1055, rx: 0.0215, ry: 0.0095, tilt: -0.07 },
  // Mouth center
  mouth: { cx: 0.491, cy: 0.1375, w: 0.024, h: 0.011 },
  // Cheeks for happy/relaxed blush
  leftCheek: { cx: 0.453, cy: 0.125, r: 0.022 },
  rightCheek: { cx: 0.526, cy: 0.120, r: 0.022 },
  // Eyebrows
  leftBrow: { x0: 0.432, y0: 0.097, x1: 0.469, y1: 0.094 },
  rightBrow: { x0: 0.499, y0: 0.092, x1: 0.537, y1: 0.089 },
  // Head/body rigging pivots
  neckPivot: { x: 0.490, y: 0.165 },
  waistY: 0.335,
  skirtBottomY: 0.520,
  // Face repaint bounding box (normalized) for fast 60fps updates
  faceBox: { x: 0.40, y: 0.075, w: 0.18, h: 0.090 },
  // Exact sampled face porcelain skin tones from IMG_5519.jpeg
  skinLight: "#fcf2ec",
  skinMid: "#f9e7de",
  skinShadow: "#f3d8cc",
  lashColor: "#2d1e19",
  browColor: "#3b2a24",
};

export class Reference25DAvatar {
  constructor() {
    this.group = new THREE.Group();
    this.ready = false;
    this.rig = DEFAULT_RIG;

    // World dimensions matching VRM 1.0 scale (avatar stands ~1.66m tall, feet at y=0)
    this.worldHeight = 1.66;
    this.worldWidth = 1.66 * (1152 / 1728); // 1.107m

    // Offscreen compositing canvas for real-time facial expressions & lip-sync
    this.texW = 1024;
    this.texH = 1536;
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.texW;
    this.canvas.height = this.texH;
    this.ctx = this.canvas.getContext("2d");

    this.baseImage = null;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;

    // Subdivided 2.5D deformable mesh (44 x 66 grid)
    this.segX = 44;
    this.segY = 66;
    this.geometry = new THREE.PlaneGeometry(this.worldWidth, this.worldHeight, this.segX, this.segY);
    // Shift geometry so feet rest at y = 0.0
    this.geometry.translate(0, this.worldHeight * 0.5, 0);

    const pos = this.geometry.attributes.position;
    this.basePositions = new Float32Array(pos.array.length);
    this.basePositions.set(pos.array);

    const uv = this.geometry.attributes.uv;
    this.uvCoords = new Float32Array(uv.array.length);
    this.uvCoords.set(uv.array);

    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      alphaTest: 0.02,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.group.add(this.mesh);

    // Secondary physics spring state (hair tips & pleated tartan skirt sway)
    this.hairSpring = 0;
    this.hairVel = 0;
    this.skirtSpring = 0;
    this.skirtVel = 0;
    this.prevHeadRoll = 0;
    this.prevBodyRoll = 0;

    // World height anchors for camera framing presets (matches VRM 1.0 framing)
    this.headY = this.worldHeight * (1.0 - 0.115); // ~1.47m
    this.chestY = this.worldHeight * (1.0 - 0.255); // ~1.24m
    this.hipsY = this.worldHeight * (1.0 - 0.45); // ~0.91m
  }

  async load(imageUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        this.baseImage = img;
        this.ctx.clearRect(0, 0, this.texW, this.texH);
        this.ctx.drawImage(img, 0, 0, this.texW, this.texH);
        this._extractBangsLayer();
        this.texture.needsUpdate = true;
        this.ready = true;
        resolve();
      };
      img.onerror = (err) => reject(err);
      img.src = imageUrl;
    });
  }

  _extractBangsLayer() {
    const W = this.texW;
    const H = this.texH;
    const fb = this.rig.faceBox;
    const dx = Math.floor(fb.x * W);
    const dy = Math.floor(fb.y * H);
    const dw = Math.ceil(fb.w * W);
    const dh = Math.ceil(fb.h * H);

    const c = document.createElement("canvas");
    c.width = dw;
    c.height = dh;
    const g = c.getContext("2d");
    g.drawImage(this.canvas, dx, dy, dw, dh, 0, 0, dw, dh);
    const imgData = g.getImageData(0, 0, dw, dh);
    const d = imgData.data;

    const lEye = this.rig.leftEye;
    const rEye = this.rig.rightEye;

    for (let py = 0; py < dh; py++) {
      const ny = (dy + py) / H;
      for (let px = 0; px < dw; px++) {
        const nx = (dx + px) / W;
        const idx = (py * dw + px) * 4;
        const r = d[idx];
        const gr = d[idx + 1];
        const b = d[idx + 2];
        const luma = 0.299 * r + 0.587 * gr + 0.114 * b;

        // Keep only central front bangs above the upper eyelashes (skip outer hair edge and original lash tips)
        const inLeftEye = ((nx - lEye.cx) / (lEye.rx * 1.12)) ** 2 + ((ny - (lEye.cy - 0.001)) / (lEye.ry * 1.15)) ** 2 < 1.0;
        const inRightEye = ((nx - rEye.cx) / (rEye.rx * 1.12)) ** 2 + ((ny - (rEye.cy - 0.001)) / (rEye.ry * 1.15)) ** 2 < 1.0;

        if (nx > 0.432 && nx < 0.545 && ny < 0.106 && !inLeftEye && !inRightEye && luma < 135 && d[idx + 3] > 200) {
          const hairAlpha = clamp((135 - luma) / 50, 0, 1);
          d[idx + 3] = Math.round(hairAlpha * 255);
        } else {
          d[idx + 3] = 0;
        }
      }
    }
    g.putImageData(imgData, 0, 0);
    this.bangsCanvas = c;
    this.bangsPos = { dx, dy, dw, dh };
  }

  /**
   * Update 2.5D mesh deformation and dynamic facial expressions every frame.
   */
  update(dt, elapsed, state) {
    if (!this.ready || !this.baseImage) return;

    const {
      headYaw = 0,
      headPitch = 0,
      headRoll = 0,
      bodyRoll = 0,
      bodyYaw = 0,
      leftArmLift = 0,
      rightArmLift = 0,
      blinkLeft = 0,
      blinkRight = 0,
      happy = 0,
      angry = 0,
      sad = 0,
      surprised = 0,
      relaxed = 0,
      blinkSmile = 0,
      vowels = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      lookX = 0,
      lookY = 0,
    } = state;

    // 1. Update spring physics for hair tips and pleated skirt
    const headRollDelta = (headRoll - this.prevHeadRoll) / Math.max(dt, 0.008);
    const bodyRollDelta = (bodyRoll - this.prevBodyRoll) / Math.max(dt, 0.008);
    this.prevHeadRoll = headRoll;
    this.prevBodyRoll = bodyRoll;

    const hairTarget = -headRoll * 0.45 - headYaw * 0.25 - clamp(headRollDelta * 0.03, -0.3, 0.3);
    this.hairVel += (hairTarget - this.hairSpring) * 42 * dt;
    this.hairVel *= Math.exp(-6.5 * dt);
    this.hairSpring += this.hairVel * dt;

    const skirtTarget = -bodyRoll * 0.65 - bodyYaw * 0.25 - clamp(bodyRollDelta * 0.035, -0.35, 0.35);
    this.skirtVel += (skirtTarget - this.skirtSpring) * 32 * dt;
    this.skirtVel *= Math.exp(-5.5 * dt);
    this.skirtSpring += this.skirtVel * dt;

    // 2. Deform 2.5D vertex mesh smoothly
    this._deformMesh(elapsed, {
      headYaw,
      headPitch,
      headRoll,
      bodyRoll,
      bodyYaw,
      leftArmLift,
      rightArmLift,
    });

    // 3. Paint dynamic eyes, brows, cheeks, and lip-sync mouth onto texture
    this._drawFaceLayer({
      blinkLeft,
      blinkRight,
      happy,
      angry,
      sad,
      surprised,
      relaxed,
      blinkSmile,
      vowels,
      lookX,
      lookY,
    });
  }

  _deformMesh(elapsed, pose) {
    const pos = this.geometry.attributes.position;
    const base = this.basePositions;
    const uvs = this.uvCoords;

    const breath = Math.sin(elapsed * 2.05) * 0.0065;
    const pivotX = (this.rig.neckPivot.x - 0.5) * this.worldWidth;
    const pivotY = (1.0 - this.rig.neckPivot.y) * this.worldHeight;
    const waistWorldY = (1.0 - this.rig.waistY) * this.worldHeight;

    const cosR = Math.cos(pose.headRoll * 0.55);
    const sinR = Math.sin(pose.headRoll * 0.55);
    const cosB = Math.cos(pose.bodyRoll * 0.55);
    const sinB = Math.sin(pose.bodyRoll * 0.55);

    const count = pos.count;
    for (let i = 0; i < count; i++) {
      const ix = i * 3;
      const u = uvs[i * 2];       // 0..1 left->right
      const v = uvs[i * 2 + 1];   // 0..1 bottom->top
      const imgY = 1.0 - v;       // 0..1 top->bottom

      let x = base[ix];
      let y = base[ix + 1];
      let z = 0;

      // Subtle 3D volumetric relief on face & torso so yaw/pitch gives true 2.5D parallax
      const faceDist = Math.hypot((u - 0.49) / 0.14, (imgY - 0.115) / 0.085);
      const torsoDist = Math.hypot((u - 0.49) / 0.18, (imgY - 0.26) / 0.14);
      const faceDepth = Math.max(0, 1 - faceDist * faceDist) * 0.075;
      const torsoDepth = Math.max(0, 1 - torsoDist * torsoDist) * 0.045;
      z += faceDepth + torsoDepth;

      // Upper body weight (smooth falloff from waist upwards, legs stay planted on floor!)
      const upperW = smoothstep(0.55, 0.24, imgY);
      if (upperW > 0.001) {
        // Breathing expansion on chest/shoulders
        const chestW = smoothstep(0.35, 0.23, imgY) * smoothstep(0.15, 0.22, imgY);
        y += breath * (upperW * 0.85 + chestW * 0.6);
        x *= 1.0 + breath * 0.75 * chestW;

        // Body lean/roll around waist
        const bx = x;
        const by = y - waistWorldY;
        const rbx = bx * cosB - by * sinB;
        const rby = bx * sinB + by * cosB;
        x = lerp(x, rbx, upperW * 0.85);
        y = lerp(y, rby + waistWorldY, upperW * 0.85);

        // Subtle torso yaw perspective shift
        x += pose.bodyYaw * 0.035 * upperW;
        z += (u - 0.5) * pose.bodyYaw * 0.12 * upperW;
      }

      // Reactive arm movement (outer left/right arm zones between shoulder and wrists)
      const armBand = smoothstep(0.17, 0.24, imgY) * smoothstep(0.54, 0.44, imgY);
      if (armBand > 0.01) {
        const leftArmW = smoothstep(0.41, 0.33, u) * armBand;
        const rightArmW = smoothstep(0.57, 0.65, u) * armBand;
        if (leftArmW > 0.01) {
          y += pose.leftArmLift * 0.065 * leftArmW;
          x -= pose.leftArmLift * 0.025 * leftArmW;
        }
        if (rightArmW > 0.01) {
          y += pose.rightArmLift * 0.065 * rightArmW;
          x += pose.rightArmLift * 0.025 * rightArmW;
        }
      }

      // Head rotation (yaw, pitch, roll) around neck pivot
      const headW = smoothstep(0.195, 0.145, imgY);
      if (headW > 0.001) {
        const hx = x - pivotX;
        const hy = y - pivotY;
        const rhx = hx * cosR - hy * sinR;
        const rhy = hx * sinR + hy * cosR;

        // 2.5D yaw & pitch parallax shifts features & depth naturally
        const yawShiftX = Math.sin(pose.headYaw) * (0.042 + faceDepth * 0.85);
        const pitchShiftY = -Math.sin(pose.headPitch) * (0.035 + faceDepth * 0.55);
        const yawDepthZ = -(u - 0.49) * Math.sin(pose.headYaw) * 0.16;

        x = lerp(x, pivotX + rhx + yawShiftX, headW);
        y = lerp(y, pivotY + rhy + pitchShiftY, headW);
        z += yawDepthZ * headW;
      }

      // Secondary spring sway on lower hair tips (y: 0.13..0.22)
      const hairTipsW = smoothstep(0.09, 0.17, imgY) * smoothstep(0.24, 0.18, imgY) * smoothstep(0.05, 0.11, Math.abs(u - 0.49));
      if (hairTipsW > 0.001) {
        x += this.hairSpring * 0.028 * hairTipsW;
      }

      // Secondary spring sway on pleated tartan skirt (y: 0.34..0.52)
      const skirtW = smoothstep(0.33, 0.47, imgY) * smoothstep(0.56, 0.50, imgY);
      if (skirtW > 0.001) {
        x += this.skirtSpring * 0.036 * skirtW;
      }

      pos.array[ix] = x;
      pos.array[ix + 1] = y;
      pos.array[ix + 2] = z;
    }

    pos.needsUpdate = true;
  }

  _drawFaceLayer(expr) {
    const ctx = this.ctx;
    const W = this.texW;
    const H = this.texH;
    const fb = this.rig.faceBox;

    // Restore clean original face region before painting current frame's expressions
    const sx = Math.floor(fb.x * this.baseImage.width);
    const sy = Math.floor(fb.y * this.baseImage.height);
    const sw = Math.ceil(fb.w * this.baseImage.width);
    const sh = Math.ceil(fb.h * this.baseImage.height);

    const dx = Math.floor(fb.x * W);
    const dy = Math.floor(fb.y * H);
    const dw = Math.ceil(fb.w * W);
    const dh = Math.ceil(fb.h * H);

    ctx.save();
    ctx.clearRect(dx, dy, dw, dh);
    ctx.drawImage(this.baseImage, sx, sy, sw, sh, dx, dy, dw, dh);

    // 1. Rosy cheek blush boost on Happy / Relaxed / Smile Blink
    const blushBoost = clamp(expr.happy * 0.55 + expr.relaxed * 0.35 + expr.blinkSmile * 0.5, 0, 0.65);
    if (blushBoost > 0.03) {
      for (const ck of [this.rig.leftCheek, this.rig.rightCheek]) {
        const cx = ck.cx * W;
        const cy = ck.cy * H;
        const rad = ck.r * W;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        g.addColorStop(0, `rgba(244, 134, 148, ${0.32 * blushBoost})`);
        g.addColorStop(1, "rgba(244, 134, 148, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rad * 1.2, rad * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Eye Blink / Smile-Blink / Relaxed Eyelids
    const smileEye = clamp(Math.max(expr.blinkSmile, expr.happy * 0.85), 0, 1);
    const closeL = clamp(Math.max(expr.blinkLeft, expr.blinkSmile, expr.relaxed * 0.52), 0, 1);
    const closeR = clamp(Math.max(expr.blinkRight, expr.blinkSmile, expr.relaxed * 0.52), 0, 1);

    this._drawEyeOverlay(ctx, this.rig.leftEye, closeL, smileEye, expr.lookX, expr.lookY, W, H);
    this._drawEyeOverlay(ctx, this.rig.rightEye, closeR, smileEye, expr.lookX, expr.lookY, W, H);

    // 3. Expressive Eyebrow Accents (Angry / Sad / Surprised)
    if (expr.angry > 0.12 || expr.sad > 0.12 || expr.surprised > 0.12) {
      this._drawBrowsOverlay(ctx, expr, W, H);
    }

    // Re-composite wispy front bangs on top so closed eyelids sit naturally behind her hair!
    if (this.bangsCanvas && (closeL > 0.04 || closeR > 0.04)) {
      ctx.drawImage(this.bangsCanvas, this.bangsPos.dx, this.bangsPos.dy);
    }

    // 4. Lip-Sync & Emotion Mouth
    this._drawMouthOverlay(ctx, expr, W, H);

    ctx.restore();
    this.texture.needsUpdate = true;
  }

  _drawEyeOverlay(ctx, eye, closeness, smileEye, lookX, lookY, W, H) {
    const cx = eye.cx * W;
    const cy = eye.cy * H;
    const rx = eye.rx * W;
    const ry = eye.ry * H;

    // Subtle iris highlight shift for eye gaze when eye is open
    if (closeness < 0.55 && (Math.abs(lookX) > 0.05 || Math.abs(lookY) > 0.05)) {
      ctx.save();
      ctx.translate(cx + clamp(lookX, -1, 1) * rx * 0.18, cy - clamp(lookY, -1, 1) * ry * 0.18);
      ctx.fillStyle = "rgba(255, 255, 255, 0.42)";
      ctx.beginPath();
      ctx.arc(-rx * 0.18, -ry * 0.16, rx * 0.11, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (closeness < 0.04) return;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(eye.tilt);

    // Tightly fitted, softly feathered radial porcelain skin mask covering only the eye opening
    const maskScaleY = clamp(0.45 + closeness * 0.72, 0.45, 1.16);
    const maskCenterY = lerp(-ry * 0.42, 0.5, closeness);
    ctx.save();
    ctx.translate(0, maskCenterY);
    ctx.scale(1.16, (ry / rx) * maskScaleY * 1.18);
    const radGrad = ctx.createRadialGradient(0, 0, rx * 0.58, 0, 0, rx * 1.05);
    radGrad.addColorStop(0, this.rig.skinLight);
    radGrad.addColorStop(0.72, this.rig.skinMid);
    radGrad.addColorStop(1, "rgba(249, 231, 222, 0)");
    ctx.fillStyle = radGrad;
    ctx.beginPath();
    ctx.arc(0, 0, rx * 1.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Crisp tapered dark-espresso anime eyelash curve
    const lashY = lerp(-ry * 0.55, ry * 0.22, closeness);
    const archDir = smileEye > 0.45 && closeness > 0.55 ? -1 : 1; // -1 arches UP (^ ^) for happy smile blink
    const curveAmp = archDir < 0 ? ry * 0.72 * smileEye : ry * 0.36 * closeness;

    ctx.strokeStyle = this.rig.lashColor;
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(2.4, rx * 0.13);
    ctx.beginPath();
    ctx.moveTo(-rx * 0.88, lashY + (archDir < 0 ? ry * 0.18 : -ry * 0.12));
    ctx.quadraticCurveTo(0, lashY + curveAmp * archDir, rx * 0.88, lashY + (archDir < 0 ? ry * 0.18 : -ry * 0.12));
    ctx.stroke();

    ctx.restore();
  }

  _drawBrowsOverlay(ctx, expr, W, H) {
    ctx.save();
    ctx.strokeStyle = this.rig.browColor;
    ctx.lineCap = "round";
    ctx.lineWidth = 2.4;

    const angry = expr.angry;
    const sad = expr.sad;
    const surp = expr.surprised;

    // Paint subtle dynamic brow accent lines matching emotion
    const drawBrow = (b, isLeft) => {
      const x0 = b.x0 * W;
      const y0 = b.y0 * H;
      const x1 = b.x1 * W;
      const y1 = b.y1 * H;
      const innerDy = angry * 7 - sad * 6 - surp * 7;
      const outerDy = -angry * 3 + sad * 5 - surp * 4;

      const ay0 = y0 + (isLeft ? outerDy : innerDy);
      const ay1 = y1 + (isLeft ? innerDy : outerDy);

      ctx.globalAlpha = clamp(Math.max(angry, sad, surp) * 0.75, 0, 0.8);
      ctx.beginPath();
      ctx.moveTo(x0, ay0);
      ctx.quadraticCurveTo((x0 + x1) * 0.5, (ay0 + ay1) * 0.5 - 3, x1, ay1);
      ctx.stroke();
    };

    drawBrow(this.rig.leftBrow, true);
    drawBrow(this.rig.rightBrow, false);
    ctx.restore();
  }

  _drawMouthOverlay(ctx, expr, W, H) {
    const v = expr.vowels || {};
    const aa = v.aa || 0;
    const ih = v.ih || 0;
    const ou = v.ou || 0;
    const ee = v.ee || 0;
    const oh = v.oh || 0;

    const openRaw = clamp(aa * 1.0 + oh * 0.82 + ee * 0.68 + ou * 0.58 + ih * 0.45 + expr.surprised * 0.75, 0, 1);
    const happyBoost = clamp(expr.happy + expr.blinkSmile * 0.7, 0, 1);
    const sadAngry = clamp(Math.max(expr.sad, expr.angry), 0, 1);

    // If completely resting neutral with no mouth open or strong emotion, keep original pixel-perfect painted smile!
    if (openRaw < 0.045 && happyBoost < 0.15 && sadAngry < 0.15) return;

    const cx = this.rig.mouth.cx * W;
    const cy = this.rig.mouth.cy * H;
    const baseW = this.rig.mouth.w * W;
    const baseH = this.rig.mouth.h * H;

    ctx.save();
    ctx.translate(cx, cy);

    // Mask out original static mouth line smoothly with sampled lip-zone skin color
    const maskGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, baseW * 0.85);
    maskGrad.addColorStop(0, this.rig.skinLight);
    maskGrad.addColorStop(0.75, this.rig.skinMid);
    maskGrad.addColorStop(1, "rgba(246, 211, 196, 0)");
    ctx.fillStyle = maskGrad;
    ctx.beginPath();
    ctx.ellipse(0, 1, baseW * 0.88, baseH * 0.78, 0, 0, Math.PI * 2);
    ctx.fill();

    if (openRaw < 0.08) {
      // Closed expressive mouth (broader warm smile for Happy, or gentle frown for Sad/Angry)
      const curveY = happyBoost > sadAngry ? 4.8 * happyBoost : -3.5 * sadAngry;
      const wHalf = baseW * (0.46 + happyBoost * 0.18 - sadAngry * 0.08);
      ctx.strokeStyle = "#7a4d44";
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-wHalf, -curveY * 0.35);
      ctx.quadraticCurveTo(0, curveY, wHalf, -curveY * 0.35);
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Morph width & height continuously across A / I / U / E / O vowels
    const wideFactor = clamp(1.0 + ih * 0.32 + ee * 0.25 + happyBoost * 0.2 - ou * 0.45 - oh * 0.22, 0.45, 1.35);
    const mw = baseW * 0.56 * wideFactor;
    const mh = Math.max(2.5, baseH * (0.35 + openRaw * 0.95));

    // Anime mouth cavity (warm berry-rose upper shadow -> coral tongue tint)
    const cavityGrad = ctx.createLinearGradient(0, -mh * 0.6, 0, mh * 0.8);
    cavityGrad.addColorStop(0, "#7c2c38");
    cavityGrad.addColorStop(0.55, "#b94a59");
    cavityGrad.addColorStop(1, "#e5818d");

    ctx.fillStyle = cavityGrad;
    ctx.beginPath();
    if (ou > 0.35 || oh > 0.45) {
      // Rounded O / U anime mouth
      ctx.ellipse(0, mh * 0.12, mw * 0.72, mh * 0.78, 0, 0, Math.PI * 2);
    } else {
      // Classic D-shaped expressive anime talking mouth
      const topCurve = -mh * (0.35 - happyBoost * 0.15);
      ctx.moveTo(-mw, -mh * 0.15);
      ctx.quadraticCurveTo(0, topCurve, mw, -mh * 0.15);
      ctx.quadraticCurveTo(mw * 0.82, mh * 0.92, 0, mh * 0.95);
      ctx.quadraticCurveTo(-mw * 0.82, mh * 0.92, -mw, -mh * 0.15);
    }
    ctx.closePath();
    ctx.fill();

    // Subtle upper teeth highlight when smiling or saying AA/EE/IH
    if (openRaw > 0.18 && ou < 0.4) {
      ctx.save();
      ctx.clip();
      ctx.fillStyle = "rgba(255, 252, 250, 0.92)";
      ctx.fillRect(-mw, -mh * 0.6, mw * 2, mh * 0.52);
      ctx.restore();
    }

    // Crisp upper lip contour
    ctx.strokeStyle = "#6c3f38";
    ctx.lineWidth = 1.9;
    ctx.lineCap = "round";
    ctx.beginPath();
    if (ou > 0.35 || oh > 0.45) {
      ctx.ellipse(0, mh * 0.12, mw * 0.72, mh * 0.78, 0, 0, Math.PI * 2);
    } else {
      ctx.moveTo(-mw, -mh * 0.15);
      ctx.quadraticCurveTo(0, -mh * 0.32, mw, -mh * 0.15);
    }
    ctx.stroke();

    // Soft lower lip shadow tint
    ctx.strokeStyle = "rgba(215, 138, 132, 0.55)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-mw * 0.45, mh * 1.1);
    ctx.quadraticCurveTo(0, mh * 1.24, mw * 0.45, mh * 1.1);
    ctx.stroke();

    ctx.restore();
  }
}
