import {
  Engine, Scene, FreeCamera, Vector3, Color4,
  KeyboardEventTypes, HemisphericLight, MeshBuilder,
  StandardMaterial, Color3, GlowLayer, Ray, Mesh,
  Animation, EasingFunction, CubicEase, ShaderMaterial, Effect,
  ParticleSystem, Texture, PostProcess,
} from "@babylonjs/core";
import { AdvancedDynamicTexture, TextBlock, Button, StackPanel, Control, Ellipse } from "@babylonjs/gui";
import "@babylonjs/loaders";
import "./style.css";
import { generateMaze, type MazeCell } from "./maze";

// =============================================
// CONSTANTS
// =============================================
const MAZE_W = 20;
const MAZE_H = 20;
const CELL_SIZE = 2;
const WALL_HEIGHT = 2;
const WALL_THICKNESS = 0.15;
const PLAYER_RADIUS = 0.3;
const PLAYER_SPEED = 0.08;
const MAX_BOUNCES = 6;
const RAY_MAX_DIST = 200;
const RAY_LINGER_MS = 5000;
const FIRE_COOLDOWN_MS = 1500;
const WALL_REVEAL_RADIUS = 3;
const WALL_VISIBLE_DURATION = 8000;
const WALL_FADE_IN = 0.3;
const WALL_FADE_OUT = 1.0;
const PLAYER_LIGHT_RADIUS = 4.0;
const RAY_LIGHT_RADIUS = 3.0;
const MAX_FOG_SEGMENTS = 48;
const MAX_PULSES = 20;
const EXIT_REACH_DIST = 0.8;
const EYE_HEIGHT = 1.2;
const MOUSE_SENSITIVITY = 0.002;
const RAY_TRAVEL_TIME = 300;
const SHAKE_INTENSITY = 0.04;
const SHAKE_DECAY = 0.88;

// =============================================
// ENGINE + SCENE
// =============================================
const canvas = document.getElementById("renderCanvas") as HTMLCanvasElement;
const engine = new Engine(canvas, true);
const scene = new Scene(engine);
scene.clearColor = new Color4(0, 0, 0, 1);

const ambientLight = new HemisphericLight("ambient", new Vector3(0, 1, 0), scene);
ambientLight.intensity = 0.05;

const glowLayer = new GlowLayer("glow", scene);

// =============================================
// AMBIENT DRONE
// =============================================
let audioCtx: AudioContext | null = null;

function startDrone() {
  if (audioCtx) return;
  audioCtx = new AudioContext();
  const gain = audioCtx.createGain();
  gain.gain.value = 0.06;
  gain.connect(audioCtx.destination);

  const osc1 = audioCtx.createOscillator();
  osc1.type = "sine";
  osc1.frequency.value = 55;
  const osc2 = audioCtx.createOscillator();
  osc2.type = "sine";
  osc2.frequency.value = 55.3;

  const filter = audioCtx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 200;

  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(gain);
  osc1.start();
  osc2.start();
}

canvas.addEventListener("pointerdown", () => startDrone(), { once: true });
canvas.addEventListener("keydown", () => startDrone(), { once: true });

// =============================================
// VIGNETTE
// =============================================
Effect.ShadersStore["vignetteFragmentShader"] = `
  precision highp float;
  varying vec2 vUV;
  uniform sampler2D textureSampler;
  void main() {
    vec4 color = texture2D(textureSampler, vUV);
    vec2 center = vUV - 0.5;
    float dist = length(center);
    float vignette = smoothstep(0.7, 0.35, dist);
    gl_FragColor = vec4(color.rgb * vignette, 1.0);
  }
`;

let vignettePost: PostProcess | null = null;

function applyVignette(cam: FreeCamera) {
  if (vignettePost) vignettePost.dispose();
  vignettePost = new PostProcess("vignette", "vignette", [], [], 1.0, cam);
}

// =============================================
// FOG SHADER
// =============================================
Effect.ShadersStore["fogGroundVertexShader"] = `
  precision highp float;
  attribute vec3 position;
  attribute vec2 uv;
  uniform mat4 worldViewProjection;
  uniform mat4 world;
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = world * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = worldViewProjection * vec4(position, 1.0);
  }
`;

