import {
  Engine, Scene, FreeCamera, Vector3, Color4,
  KeyboardEventTypes, HemisphericLight, MeshBuilder,
  StandardMaterial, Color3, GlowLayer, Ray, Mesh,
  Animation, EasingFunction, CubicEase, ShaderMaterial, Effect,
  ParticleSystem, Texture, PostProcess,
} from "@babylonjs/core";
import { AdvancedDynamicTexture, TextBlock, Button, StackPanel, Control, Ellipse, Container } from "@babylonjs/gui";
import type { Game } from "../types";
import { generateMaze, type MazeCell } from "./maze";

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
const TOUCH_SENSITIVITY = 0.004;
const TAP_THRESHOLD_MS = 200;
const TAP_THRESHOLD_PX = 10;

// Register shaders once
if (!Effect.ShadersStore["vignetteFragmentShader"]) {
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
}

if (!Effect.ShadersStore["fogGroundVertexShader"]) {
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
}

interface WallAABB { minX: number; maxX: number; minZ: number; maxZ: number; }
interface FogSegment { a: Vector3; b: Vector3; startTime: number; duration: number; }

export class EchoLocate implements Game {
  name = "Echo Locate";
  description = "Navigate a dark maze using bouncing light pulses";
  color = "#00ccff";

  private scene!: Scene;
  private engine!: Engine;
  private canvas!: HTMLCanvasElement;
  private onExit!: () => void;
  private disposed = false;

  // Audio
  private audioCtx: AudioContext | null = null;

  // GUI
  private gui!: AdvancedDynamicTexture;
  private crosshairOuter!: Ellipse;
  private crosshairDot!: Ellipse;
  private joystickContainer!: Container;
  private joystickKnob!: Ellipse;
  private hudPanel!: StackPanel;
  private timerText!: TextBlock;
  private pulsesText!: TextBlock;
  private hintText!: TextBlock;
  private winPanel!: StackPanel;
  private winTime!: TextBlock;
  private winPulses!: TextBlock;

  // State
  private wallAABBs: WallAABB[] = [];
  private wallMeshes: Mesh[] = [];
  private fogSegments: FogSegment[] = [];
  private wallRevealTimers = new Map<number, number>();
  private exitMarker!: Mesh;
  private fogMat!: ShaderMaterial;
  private camera!: FreeCamera;
  private glowLayer!: GlowLayer;
  private vignettePost: PostProcess | null = null;

  private playerPos = new Vector3(CELL_SIZE / 2, EYE_HEIGHT, CELL_SIZE / 2);
  private cameraYaw = 0;
  private cameraPitch = 0;
  private pulsesRemaining = MAX_PULSES;
  private lastFireTime = -FIRE_COOLDOWN_MS;
  private gameStartTime = 0;
  private gameOver = false;
  private shakeOffset = Vector3.Zero();
  private shakeAmount = 0;

  private keysDown = new Set<string>();
  private pointerLocked = false;
  private isTouchDevice = false;

  // Joystick
  private joystickX = 0;
  private joystickZ = 0;
  private joystickTouchId: number | null = null;
  private joystickCenterX = 0;
  private joystickCenterY = 0;
  private lookTouchId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private lookTouchStartTime = 0;
  private lookTouchMoved = false;

  // Event listener refs for cleanup
  private boundHandlers: { el: EventTarget; type: string; fn: any; opts?: any }[] = [];

  start(engine: Engine, canvas: HTMLCanvasElement, onExit: () => void) {
    this.engine = engine;
    this.canvas = canvas;
    this.onExit = onExit;
    this.disposed = false;
    this.isTouchDevice = "ontouchstart" in window || navigator.maxTouchPoints > 0;

    this.scene = new Scene(engine);
    this.scene.clearColor = new Color4(0, 0, 0, 1);

    const light = new HemisphericLight("ambient", new Vector3(0, 1, 0), this.scene);
    light.intensity = 0.05;

    this.glowLayer = new GlowLayer("glow", this.scene);

    this.setupGUI();
    this.setupInput();
    this.initRound();

    this.startDrone();

    engine.runRenderLoop(() => {
      if (!this.disposed) this.scene.render();
    });
  }