Effect.ShadersStore["fogGroundFragmentShader"] = `
  precision highp float;
  varying vec3 vWorldPos;
  uniform vec3 playerPos;
  uniform float playerRadius;
  uniform float rayRadius;
  uniform int segCount;
  uniform vec3 segA[${MAX_FOG_SEGMENTS}];
  uniform vec3 segB[${MAX_FOG_SEGMENTS}];
  uniform float segBright[${MAX_FOG_SEGMENTS}];
  uniform vec3 baseColor;
  uniform vec3 exitPos;
  uniform float exitRadius;

  float distToSegment(vec3 p, vec3 a, vec3 b) {
    vec3 ab = b - a;
    float t = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
    return length(p - (a + ab * t));
  }

  void main() {
    float d = length(vWorldPos - playerPos);
    float brightness = smoothstep(playerRadius, 0.0, d) * 0.6;

    float ed = length(vWorldPos - exitPos);
    float eb = smoothstep(exitRadius, 0.0, ed) * 0.35;
    brightness = max(brightness, eb);

    for (int i = 0; i < ${MAX_FOG_SEGMENTS}; i++) {
      if (i >= segCount) break;
      float sd = distToSegment(vWorldPos, segA[i], segB[i]);
      float sb = smoothstep(rayRadius, 0.0, sd) * segBright[i];
      brightness = max(brightness, sb);
    }

    brightness = clamp(brightness, 0.02, 1.0);
    gl_FragColor = vec4(baseColor * brightness, 1.0);
  }
`;

// =============================================
// GUI
// =============================================
const gui = AdvancedDynamicTexture.CreateFullscreenUI("ui");

// Crosshair
const crosshairOuter = new Ellipse("crosshairOuter");
crosshairOuter.width = "12px";
crosshairOuter.height = "12px";
crosshairOuter.color = "rgba(255,255,100,0.6)";
crosshairOuter.thickness = 1;
crosshairOuter.background = "transparent";
gui.addControl(crosshairOuter);

const crosshairDot = new Ellipse("crosshairDot");
crosshairDot.width = "3px";
crosshairDot.height = "3px";
crosshairDot.color = "transparent";
crosshairDot.background = "rgba(255,255,100,0.8)";
gui.addControl(crosshairDot);

// HUD
const hudPanel = new StackPanel("hudPanel");
hudPanel.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
hudPanel.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
hudPanel.paddingTop = "16px";
hudPanel.paddingLeft = "16px";
hudPanel.width = "280px";
gui.addControl(hudPanel);

const timerText = new TextBlock("timer", "Time: 0.0s");
timerText.color = "white";
timerText.fontSize = 20;
timerText.height = "30px";
timerText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
hudPanel.addControl(timerText);

const pulsesText = new TextBlock("pulses", `Pulses: ${MAX_PULSES}`);
pulsesText.color = "cyan";
pulsesText.fontSize = 20;
pulsesText.height = "30px";
pulsesText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
hudPanel.addControl(pulsesText);

const hintText = new TextBlock("hint", "Click to lock mouse, then click to fire");
hintText.color = "rgba(255,255,200,0.5)";
hintText.fontSize = 14;
hintText.height = "24px";
hintText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
hudPanel.addControl(hintText);

// Win overlay
const winPanel = new StackPanel("winPanel");
winPanel.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
winPanel.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
winPanel.width = "400px";
winPanel.isVisible = false;
gui.addControl(winPanel);

const winTitle = new TextBlock("winTitle", "YOU ESCAPED");
winTitle.color = "#00ff88";
winTitle.fontSize = 48;
winTitle.height = "70px";
winTitle.fontWeight = "bold";
winPanel.addControl(winTitle);

const winTime = new TextBlock("winTime", "");
winTime.color = "white";
winTime.fontSize = 24;
winTime.height = "40px";
winPanel.addControl(winTime);

const winPulses = new TextBlock("winPulses", "");
winPulses.color = "cyan";
winPulses.fontSize = 20;
winPulses.height = "36px";
winPanel.addControl(winPulses);

const playAgainBtn = Button.CreateSimpleButton("playAgain", "Play Again");
playAgainBtn.width = "200px";
playAgainBtn.height = "50px";
playAgainBtn.color = "white";
playAgainBtn.background = "#224422";
playAgainBtn.cornerRadius = 8;
playAgainBtn.fontSize = 22;
playAgainBtn.paddingTop = "12px";
winPanel.addControl(playAgainBtn);