  dispose() {
    this.disposed = true;
    this.engine.stopRenderLoop();

    // Clean event listeners
    for (const h of this.boundHandlers) {
      h.el.removeEventListener(h.type, h.fn, h.opts);
    }
    this.boundHandlers = [];

    for (const h of this.wallRevealTimers.values()) clearTimeout(h);
    this.wallRevealTimers.clear();

    if (this.vignettePost) this.vignettePost.dispose();
    if (this.gui) this.gui.dispose();
    if (this.scene) this.scene.dispose();

    if (this.audioCtx) {
      this.audioCtx.close();
      this.audioCtx = null;
    }

    document.exitPointerLock();
  }

  private on(el: EventTarget, type: string, fn: any, opts?: any) {
    el.addEventListener(type, fn, opts);
    this.boundHandlers.push({ el, type, fn, opts });
  }

  private startDrone() {
    const init = () => {
      if (this.audioCtx || this.disposed) return;
      this.audioCtx = new AudioContext();
      const gain = this.audioCtx.createGain();
      gain.gain.value = 0.06;
      gain.connect(this.audioCtx.destination);
      const osc1 = this.audioCtx.createOscillator();
      osc1.type = "sine"; osc1.frequency.value = 55;
      const osc2 = this.audioCtx.createOscillator();
      osc2.type = "sine"; osc2.frequency.value = 55.3;
      const filter = this.audioCtx.createBiquadFilter();
      filter.type = "lowpass"; filter.frequency.value = 200;
      osc1.connect(filter); osc2.connect(filter); filter.connect(gain);
      osc1.start(); osc2.start();
    };
    this.on(this.canvas, "pointerdown", init, { once: true });
    this.on(this.canvas, "keydown", init, { once: true });
  }

  private setupGUI() {
    this.gui = AdvancedDynamicTexture.CreateFullscreenUI("echoUI", true, this.scene);

    // Crosshair
    this.crosshairOuter = new Ellipse("xo");
    this.crosshairOuter.width = "12px"; this.crosshairOuter.height = "12px";
    this.crosshairOuter.color = "rgba(255,255,100,0.6)"; this.crosshairOuter.thickness = 1;
    this.crosshairOuter.background = "transparent";
    this.gui.addControl(this.crosshairOuter);

    this.crosshairDot = new Ellipse("xd");
    this.crosshairDot.width = "3px"; this.crosshairDot.height = "3px";
    this.crosshairDot.color = "transparent"; this.crosshairDot.background = "rgba(255,255,100,0.8)";
    this.gui.addControl(this.crosshairDot);

    // Joystick
    this.joystickContainer = new Container("jc");
    this.joystickContainer.width = "140px"; this.joystickContainer.height = "140px";
    this.joystickContainer.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.joystickContainer.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
    this.joystickContainer.left = "30px"; this.joystickContainer.top = "-30px";
    this.joystickContainer.isVisible = false;
    this.gui.addControl(this.joystickContainer);

    const jBg = new Ellipse("jBg");
    jBg.width = "120px"; jBg.height = "120px";
    jBg.color = "rgba(255,255,255,0.15)"; jBg.thickness = 2;
    jBg.background = "rgba(255,255,255,0.05)";
    this.joystickContainer.addControl(jBg);

    this.joystickKnob = new Ellipse("jK");
    this.joystickKnob.width = "50px"; this.joystickKnob.height = "50px";
    this.joystickKnob.color = "rgba(0,255,255,0.5)"; this.joystickKnob.thickness = 2;
    this.joystickKnob.background = "rgba(0,255,255,0.2)";
    this.joystickContainer.addControl(this.joystickKnob);

    // HUD
    this.hudPanel = new StackPanel("hud");
    this.hudPanel.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.hudPanel.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    this.hudPanel.paddingTop = "16px"; this.hudPanel.paddingLeft = "16px";
    this.hudPanel.width = "280px";
    this.gui.addControl(this.hudPanel);

    this.timerText = new TextBlock("t", "Time: 0.0s");
    this.timerText.color = "white"; this.timerText.fontSize = 20; this.timerText.height = "30px";
    this.timerText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.hudPanel.addControl(this.timerText);

    this.pulsesText = new TextBlock("p", `Pulses: ${MAX_PULSES}`);
    this.pulsesText.color = "cyan"; this.pulsesText.fontSize = 20; this.pulsesText.height = "30px";
    this.pulsesText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.hudPanel.addControl(this.pulsesText);

    this.hintText = new TextBlock("h", "");
    this.hintText.color = "rgba(255,255,200,0.5)"; this.hintText.fontSize = 14; this.hintText.height = "24px";
    this.hintText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.hudPanel.addControl(this.hintText);

    // Back button
    const backBtn = Button.CreateSimpleButton("back", "< Back");
    backBtn.width = "80px"; backBtn.height = "32px";
    backBtn.color = "rgba(255,255,255,0.6)"; backBtn.background = "rgba(255,255,255,0.1)";
    backBtn.cornerRadius = 6; backBtn.fontSize = 14;
    backBtn.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    backBtn.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    backBtn.top = "16px"; backBtn.left = "-16px";
    backBtn.onPointerUpObservable.add(() => this.onExit());
    this.gui.addControl(backBtn);

    // Win overlay
    this.winPanel = new StackPanel("win");
    this.winPanel.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.winPanel.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.winPanel.width = "400px"; this.winPanel.isVisible = false;
    this.gui.addControl(this.winPanel);

    const wt = new TextBlock("wt", "YOU ESCAPED");
    wt.color = "#00ff88"; wt.fontSize = 48; wt.height = "70px"; wt.fontWeight = "bold";
    this.winPanel.addControl(wt);

    this.winTime = new TextBlock("wti", "");
    this.winTime.color = "white"; this.winTime.fontSize = 24; this.winTime.height = "40px";
    this.winPanel.addControl(this.winTime);

    this.winPulses = new TextBlock("wp", "");
    this.winPulses.color = "cyan"; this.winPulses.fontSize = 20; this.winPulses.height = "36px";
    this.winPanel.addControl(this.winPulses);

    const playAgain = Button.CreateSimpleButton("pa", "Play Again");
    playAgain.width = "200px"; playAgain.height = "50px"; playAgain.color = "white";
    playAgain.background = "#224422"; playAgain.cornerRadius = 8; playAgain.fontSize = 22;
    playAgain.paddingTop = "12px";
    playAgain.onPointerUpObservable.add(() => this.initRound());
    this.winPanel.addControl(playAgain);

    const homeBtn = Button.CreateSimpleButton("home", "Home");
    homeBtn.width = "200px"; homeBtn.height = "44px"; homeBtn.color = "white";
    homeBtn.background = "#333"; homeBtn.cornerRadius = 8; homeBtn.fontSize = 18;
    homeBtn.paddingTop = "8px";
    homeBtn.onPointerUpObservable.add(() => this.onExit());
    this.winPanel.addControl(homeBtn);
  }