playAgainBtn.onPointerUpObservable.add(() => initGame());

// =============================================
// GAME STATE
// =============================================
interface WallAABB { minX: number; maxX: number; minZ: number; maxZ: number; }
interface FogSegment { a: Vector3; b: Vector3; startTime: number; duration: number; }

let wallAABBs: WallAABB[] = [];
let wallMeshes: Mesh[] = [];
let fogSegments: FogSegment[] = [];
let wallRevealTimers: Map<number, number> = new Map();

let exitMarker: Mesh;
let ground: Mesh;
let fogMat: ShaderMaterial;
let camera: FreeCamera;

// Player position tracked separately (no visible mesh in FP)
let playerPos = new Vector3(CELL_SIZE / 2, EYE_HEIGHT, CELL_SIZE / 2);
let cameraYaw = 0;   // horizontal look angle (radians)
let cameraPitch = 0;  // vertical look angle (radians)

let pulsesRemaining = MAX_PULSES;
let lastFireTime = -FIRE_COOLDOWN_MS;
let gameStartTime = 0;
let gameOver = false;

let shakeOffset = new Vector3(0, 0, 0);
let shakeAmount = 0;

let pointerLocked = false;

// =============================================
// POINTER LOCK
// =============================================
canvas.addEventListener("click", () => {
  if (gameOver) return;
  if (!pointerLocked) {
    canvas.requestPointerLock();
  }
});

document.addEventListener("pointerlockchange", () => {
  pointerLocked = document.pointerLockElement === canvas;
  if (pointerLocked) {
    hintText.text = "Click to send light pulse";
    crosshairOuter.isVisible = true;
    crosshairDot.isVisible = true;
  } else {
    hintText.text = "Click to lock mouse, then click to fire";
    crosshairOuter.isVisible = false;
    crosshairDot.isVisible = false;
  }
});

canvas.addEventListener("mousemove", (e) => {
  if (!pointerLocked || gameOver) return;
  cameraYaw += e.movementX * MOUSE_SENSITIVITY;
  cameraPitch -= e.movementY * MOUSE_SENSITIVITY;
  cameraPitch = Math.max(-Math.PI / 3, Math.min(Math.PI / 3, cameraPitch));
});

// =============================================
// SCREEN SHAKE + PARTICLES
// =============================================
function triggerShake() {
  shakeAmount = SHAKE_INTENSITY;
}