  private setupInput() {
    this.scene.onKeyboardObservable.add((kbInfo) => {
      const key = kbInfo.event.key.toLowerCase();
      if (kbInfo.type === KeyboardEventTypes.KEYDOWN) this.keysDown.add(key);
      else this.keysDown.delete(key);
    });

    // Desktop pointer lock
    if (!this.isTouchDevice) {
      this.on(this.canvas, "click", () => {
        if (this.gameOver || this.disposed) return;
        if (!this.pointerLocked) this.canvas.requestPointerLock();
      });
      this.on(document, "pointerlockchange", () => {
        this.pointerLocked = document.pointerLockElement === this.canvas;
        if (this.pointerLocked) {
          this.hintText.text = "Click to send light pulse";
          this.crosshairOuter.isVisible = true; this.crosshairDot.isVisible = true;
        } else {
          this.hintText.text = "Click to lock mouse, then click to fire";
          this.crosshairOuter.isVisible = false; this.crosshairDot.isVisible = false;
        }
      });
      this.on(this.canvas, "mousemove", (e: MouseEvent) => {
        if (!this.pointerLocked || this.gameOver) return;
        this.cameraYaw += e.movementX * MOUSE_SENSITIVITY;
        this.cameraPitch -= e.movementY * MOUSE_SENSITIVITY;
        this.cameraPitch = Math.max(-Math.PI / 3, Math.min(Math.PI / 3, this.cameraPitch));
      });
      this.on(this.canvas, "pointerdown", (e: PointerEvent) => {
        if (e.button !== 0 || this.gameOver) return;
        if (this.pointerLocked) this.fireRay();
      });
    }

    // Touch controls
    if (this.isTouchDevice) {
      this.crosshairOuter.isVisible = true;
      this.crosshairDot.isVisible = true;
      this.joystickContainer.isVisible = true;

      this.on(this.canvas, "touchstart", (e: TouchEvent) => {
        if (this.gameOver) return;
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          const halfW = window.innerWidth / 2;
          if (t.clientX < halfW && this.joystickTouchId === null) {
            this.joystickTouchId = t.identifier;
            this.joystickCenterX = t.clientX; this.joystickCenterY = t.clientY;
            this.joystickX = 0; this.joystickZ = 0;
            this.joystickKnob.left = "0px"; this.joystickKnob.top = "0px";
          } else if (t.clientX >= halfW && this.lookTouchId === null) {
            this.lookTouchId = t.identifier;
            this.lookLastX = t.clientX; this.lookLastY = t.clientY;
            this.lookTouchStartTime = performance.now();
            this.lookTouchMoved = false;
          }
        }
      }, { passive: false });

      this.on(this.canvas, "touchmove", (e: TouchEvent) => {
        if (this.gameOver) return;
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === this.joystickTouchId) {
            let dx = t.clientX - this.joystickCenterX;
            let dy = t.clientY - this.joystickCenterY;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > 60) { dx = (dx / dist) * 60; dy = (dy / dist) * 60; }
            this.joystickX = dx / 60;
            this.joystickZ = -dy / 60;
            if (Math.abs(this.joystickX) < 0.15) this.joystickX = 0;
            if (Math.abs(this.joystickZ) < 0.15) this.joystickZ = 0;
            this.joystickKnob.left = `${dx}px`; this.joystickKnob.top = `${dy}px`;
          } else if (t.identifier === this.lookTouchId) {
            const dx = t.clientX - this.lookLastX;
            const dy = t.clientY - this.lookLastY;
            if (Math.abs(dx) > TAP_THRESHOLD_PX || Math.abs(dy) > TAP_THRESHOLD_PX) this.lookTouchMoved = true;
            this.cameraYaw += dx * TOUCH_SENSITIVITY;
            this.cameraPitch -= dy * TOUCH_SENSITIVITY;
            this.cameraPitch = Math.max(-Math.PI / 3, Math.min(Math.PI / 3, this.cameraPitch));
            this.lookLastX = t.clientX; this.lookLastY = t.clientY;
          }
        }
      }, { passive: false });

      const touchEnd = (e: TouchEvent) => {
        if (this.gameOver) return;
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === this.joystickTouchId) {
            this.joystickTouchId = null; this.joystickX = 0; this.joystickZ = 0;
            this.joystickKnob.left = "0px"; this.joystickKnob.top = "0px";
          }
          if (t.identifier === this.lookTouchId) {
            if (!this.lookTouchMoved && performance.now() - this.lookTouchStartTime < TAP_THRESHOLD_MS) this.fireRay();
            this.lookTouchId = null;
          }
        }
      };
      this.on(this.canvas, "touchend", touchEnd, { passive: false });
      this.on(this.canvas, "touchcancel", touchEnd, { passive: false });
    }

    // Main loop
    this.scene.onBeforeRenderObservable.add(() => this.update());
  }

  private initRound() {
    const toDispose = this.scene.meshes.slice();
    for (const m of toDispose) m.dispose();

    for (const h of this.wallRevealTimers.values()) clearTimeout(h);
    this.wallRevealTimers.clear();

    this.wallAABBs = [];
    this.wallMeshes = [];
    this.fogSegments = [];
    this.pulsesRemaining = MAX_PULSES;
    this.lastFireTime = -FIRE_COOLDOWN_MS;
    this.gameStartTime = performance.now();
    this.gameOver = false;
    this.shakeAmount = 0;
    this.shakeOffset = Vector3.Zero();
    this.playerPos = new Vector3(CELL_SIZE / 2, EYE_HEIGHT, CELL_SIZE / 2);
    this.cameraYaw = 0; this.cameraPitch = 0;

    this.winPanel.isVisible = false;
    this.hudPanel.isVisible = true;
    this.pulsesText.text = `Pulses: ${this.pulsesRemaining}`;
    this.hintText.text = this.isTouchDevice ? "Drag to look, tap to fire" : "Click to lock mouse, then click to fire";

    if (this.isTouchDevice) {
      this.crosshairOuter.isVisible = true; this.crosshairDot.isVisible = true;
      this.joystickContainer.isVisible = true;
      this.joystickX = 0; this.joystickZ = 0; this.joystickTouchId = null; this.lookTouchId = null;
      this.joystickKnob.left = "0px"; this.joystickKnob.top = "0px";
    }

    const grid = generateMaze(MAZE_W, MAZE_H);

    const wallMat = new StandardMaterial("wallMat", this.scene);
    wallMat.diffuseColor = new Color3(1, 1, 1);
    wallMat.emissiveColor = new Color3(0.15, 0.15, 0.15);

    for (let y = 0; y < MAZE_H; y++) {
      for (let x = 0; x < MAZE_W; x++) {
        const cell: MazeCell = grid[y][x];
        const cx = x * CELL_SIZE + CELL_SIZE / 2;
        const cz = y * CELL_SIZE + CELL_SIZE / 2;
        if (cell.walls.north) this.addWall(`wn${x}_${y}`, CELL_SIZE + WALL_THICKNESS, WALL_THICKNESS, cx, cz - CELL_SIZE / 2, wallMat);
        if (cell.walls.west) this.addWall(`ww${x}_${y}`, WALL_THICKNESS, CELL_SIZE + WALL_THICKNESS, cx - CELL_SIZE / 2, cz, wallMat);
        if (y === MAZE_H - 1 && cell.walls.south) this.addWall(`ws${x}_${y}`, CELL_SIZE + WALL_THICKNESS, WALL_THICKNESS, cx, cz + CELL_SIZE / 2, wallMat);
        if (x === MAZE_W - 1 && cell.walls.east) this.addWall(`we${x}_${y}`, WALL_THICKNESS, CELL_SIZE + WALL_THICKNESS, cx + CELL_SIZE / 2, cz, wallMat);
      }
    }

    const gs = MAZE_W * CELL_SIZE + 4;
    const ground = MeshBuilder.CreateGround("ground", { width: gs, height: gs }, this.scene);
    ground.position = new Vector3((MAZE_W * CELL_SIZE) / 2, 0, (MAZE_H * CELL_SIZE) / 2);

    this.fogMat = new ShaderMaterial("fogMat", this.scene, "fogGround", {
      attributes: ["position", "uv"],
      uniforms: ["worldViewProjection", "world", "playerPos", "playerRadius", "rayRadius", "segCount", "segA", "segB", "segBright", "baseColor", "exitPos", "exitRadius"],
    });
    this.fogMat.setColor3("baseColor", new Color3(0.12, 0.12, 0.12));
    this.fogMat.setFloat("playerRadius", PLAYER_LIGHT_RADIUS);
    this.fogMat.setFloat("rayRadius", RAY_LIGHT_RADIUS);
    this.fogMat.setFloat("exitRadius", 3.0);
    ground.material = this.fogMat;

    const exitX = (MAZE_W - 1) * CELL_SIZE + CELL_SIZE / 2;
    const exitZ = (MAZE_H - 1) * CELL_SIZE + CELL_SIZE / 2;
    this.exitMarker = MeshBuilder.CreateSphere("exit", { diameter: 0.5 }, this.scene);
    this.exitMarker.position = new Vector3(exitX, 0.4, exitZ);
    const exitMat = new StandardMaterial("exitMat", this.scene);
    exitMat.diffuseColor = new Color3(0, 1, 0.3); exitMat.emissiveColor = new Color3(0, 1, 0.3);
    this.exitMarker.material = exitMat;
    this.fogMat.setVector3("exitPos", this.exitMarker.position);

    const bob = new Animation("bob", "position.y", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
    bob.setKeys([{ frame: 0, value: 0.3 }, { frame: 30, value: 0.7 }, { frame: 60, value: 0.3 }]);
    this.exitMarker.animations = [bob];
    this.scene.beginAnimation(this.exitMarker, 0, 60, true);

    if (this.camera) this.camera.dispose();
    this.camera = new FreeCamera("cam", this.playerPos.clone(), this.scene);
    this.camera.minZ = 0.1; this.camera.fov = 1.2;
    this.camera.inputs.clear();

    if (this.vignettePost) this.vignettePost.dispose();
    this.vignettePost = new PostProcess("vig", "vignette", [], [], 1.0, this.camera);
  }

  private addWall(name: string, w: number, d: number, px: number, pz: number, mat: StandardMaterial) {
    const wall = MeshBuilder.CreateBox(name, { width: w, height: WALL_HEIGHT, depth: d }, this.scene);
    wall.position = new Vector3(px, WALL_HEIGHT / 2, pz);
    wall.material = mat; wall.visibility = 0;
    this.wallMeshes.push(wall);
    this.wallAABBs.push({ minX: px - w / 2, maxX: px + w / 2, minZ: pz - d / 2, maxZ: pz + d / 2 });
  }

  private collidesWithWalls(px: number, pz: number): boolean {
    for (const w of this.wallAABBs) {
      if (px + PLAYER_RADIUS > w.minX && px - PLAYER_RADIUS < w.maxX &&
          pz + PLAYER_RADIUS > w.minZ && pz - PLAYER_RADIUS < w.maxZ) return true;
    }
    return false;
  }

  private getForwardXZ() { return new Vector3(Math.sin(this.cameraYaw), 0, Math.cos(this.cameraYaw)); }
  private getRightXZ() { return new Vector3(Math.cos(this.cameraYaw), 0, -Math.sin(this.cameraYaw)); }
  private getElapsed() { return (performance.now() - this.gameStartTime) / 1000; }

  private fireRay() {
    if (this.gameOver || this.pulsesRemaining <= 0) return;
    const now = performance.now();
    if (now - this.lastFireTime < FIRE_COOLDOWN_MS) return;
    this.lastFireTime = now;
    this.pulsesRemaining--;
    this.pulsesText.text = `Pulses: ${this.pulsesRemaining}`;

    let origin = new Vector3(this.playerPos.x, EYE_HEIGHT * 0.8, this.playerPos.z);
    let dir = this.getForwardXZ().normalize();

    const saved = this.wallMeshes.map(w => w.visibility);
    for (const w of this.wallMeshes) w.visibility = 1;

    const points: Vector3[] = [origin.clone()];
    const bouncePoints: Vector3[] = [];

    for (let b = 0; b <= MAX_BOUNCES; b++) {
      const ray = new Ray(origin, dir, RAY_MAX_DIST);
      const hit = this.scene.pickWithRay(ray, m => this.wallMeshes.indexOf(m as Mesh) !== -1);
      if (hit && hit.hit && hit.pickedPoint && hit.getNormal(true)) {
        points.push(hit.pickedPoint.clone());
        bouncePoints.push(hit.pickedPoint.clone());
        const n = hit.getNormal(true)!; n.y = 0; n.normalize();
        dir = dir.subtract(n.scale(2 * Vector3.Dot(dir, n))).normalize();
        origin = hit.pickedPoint.add(dir.scale(0.01));
      } else {
        points.push(origin.add(dir.scale(RAY_MAX_DIST)));
        break;
      }
    }

    for (let i = 0; i < this.wallMeshes.length; i++) this.wallMeshes[i].visibility = saved[i];

    this.revealWallsNearPath(points);

    const segStart = performance.now();
    for (let i = 0; i < points.length - 1; i++) {
      this.fogSegments.push({ a: points[i], b: points[i + 1], startTime: segStart, duration: RAY_LINGER_MS });
    }

    const bounceDists: number[] = [];
    let cum = 0;
    for (let i = 0; i < points.length - 1; i++) {
      cum += Vector3.Distance(points[i], points[i + 1]);
      if (i < bouncePoints.length) bounceDists.push(cum);
    }

    let pathLen = 0;
    for (let i = 0; i < points.length - 1; i++) pathLen += Vector3.Distance(points[i], points[i + 1]);
    const travelSpeed = pathLen / RAY_TRAVEL_TIME;

    const rayMat = new StandardMaterial("rm", this.scene);
    rayMat.emissiveColor = new Color3(1, 1, 0); rayMat.disableLighting = true;

    let rayMesh: Mesh | null = null;
    const travelStart = performance.now();
    let triggered = 0;
    let done = false;

    const obs = this.scene.onBeforeRenderObservable.add(() => {
      const el = performance.now() - travelStart;
      if (!done) {
        const cd = Math.min(el * travelSpeed, pathLen);
        const cp = this.subPath(points, cd);
        if (cp.length >= 2) {
          if (rayMesh) rayMesh.dispose();
          rayMesh = MeshBuilder.CreateLines("rp", { points: cp }, this.scene);
          (rayMesh as any).color = new Color3(1, 1, 0);
          rayMesh.material = rayMat;
          this.glowLayer.addIncludedOnlyMesh(rayMesh);
        }
        while (triggered < bouncePoints.length && cd >= bounceDists[triggered]) {
          this.spawnParticles(bouncePoints[triggered]);
          this.shakeAmount = SHAKE_INTENSITY;
          triggered++;
        }
        if (cd >= pathLen) done = true;
      } else {
        const t = Math.min((performance.now() - travelStart - RAY_TRAVEL_TIME) / RAY_LINGER_MS, 1);
        if (rayMesh) { rayMesh.visibility = 1 - t; rayMat.alpha = 1 - t; }
        if (t >= 1) {
          this.scene.onBeforeRenderObservable.remove(obs);
          if (rayMesh) rayMesh.dispose();
          rayMat.dispose();
        }
      }
    });
  }

  private subPath(pts: Vector3[], dist: number): Vector3[] {
    const r: Vector3[] = [pts[0].clone()];
    let rem = dist;
    for (let i = 0; i < pts.length - 1; i++) {
      const sl = Vector3.Distance(pts[i], pts[i + 1]);
      if (rem >= sl) { r.push(pts[i + 1].clone()); rem -= sl; }
      else { r.push(Vector3.Lerp(pts[i], pts[i + 1], rem / sl)); break; }
    }
    return r;
  }

  private spawnParticles(pos: Vector3) {
    const ps = new ParticleSystem("bp", 30, this.scene);
    ps.createPointEmitter(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
    ps.emitter = pos.clone();
    ps.particleTexture = new Texture("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", this.scene);
    ps.color1 = new Color4(1, 1, 0.3, 1); ps.color2 = new Color4(1, 0.8, 0, 1);
    ps.colorDead = new Color4(1, 0.5, 0, 0);
    ps.minSize = 0.05; ps.maxSize = 0.12; ps.minLifeTime = 0.15; ps.maxLifeTime = 0.5;
    ps.emitRate = 0; ps.minEmitPower = 1; ps.maxEmitPower = 3;
    ps.manualEmitCount = 30; ps.targetStopDuration = 0.5; ps.disposeOnStop = true;
    ps.start();
  }

  private distPtSeg(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.subtract(a); const ls = ab.lengthSquared();
    if (ls === 0) return Vector3.Distance(p, a);
    const t = Math.max(0, Math.min(1, Vector3.Dot(p.subtract(a), ab) / ls));
    return Vector3.Distance(p, a.add(ab.scale(t)));
  }

  private revealWallsNearPath(points: Vector3[]) {
    const fps = 30;
    const easeIn = new CubicEase(); easeIn.setEasingMode(EasingFunction.EASINGMODE_EASEIN);
    const easeOut = new CubicEase(); easeOut.setEasingMode(EasingFunction.EASINGMODE_EASEOUT);

    for (let wi = 0; wi < this.wallMeshes.length; wi++) {
      const wall = this.wallMeshes[wi];
      let near = false;
      for (let si = 0; si < points.length - 1; si++) {
        if (this.distPtSeg(wall.position, points[si], points[si + 1]) < WALL_REVEAL_RADIUS) { near = true; break; }
      }
      if (!near) continue;

      if (this.wallRevealTimers.has(wi)) { clearTimeout(this.wallRevealTimers.get(wi)!); this.wallRevealTimers.delete(wi); }
      this.scene.stopAnimation(wall);

      const fi = new Animation("fi", "visibility", fps, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CONSTANT);
      fi.setKeys([{ frame: 0, value: wall.visibility }, { frame: fps * WALL_FADE_IN, value: 1 }]);
      fi.setEasingFunction(easeOut); wall.animations = [fi];
      this.scene.beginAnimation(wall, 0, fps * WALL_FADE_IN, false);

      const h = window.setTimeout(() => {
        this.wallRevealTimers.delete(wi);
        const fo = new Animation("fo", "visibility", fps, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CONSTANT);
        fo.setKeys([{ frame: 0, value: wall.visibility }, { frame: fps * WALL_FADE_OUT, value: 0 }]);
        fo.setEasingFunction(easeIn); wall.animations = [fo];
        this.scene.beginAnimation(wall, 0, fps * WALL_FADE_OUT, false);
      }, WALL_VISIBLE_DURATION);
      this.wallRevealTimers.set(wi, h);
    }
  }

  private update() {
    if (!this.camera || this.gameOver) return;

    const fwd = this.getForwardXZ();
    const rgt = this.getRightXZ();
    let mx = 0, mz = 0;

    if (this.keysDown.has("w")) { mx += fwd.x; mz += fwd.z; }
    if (this.keysDown.has("s")) { mx -= fwd.x; mz -= fwd.z; }
    if (this.keysDown.has("d")) { mx += rgt.x; mz += rgt.z; }
    if (this.keysDown.has("a")) { mx -= rgt.x; mz -= rgt.z; }
    if (this.joystickZ !== 0) { mx += fwd.x * this.joystickZ; mz += fwd.z * this.joystickZ; }
    if (this.joystickX !== 0) { mx += rgt.x * this.joystickX; mz += rgt.z * this.joystickX; }

    const len = Math.sqrt(mx * mx + mz * mz);
    if (len > 0) {
      const spd = Math.min(len, 1) * PLAYER_SPEED;
      mx = (mx / len) * spd; mz = (mz / len) * spd;
      if (!this.collidesWithWalls(this.playerPos.x + mx, this.playerPos.z)) this.playerPos.x += mx;
      if (!this.collidesWithWalls(this.playerPos.x, this.playerPos.z + mz)) this.playerPos.z += mz;
    }

    if (this.shakeAmount > 0.001) {
      this.shakeOffset = new Vector3((Math.random() - 0.5) * 2 * this.shakeAmount, (Math.random() - 0.5) * this.shakeAmount, (Math.random() - 0.5) * 2 * this.shakeAmount);
      this.shakeAmount *= SHAKE_DECAY;
    } else { this.shakeOffset = Vector3.Zero(); this.shakeAmount = 0; }

    this.camera.position.copyFrom(this.playerPos.add(this.shakeOffset));
    this.camera.rotation.x = -this.cameraPitch;
    this.camera.rotation.y = this.cameraYaw;

    this.timerText.text = `Time: ${this.getElapsed().toFixed(1)}s`;

    if (this.exitMarker) {
      const d = Vector3.Distance(new Vector3(this.playerPos.x, 0, this.playerPos.z), new Vector3(this.exitMarker.position.x, 0, this.exitMarker.position.z));
      if (d < EXIT_REACH_DIST) this.triggerWin();
    }

    this.updateFog();
  }

  private triggerWin() {
    this.gameOver = true;
    document.exitPointerLock();
    this.winTime.text = `Time: ${this.getElapsed().toFixed(1)}s`;
    this.winPulses.text = `Pulses used: ${MAX_PULSES - this.pulsesRemaining} / ${MAX_PULSES}`;
    this.winPanel.isVisible = true;
    this.crosshairOuter.isVisible = false; this.crosshairDot.isVisible = false;
    this.hintText.text = "";
  }

  private updateFog() {
    if (!this.fogMat) return;
    this.fogMat.setVector3("playerPos", this.playerPos);

    const now = performance.now();
    for (let i = this.fogSegments.length - 1; i >= 0; i--) {
      if (now - this.fogSegments[i].startTime > this.fogSegments[i].duration) this.fogSegments.splice(i, 1);
    }

    const count = Math.min(this.fogSegments.length, MAX_FOG_SEGMENTS);
    this.fogMat.setInt("segCount", count);

    const aA: number[] = [], bA: number[] = [], brA: number[] = [];
    for (let i = 0; i < count; i++) {
      const s = this.fogSegments[i];
      aA.push(s.a.x, s.a.y, s.a.z); bA.push(s.b.x, s.b.y, s.b.z);
      const age = now - s.startTime;
      const fs = s.duration - 1000;
      let br = 1.0; if (age > fs) br = 1.0 - (age - fs) / 1000;
      brA.push(Math.max(0, br) * 0.5);
    }
    for (let i = count; i < MAX_FOG_SEGMENTS; i++) { aA.push(0, 0, 0); bA.push(0, 0, 0); brA.push(0); }

    this.fogMat.setArray3("segA", aA);
    this.fogMat.setArray3("segB", bA);
    this.fogMat.setFloats("segBright", brA);
  }
}