function spawnBounceParticles(position: Vector3) {
  const ps = new ParticleSystem("bounce", 30, scene);
  ps.createPointEmitter(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  ps.emitter = position.clone();
  ps.particleTexture = new Texture("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", scene);
  ps.color1 = new Color4(1, 1, 0.3, 1);
  ps.color2 = new Color4(1, 0.8, 0, 1);
  ps.colorDead = new Color4(1, 0.5, 0, 0);
  ps.minSize = 0.05;
  ps.maxSize = 0.12;
  ps.minLifeTime = 0.15;
  ps.maxLifeTime = 0.5;
  ps.emitRate = 0;
  ps.minEmitPower = 1;
  ps.maxEmitPower = 3;
  ps.manualEmitCount = 30;
  ps.targetStopDuration = 0.5;
  ps.disposeOnStop = true;
  ps.start();
}

// =============================================
// INIT GAME
// =============================================
function initGame() {
  const toDispose = scene.meshes.slice();
  for (const m of toDispose) m.dispose();

  for (const h of wallRevealTimers.values()) clearTimeout(h);
  wallRevealTimers = new Map();

  wallAABBs = [];
  wallMeshes = [];
  fogSegments = [];
  pulsesRemaining = MAX_PULSES;
  lastFireTime = -FIRE_COOLDOWN_MS;
  gameStartTime = performance.now();
  gameOver = false;
  shakeAmount = 0;
  shakeOffset = Vector3.Zero();

  playerPos = new Vector3(CELL_SIZE / 2, EYE_HEIGHT, CELL_SIZE / 2);
  cameraYaw = 0;
  cameraPitch = 0;

  winPanel.isVisible = false;
  hudPanel.isVisible = true;
  pulsesText.text = `Pulses: ${pulsesRemaining}`;
  hintText.text = pointerLocked ? "Click to send light pulse" : "Click to lock mouse, then click to fire";

  const grid = generateMaze(MAZE_W, MAZE_H);

  const wallMat = new StandardMaterial("wallMat", scene);
  wallMat.diffuseColor = new Color3(1, 1, 1);
  wallMat.emissiveColor = new Color3(0.15, 0.15, 0.15);

  function addWall(name: string, width: number, depth: number, px: number, pz: number) {
    const wall = MeshBuilder.CreateBox(name, { width, height: WALL_HEIGHT, depth }, scene);
    wall.position = new Vector3(px, WALL_HEIGHT / 2, pz);
    wall.material = wallMat;
    wall.visibility = 0;
    wallMeshes.push(wall);
    wallAABBs.push({
      minX: px - width / 2, maxX: px + width / 2,
      minZ: pz - depth / 2, maxZ: pz + depth / 2,
    });
  }

  for (let y = 0; y < MAZE_H; y++) {
    for (let x = 0; x < MAZE_W; x++) {
      const cell: MazeCell = grid[y][x];
      const cx = x * CELL_SIZE + CELL_SIZE / 2;
      const cz = y * CELL_SIZE + CELL_SIZE / 2;

      if (cell.walls.north) addWall(`wall_n_${x}_${y}`, CELL_SIZE + WALL_THICKNESS, WALL_THICKNESS, cx, cz - CELL_SIZE / 2);
      if (cell.walls.west) addWall(`wall_w_${x}_${y}`, WALL_THICKNESS, CELL_SIZE + WALL_THICKNESS, cx - CELL_SIZE / 2, cz);
      if (y === MAZE_H - 1 && cell.walls.south) addWall(`wall_s_${x}_${y}`, CELL_SIZE + WALL_THICKNESS, WALL_THICKNESS, cx, cz + CELL_SIZE / 2);
      if (x === MAZE_W - 1 && cell.walls.east) addWall(`wall_e_${x}_${y}`, WALL_THICKNESS, CELL_SIZE + WALL_THICKNESS, cx + CELL_SIZE / 2, cz);
    }
  }

  // Ground
  const groundSize = MAZE_W * CELL_SIZE + 4;
  ground = MeshBuilder.CreateGround("ground", { width: groundSize, height: groundSize }, scene);
  ground.position = new Vector3((MAZE_W * CELL_SIZE) / 2, 0, (MAZE_H * CELL_SIZE) / 2);

  fogMat = new ShaderMaterial("fogMat", scene, "fogGround", {
    attributes: ["position", "uv"],
    uniforms: [
      "worldViewProjection", "world",
      "playerPos", "playerRadius", "rayRadius",
      "segCount", "segA", "segB", "segBright",
      "baseColor", "exitPos", "exitRadius",
    ],
  });
  fogMat.setColor3("baseColor", new Color3(0.12, 0.12, 0.12));
  fogMat.setFloat("playerRadius", PLAYER_LIGHT_RADIUS);
  fogMat.setFloat("rayRadius", RAY_LIGHT_RADIUS);
  fogMat.setFloat("exitRadius", 3.0);
  ground.material = fogMat;

  // Exit marker
  const exitX = (MAZE_W - 1) * CELL_SIZE + CELL_SIZE / 2;
  const exitZ = (MAZE_H - 1) * CELL_SIZE + CELL_SIZE / 2;
  exitMarker = MeshBuilder.CreateSphere("exit", { diameter: 0.5 }, scene);
  exitMarker.position = new Vector3(exitX, 0.4, exitZ);
  const exitMat = new StandardMaterial("exitMat", scene);
  exitMat.diffuseColor = new Color3(0, 1, 0.3);
  exitMat.emissiveColor = new Color3(0, 1, 0.3);
  exitMarker.material = exitMat;

  fogMat.setVector3("exitPos", exitMarker.position);

  const bob = new Animation("exitBob", "position.y", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
  bob.setKeys([{ frame: 0, value: 0.3 }, { frame: 30, value: 0.7 }, { frame: 60, value: 0.3 }]);
  exitMarker.animations = [bob];
  scene.beginAnimation(exitMarker, 0, 60, true);

  // Camera (first person)
  if (camera) camera.dispose();
  camera = new FreeCamera("camera", playerPos.clone(), scene);
  camera.minZ = 0.1;
  camera.fov = 1.2;
  // Disable all built-in camera inputs — we handle everything manually
  camera.inputs.clear();

  applyVignette(camera);
}

// =============================================
// INPUT
// =============================================
const keysDown = new Set<string>();

scene.onKeyboardObservable.add((kbInfo) => {
  const key = kbInfo.event.key.toLowerCase();
  if (kbInfo.type === KeyboardEventTypes.KEYDOWN) {
    keysDown.add(key);
  } else {
    keysDown.delete(key);
  }
});

// =============================================
// HELPERS
// =============================================
function collidesWithWalls(px: number, pz: number): boolean {
  for (const w of wallAABBs) {
    if (px + PLAYER_RADIUS > w.minX && px - PLAYER_RADIUS < w.maxX &&
        pz + PLAYER_RADIUS > w.minZ && pz - PLAYER_RADIUS < w.maxZ) return true;
  }
  return false;
}

function distPointToSegment(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.subtract(a);
  const lenSq = ab.lengthSquared();
  if (lenSq === 0) return Vector3.Distance(p, a);
  const t = Math.max(0, Math.min(1, Vector3.Dot(p.subtract(a), ab) / lenSq));
  return Vector3.Distance(p, a.add(ab.scale(t)));
}

function getElapsedSeconds(): number {
  return (performance.now() - gameStartTime) / 1000;
}

// Forward direction on XZ plane based on yaw
function getForwardXZ(): Vector3 {
  return new Vector3(Math.sin(cameraYaw), 0, Math.cos(cameraYaw));
}

function getRightXZ(): Vector3 {
  return new Vector3(Math.cos(cameraYaw), 0, -Math.sin(cameraYaw));
}

// =============================================
// WALL REVEAL
// =============================================
function revealWallsNearPath(points: Vector3[]) {
  const fps = 30;
  const easeIn = new CubicEase();
  easeIn.setEasingMode(EasingFunction.EASINGMODE_EASEIN);
  const easeOut = new CubicEase();
  easeOut.setEasingMode(EasingFunction.EASINGMODE_EASEOUT);

  for (let wi = 0; wi < wallMeshes.length; wi++) {
    const wall = wallMeshes[wi];
    let near = false;
    for (let si = 0; si < points.length - 1; si++) {
      if (distPointToSegment(wall.position, points[si], points[si + 1]) < WALL_REVEAL_RADIUS) { near = true; break; }
    }
    if (!near) continue;

    if (wallRevealTimers.has(wi)) {
      clearTimeout(wallRevealTimers.get(wi)!);
      wallRevealTimers.delete(wi);
    }
    scene.stopAnimation(wall);

    const fadeIn = new Animation("wallFadeIn", "visibility", fps, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CONSTANT);
    fadeIn.setKeys([{ frame: 0, value: wall.visibility }, { frame: fps * WALL_FADE_IN, value: 1 }]);
    fadeIn.setEasingFunction(easeOut);
    wall.animations = [fadeIn];
    scene.beginAnimation(wall, 0, fps * WALL_FADE_IN, false);

    const handle = window.setTimeout(() => {
      wallRevealTimers.delete(wi);
      const fadeOut = new Animation("wallFadeOut", "visibility", fps, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CONSTANT);
      fadeOut.setKeys([{ frame: 0, value: wall.visibility }, { frame: fps * WALL_FADE_OUT, value: 0 }]);
      fadeOut.setEasingFunction(easeIn);
      wall.animations = [fadeOut];
      scene.beginAnimation(wall, 0, fps * WALL_FADE_OUT, false);
    }, WALL_VISIBLE_DURATION);
    wallRevealTimers.set(wi, handle);
  }
}

// =============================================
// RAY HELPERS
// =============================================
function totalPathLength(points: Vector3[]): number {
  let len = 0;
  for (let i = 0; i < points.length - 1; i++) len += Vector3.Distance(points[i], points[i + 1]);
  return len;
}

function subPath(points: Vector3[], dist: number): Vector3[] {
  const result: Vector3[] = [points[0].clone()];
  let remaining = dist;
  for (let i = 0; i < points.length - 1; i++) {
    const segLen = Vector3.Distance(points[i], points[i + 1]);
    if (remaining >= segLen) {
      result.push(points[i + 1].clone());
      remaining -= segLen;
    } else {
      result.push(Vector3.Lerp(points[i], points[i + 1], remaining / segLen));
      break;
    }
  }
  return result;
}

// =============================================
// FIRE RAY (first person — fires in look direction)
// =============================================
function fireRay() {
  if (gameOver || pulsesRemaining <= 0) return;

  const now = performance.now();
  if (now - lastFireTime < FIRE_COOLDOWN_MS) return;
  lastFireTime = now;

  pulsesRemaining--;
  pulsesText.text = `Pulses: ${pulsesRemaining}`;

  const rayY = EYE_HEIGHT * 0.8; // fire slightly below eye level
  let origin = new Vector3(playerPos.x, rayY, playerPos.z);
  let dir = getForwardXZ().normalize();

  // Make walls visible for raycasting
  const saved = wallMeshes.map((w) => w.visibility);
  for (const w of wallMeshes) w.visibility = 1;

  const points: Vector3[] = [origin.clone()];
  const bouncePoints: Vector3[] = [];

  for (let bounce = 0; bounce <= MAX_BOUNCES; bounce++) {
    const ray = new Ray(origin, dir, RAY_MAX_DIST);
    const hit = scene.pickWithRay(ray, (m) => wallMeshes.indexOf(m as Mesh) !== -1);

    if (hit && hit.hit && hit.pickedPoint && hit.getNormal(true)) {
      points.push(hit.pickedPoint.clone());
      bouncePoints.push(hit.pickedPoint.clone());

      const normal = hit.getNormal(true)!;
      normal.y = 0;
      normal.normalize();
      dir = dir.subtract(normal.scale(2 * Vector3.Dot(dir, normal))).normalize();
      origin = hit.pickedPoint.add(dir.scale(0.01));
    } else {
      points.push(origin.add(dir.scale(RAY_MAX_DIST)));
      break;
    }
  }

  for (let i = 0; i < wallMeshes.length; i++) wallMeshes[i].visibility = saved[i];

  revealWallsNearPath(points);

  const segStart = performance.now();
  for (let i = 0; i < points.length - 1; i++) {
    fogSegments.push({ a: points[i], b: points[i + 1], startTime: segStart, duration: RAY_LINGER_MS });
  }

  // Cumulative distances for bounce timing
  const bounceDists: number[] = [];
  let cumDist = 0;
  for (let i = 0; i < points.length - 1; i++) {
    cumDist += Vector3.Distance(points[i], points[i + 1]);
    if (i < bouncePoints.length) bounceDists.push(cumDist);
  }

  const pathLen = totalPathLength(points);
  const travelSpeed = pathLen / RAY_TRAVEL_TIME;

  const rayMat = new StandardMaterial("rayMat", scene);
  rayMat.emissiveColor = new Color3(1, 1, 0);
  rayMat.disableLighting = true;

  let rayMesh: Mesh | null = null;
  const travelStart = performance.now();
  let bouncesTriggered = 0;
  let travelDone = false;

  const obs = scene.onBeforeRenderObservable.add(() => {
    const elapsed = performance.now() - travelStart;

    if (!travelDone) {
      const currentDist = Math.min(elapsed * travelSpeed, pathLen);
      const currentPoints = subPath(points, currentDist);

      if (currentPoints.length >= 2) {
        if (rayMesh) rayMesh.dispose();
        rayMesh = MeshBuilder.CreateLines("rayPath", { points: currentPoints }, scene);
        rayMesh.color = new Color3(1, 1, 0);
        rayMesh.material = rayMat;
        glowLayer.addIncludedOnlyMesh(rayMesh);
      }

      while (bouncesTriggered < bouncePoints.length && currentDist >= bounceDists[bouncesTriggered]) {
        spawnBounceParticles(bouncePoints[bouncesTriggered]);
        triggerShake();
        bouncesTriggered++;
      }

      if (currentDist >= pathLen) travelDone = true;
    } else {
      const lingerElapsed = performance.now() - travelStart - RAY_TRAVEL_TIME;
      const t = Math.min(lingerElapsed / RAY_LINGER_MS, 1);
      if (rayMesh) {
        rayMesh.visibility = 1 - t;
        rayMat.alpha = 1 - t;
      }
      if (t >= 1) {
        scene.onBeforeRenderObservable.remove(obs);
        if (rayMesh) rayMesh.dispose();
        rayMat.dispose();
      }
    }
  });
}

// =============================================
// WIN
// =============================================
function triggerWin() {
  gameOver = true;
  document.exitPointerLock();
  winTime.text = `Time: ${getElapsedSeconds().toFixed(1)}s`;
  winPulses.text = `Pulses used: ${MAX_PULSES - pulsesRemaining} / ${MAX_PULSES}`;
  winPanel.isVisible = true;
  crosshairOuter.isVisible = false;
  crosshairDot.isVisible = false;
  hintText.text = "";
}

// =============================================
// MOUSE CLICK TO FIRE
// =============================================
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || gameOver) return;
  if (pointerLocked) {
    fireRay();
  }
});

// =============================================
// MAIN LOOP
// =============================================
scene.onBeforeRenderObservable.add(() => {
  if (!camera || gameOver) return;

  // WASD movement relative to camera yaw
  const forward = getForwardXZ();
  const right = getRightXZ();
  let moveX = 0;
  let moveZ = 0;

  if (keysDown.has("w")) { moveX += forward.x; moveZ += forward.z; }
  if (keysDown.has("s")) { moveX -= forward.x; moveZ -= forward.z; }
  if (keysDown.has("d")) { moveX += right.x; moveZ += right.z; }
  if (keysDown.has("a")) { moveX -= right.x; moveZ -= right.z; }

  // Normalize diagonal movement
  const len = Math.sqrt(moveX * moveX + moveZ * moveZ);
  if (len > 0) {
    moveX = (moveX / len) * PLAYER_SPEED;
    moveZ = (moveZ / len) * PLAYER_SPEED;

    const newX = playerPos.x + moveX;
    const newZ = playerPos.z + moveZ;
    if (!collidesWithWalls(newX, playerPos.z)) playerPos.x = newX;
    if (!collidesWithWalls(playerPos.x, newZ)) playerPos.z = newZ;
  }

  // Screen shake
  if (shakeAmount > 0.001) {
    shakeOffset = new Vector3(
      (Math.random() - 0.5) * 2 * shakeAmount,
      (Math.random() - 0.5) * shakeAmount,
      (Math.random() - 0.5) * 2 * shakeAmount,
    );
    shakeAmount *= SHAKE_DECAY;
  } else {
    shakeOffset = Vector3.Zero();
    shakeAmount = 0;
  }

  // Update camera position and rotation from yaw/pitch
  camera.position.copyFrom(playerPos.add(shakeOffset));
  camera.rotation.x = -cameraPitch;
  camera.rotation.y = cameraYaw;

  // HUD
  timerText.text = `Time: ${getElapsedSeconds().toFixed(1)}s`;

  // Win check
  if (exitMarker) {
    const dist = Vector3.Distance(
      new Vector3(playerPos.x, 0, playerPos.z),
      new Vector3(exitMarker.position.x, 0, exitMarker.position.z),
    );
    if (dist < EXIT_REACH_DIST) triggerWin();
  }

  // Fog uniforms
  if (fogMat) {
    fogMat.setVector3("playerPos", playerPos);

    const now = performance.now();
    for (let i = fogSegments.length - 1; i >= 0; i--) {
      if (now - fogSegments[i].startTime > fogSegments[i].duration) fogSegments.splice(i, 1);
    }

    const count = Math.min(fogSegments.length, MAX_FOG_SEGMENTS);
    fogMat.setInt("segCount", count);

    const aArr: number[] = [];
    const bArr: number[] = [];
    const brightArr: number[] = [];

    for (let i = 0; i < count; i++) {
      const seg = fogSegments[i];
      aArr.push(seg.a.x, seg.a.y, seg.a.z);
      bArr.push(seg.b.x, seg.b.y, seg.b.z);
      const age = now - seg.startTime;
      const fadeOutStart = seg.duration - 1000;
      let brightness = 1.0;
      if (age > fadeOutStart) brightness = 1.0 - (age - fadeOutStart) / 1000;
      brightArr.push(Math.max(0, brightness) * 0.5);
    }

    for (let i = count; i < MAX_FOG_SEGMENTS; i++) {
      aArr.push(0, 0, 0);
      bArr.push(0, 0, 0);
      brightArr.push(0);
    }

    fogMat.setArray3("segA", aArr);
    fogMat.setArray3("segB", bArr);
    fogMat.setFloats("segBright", brightArr);
  }
});

// =============================================
// START
// =============================================
initGame();

engine.runRenderLoop(() => scene.render());
window.addEventListener("resize", () => engine.resize());
