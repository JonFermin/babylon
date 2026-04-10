import {
  Engine, Scene, UniversalCamera, Vector3, Color4, Color3,
  HemisphericLight, DirectionalLight, MeshBuilder, StandardMaterial,
  Mesh, KeyboardEventTypes, Animation, ParticleSystem, Texture,
} from "@babylonjs/core";
import { AdvancedDynamicTexture, TextBlock, Button, StackPanel, Control, Container, Ellipse } from "@babylonjs/gui";
import type { Game } from "../types";

// =============================================
// CONSTANTS
// =============================================
const CITY_SIZE = 200;
const BLOCK_SIZE = 16;
const ROAD_WIDTH = 6;
const BUILDING_MIN_H = 3;
const BUILDING_MAX_H = 14;
const MAX_SPEED = 0.35;
const ACCEL = 0.012;
const BRAKE_FORCE = 0.008;
const FRICTION = 0.97;
const BASE_TURN = 0.025;
const DRIFT_FACTOR = 0.92; // how much lateral velocity is preserved (1 = full drift)
const CAR_LENGTH = 2.4;
const CAR_WIDTH = 1.2;
const CAR_HEIGHT = 0.8;
const DROPOFF_RADIUS = 3;
const PICKUP_RADIUS = 3.5;
const START_TIME = 60; // seconds
const TIME_BONUS_BASE = 15; // seconds added per delivery
const FARE_BASE = 100;
const FARE_BONUS_PER_SEC = 20;
const NUM_PASSENGERS = 5;
const BASE_FOV = 1.0;
const SPEED_FOV_BOOST = 0.2;
const SHAKE_DECAY = 0.88;

export class RushFare implements Game {
  name = "Rush Fare";
  description = "Pick up passengers and race to drop-offs before time runs out";
  color = "#ffcc00";

  private scene!: Scene;
  private engine!: Engine;
  private canvas!: HTMLCanvasElement;
  private onExit!: () => void;
  private disposed = false;

  // GUI
  private gui!: AdvancedDynamicTexture;
  private timerText!: TextBlock;
  private scoreText!: TextBlock;
  private statusText!: TextBlock;
  private speedText!: TextBlock;
  private arrowText!: TextBlock;
  private endPanel!: StackPanel;
  private endScore!: TextBlock;

  // Floating text pool
  private floatingTexts: { block: TextBlock; endTime: number }[] = [];

  // Game state
  private camera!: UniversalCamera;
  private car!: Mesh;
  private carYaw = 0;
  private carSpeed = 0; // forward velocity
  private carLateral = 0; // lateral (drift) velocity
  private carPos = new Vector3(0, CAR_HEIGHT / 2, 0);
  private score = 0;
  private timeRemaining = START_TIME;
  private lastFrameTime = 0;
  private gameOver = false;
  private keysDown = new Set<string>();
  private deliveryCount = 0;

  // Shake
  private shakeAmount = 0;

  // Passengers
  private passengers: { mesh: Mesh; dropoff: Vector3; dropoffMarker: Mesh; active: boolean; pickedUp: boolean; pickupTime: number }[] = [];
  private currentTarget: Vector3 | null = null; // for arrow indicator

  // Buildings for collision
  private buildings: { minX: number; maxX: number; minZ: number; maxZ: number }[] = [];

  // Touch — split: left = gas/brake (Y only), right = steer (X drag)
  private isTouchDevice = false;
  private gasJoystickContainer!: Container;
  private gasKnob!: Ellipse;
  private gasTouchId: number | null = null;
  private gasCenterY = 0;
  private gasValue = 0; // -1 (brake) to +1 (gas)

  private steerTouchId: number | null = null;
  private steerOriginX = 0;
  private steerValue = 0; // -1 (left) to +1 (right)

  private boundHandlers: { el: EventTarget; type: string; fn: any; opts?: any }[] = [];

  start(engine: Engine, canvas: HTMLCanvasElement, onExit: () => void) {
    this.engine = engine;
    this.canvas = canvas;
    this.onExit = onExit;
    this.disposed = false;
    this.isTouchDevice = "ontouchstart" in window || navigator.maxTouchPoints > 0;

    this.scene = new Scene(engine);
    this.scene.clearColor = new Color4(0.4, 0.6, 0.9, 1);

    const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), this.scene);
    hemi.intensity = 0.6;
    const dir = new DirectionalLight("dir", new Vector3(-0.5, -1, 0.5), this.scene);
    dir.intensity = 0.4;

    this.setupGUI();
    this.setupInput();
    this.buildCity();
    this.initRound();

    engine.runRenderLoop(() => {
      if (!this.disposed) this.scene.render();
    });
  }

  dispose() {
    this.disposed = true;
    this.engine.stopRenderLoop();
    for (const h of this.boundHandlers) h.el.removeEventListener(h.type, h.fn, h.opts);
    this.boundHandlers = [];
    if (this.gui) this.gui.dispose();
    if (this.scene) this.scene.dispose();
  }

  private on(el: EventTarget, type: string, fn: any, opts?: any) {
    el.addEventListener(type, fn, opts);
    this.boundHandlers.push({ el, type, fn, opts });
  }

  // =============================================
  // GUI
  // =============================================
  private setupGUI() {
    this.gui = AdvancedDynamicTexture.CreateFullscreenUI("rushUI", true, this.scene);

    // HUD top center
    const hud = new StackPanel("hud");
    hud.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    hud.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    hud.paddingTop = "10px";
    hud.width = "320px";
    this.gui.addControl(hud);

    this.timerText = new TextBlock("timer", "");
    this.timerText.color = "white"; this.timerText.fontSize = 32;
    this.timerText.height = "40px"; this.timerText.fontWeight = "bold";
    this.timerText.outlineColor = "black"; this.timerText.outlineWidth = 3;
    hud.addControl(this.timerText);

    this.scoreText = new TextBlock("score", "$0");
    this.scoreText.color = "#ffcc00"; this.scoreText.fontSize = 22;
    this.scoreText.height = "28px"; this.scoreText.fontWeight = "bold";
    this.scoreText.outlineColor = "black"; this.scoreText.outlineWidth = 2;
    hud.addControl(this.scoreText);

    this.statusText = new TextBlock("status", "");
    this.statusText.color = "#aaffaa"; this.statusText.fontSize = 16;
    this.statusText.height = "24px";
    this.statusText.outlineColor = "black"; this.statusText.outlineWidth = 1;
    hud.addControl(this.statusText);

    // Direction arrow (large, center of screen, below HUD)
    this.arrowText = new TextBlock("arrow", "");
    this.arrowText.color = "rgba(255,255,100,0.8)";
    this.arrowText.fontSize = 40;
    this.arrowText.height = "50px";
    this.arrowText.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    this.arrowText.paddingTop = "110px";
    this.arrowText.outlineColor = "black"; this.arrowText.outlineWidth = 2;
    this.gui.addControl(this.arrowText);

    // Speed display (bottom center)
    this.speedText = new TextBlock("speed", "0 mph");
    this.speedText.color = "white"; this.speedText.fontSize = 18;
    this.speedText.height = "26px";
    this.speedText.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
    this.speedText.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.speedText.paddingBottom = "16px";
    this.speedText.outlineColor = "black"; this.speedText.outlineWidth = 2;
    this.gui.addControl(this.speedText);

    // Back button
    const backBtn = Button.CreateSimpleButton("back", "< Back");
    backBtn.width = "80px"; backBtn.height = "32px";
    backBtn.color = "rgba(255,255,255,0.8)"; backBtn.background = "rgba(0,0,0,0.3)";
    backBtn.cornerRadius = 6; backBtn.fontSize = 14;
    backBtn.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    backBtn.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    backBtn.top = "12px"; backBtn.left = "-12px";
    backBtn.onPointerUpObservable.add(() => this.onExit());
    this.gui.addControl(backBtn);

    // End screen
    this.endPanel = new StackPanel("end");
    this.endPanel.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.endPanel.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.endPanel.width = "400px"; this.endPanel.isVisible = false;
    this.gui.addControl(this.endPanel);

    const endTitle = new TextBlock("et", "TIME'S UP!");
    endTitle.color = "#ffcc00"; endTitle.fontSize = 48;
    endTitle.height = "70px"; endTitle.fontWeight = "bold";
    this.endPanel.addControl(endTitle);

    this.endScore = new TextBlock("es", "");
    this.endScore.color = "white"; this.endScore.fontSize = 28;
    this.endScore.height = "44px";
    this.endPanel.addControl(this.endScore);

    const again = Button.CreateSimpleButton("ag", "Play Again");
    again.width = "200px"; again.height = "50px"; again.color = "white";
    again.background = "#cc8800"; again.cornerRadius = 8; again.fontSize = 22;
    again.paddingTop = "12px";
    again.onPointerUpObservable.add(() => this.initRound());
    this.endPanel.addControl(again);

    const home = Button.CreateSimpleButton("hm", "Home");
    home.width = "200px"; home.height = "44px"; home.color = "white";
    home.background = "#333"; home.cornerRadius = 8; home.fontSize = 18;
    home.paddingTop = "8px";
    home.onPointerUpObservable.add(() => this.onExit());
    this.endPanel.addControl(home);

    // --- Gas joystick (left, vertical only) ---
    this.gasJoystickContainer = new Container("gasJC");
    this.gasJoystickContainer.width = "80px"; this.gasJoystickContainer.height = "160px";
    this.gasJoystickContainer.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.gasJoystickContainer.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
    this.gasJoystickContainer.left = "40px"; this.gasJoystickContainer.top = "-40px";
    this.gasJoystickContainer.isVisible = this.isTouchDevice;
    this.gui.addControl(this.gasJoystickContainer);

    const gasBg = new Ellipse("gasBg");
    gasBg.width = "70px"; gasBg.height = "140px";
    gasBg.color = "rgba(255,255,255,0.15)"; gasBg.thickness = 2;
    gasBg.background = "rgba(255,255,255,0.05)";
    this.gasJoystickContainer.addControl(gasBg);

    // Labels
    const gasUp = new TextBlock("gu", "GAS");
    gasUp.color = "rgba(100,255,100,0.5)"; gasUp.fontSize = 10;
    gasUp.height = "14px"; gasUp.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    gasUp.paddingTop = "6px";
    this.gasJoystickContainer.addControl(gasUp);

    const gasDown = new TextBlock("gd", "BRAKE");
    gasDown.color = "rgba(255,100,100,0.5)"; gasDown.fontSize = 10;
    gasDown.height = "14px"; gasDown.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
    gasDown.paddingBottom = "6px";
    this.gasJoystickContainer.addControl(gasDown);

    this.gasKnob = new Ellipse("gasK");
    this.gasKnob.width = "44px"; this.gasKnob.height = "44px";
    this.gasKnob.color = "rgba(255,204,0,0.6)"; this.gasKnob.thickness = 2;
    this.gasKnob.background = "rgba(255,204,0,0.25)";
    this.gasJoystickContainer.addControl(this.gasKnob);

    // Steer hint (right side)
    if (this.isTouchDevice) {
      const steerHint = new TextBlock("sh", "Drag right side to steer");
      steerHint.color = "rgba(255,255,255,0.3)"; steerHint.fontSize = 12;
      steerHint.height = "18px";
      steerHint.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
      steerHint.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
      steerHint.paddingBottom = "8px"; steerHint.paddingRight = "12px";
      this.gui.addControl(steerHint);
    }
  }

  // =============================================
  // INPUT
  // =============================================
  private setupInput() {
    this.scene.onKeyboardObservable.add((kb) => {
      const key = kb.event.key.toLowerCase();
      if (kb.type === KeyboardEventTypes.KEYDOWN) this.keysDown.add(key);
      else this.keysDown.delete(key);
    });

    if (this.isTouchDevice) {
      this.on(this.canvas, "touchstart", (e: TouchEvent) => {
        if (this.gameOver) return;
        e.preventDefault();
        const halfW = window.innerWidth / 2;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.clientX < halfW && this.gasTouchId === null) {
            // Left half — gas/brake
            this.gasTouchId = t.identifier;
            this.gasCenterY = t.clientY;
            this.gasValue = 0;
          } else if (t.clientX >= halfW && this.steerTouchId === null) {
            // Right half — steer
            this.steerTouchId = t.identifier;
            this.steerOriginX = t.clientX;
            this.steerValue = 0;
          }
        }
      }, { passive: false });

      this.on(this.canvas, "touchmove", (e: TouchEvent) => {
        if (this.gameOver) return;
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === this.gasTouchId) {
            // Y-axis only: up = gas (+1), down = brake (-1)
            let dy = this.gasCenterY - t.clientY; // positive = finger moved up = gas
            const maxDrag = 70;
            dy = Math.max(-maxDrag, Math.min(maxDrag, dy));
            this.gasValue = dy / maxDrag;
            this.gasKnob.top = `${-dy}px`;
          } else if (t.identifier === this.steerTouchId) {
            // X-axis: drag distance from origin
            let dx = t.clientX - this.steerOriginX;
            const maxDrag = 100;
            dx = Math.max(-maxDrag, Math.min(maxDrag, dx));
            this.steerValue = dx / maxDrag;
          }
        }
      }, { passive: false });

      const touchEnd = (e: TouchEvent) => {
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const tid = e.changedTouches[i].identifier;
          if (tid === this.gasTouchId) {
            this.gasTouchId = null; this.gasValue = 0;
            this.gasKnob.top = "0px";
          }
          if (tid === this.steerTouchId) {
            this.steerTouchId = null; this.steerValue = 0;
          }
        }
      };
      this.on(this.canvas, "touchend", touchEnd, { passive: false });
      this.on(this.canvas, "touchcancel", touchEnd, { passive: false });
    }

    this.scene.onBeforeRenderObservable.add(() => this.update());
  }

  // =============================================
  // CITY
  // =============================================
  private buildCity() {
    const ground = MeshBuilder.CreateGround("ground", { width: CITY_SIZE, height: CITY_SIZE }, this.scene);
    const gMat = new StandardMaterial("gm", this.scene);
    gMat.diffuseColor = new Color3(0.3, 0.3, 0.3);
    ground.material = gMat;

    const roadMat = new StandardMaterial("road", this.scene);
    roadMat.diffuseColor = new Color3(0.15, 0.15, 0.15);

    const colors = [
      new Color3(0.7, 0.7, 0.75), new Color3(0.6, 0.5, 0.45),
      new Color3(0.5, 0.6, 0.7), new Color3(0.75, 0.65, 0.55),
      new Color3(0.55, 0.55, 0.6),
    ];

    const halfCity = CITY_SIZE / 2;
    const gridStep = BLOCK_SIZE + ROAD_WIDTH;

    for (let gx = -halfCity + ROAD_WIDTH; gx < halfCity - BLOCK_SIZE; gx += gridStep) {
      for (let gz = -halfCity + ROAD_WIDTH; gz < halfCity - BLOCK_SIZE; gz += gridStep) {
        const divisions = Math.random() < 0.5 ? 1 : 2;
        const subSize = BLOCK_SIZE / divisions;
        for (let sx = 0; sx < divisions; sx++) {
          for (let sz = 0; sz < divisions; sz++) {
            const h = BUILDING_MIN_H + Math.random() * (BUILDING_MAX_H - BUILDING_MIN_H);
            const margin = 0.3;
            const bw = subSize - margin * 2;
            const bd = subSize - margin * 2;
            const bx = gx + sx * subSize + subSize / 2;
            const bz = gz + sz * subSize + subSize / 2;

            const building = MeshBuilder.CreateBox(`b_${gx}_${gz}_${sx}_${sz}`, { width: bw, height: h, depth: bd }, this.scene);
            building.position = new Vector3(bx, h / 2, bz);
            const bMat = new StandardMaterial(`bm_${gx}_${gz}_${sx}_${sz}`, this.scene);
            bMat.diffuseColor = colors[Math.floor(Math.random() * colors.length)];
            building.material = bMat;

            this.buildings.push({ minX: bx - bw / 2, maxX: bx + bw / 2, minZ: bz - bd / 2, maxZ: bz + bd / 2 });
          }
        }
      }
    }

    for (let gx = -halfCity; gx < halfCity; gx += gridStep) {
      const road = MeshBuilder.CreateGround(`rx_${gx}`, { width: ROAD_WIDTH, height: CITY_SIZE }, this.scene);
      road.position = new Vector3(gx + ROAD_WIDTH / 2, 0.01, 0);
      road.material = roadMat;
    }
    for (let gz = -halfCity; gz < halfCity; gz += gridStep) {
      const road = MeshBuilder.CreateGround(`rz_${gz}`, { width: CITY_SIZE, height: ROAD_WIDTH }, this.scene);
      road.position = new Vector3(0, 0.01, gz + ROAD_WIDTH / 2);
      road.material = roadMat;
    }
  }

  // =============================================
  // ROUND INIT
  // =============================================
  private initRound() {
    for (const p of this.passengers) { p.mesh.dispose(); p.dropoffMarker.dispose(); }
    this.passengers = [];
    for (const ft of this.floatingTexts) ft.block.dispose();
    this.floatingTexts = [];

    this.score = 0;
    this.deliveryCount = 0;
    this.timeRemaining = START_TIME;
    this.lastFrameTime = performance.now();
    this.gameOver = false;
    this.carYaw = 0;
    this.carSpeed = 0;
    this.carLateral = 0;
    this.shakeAmount = 0;
    // Spawn at center of first road intersection (guaranteed clear)
    const halfCity = CITY_SIZE / 2;
    const gridStep = BLOCK_SIZE + ROAD_WIDTH;
    const spawnRoadX = -halfCity + ROAD_WIDTH / 2;
    const spawnRoadZ = -halfCity + ROAD_WIDTH / 2 + gridStep;
    this.carPos = new Vector3(spawnRoadX, CAR_HEIGHT / 2, spawnRoadZ);
    this.currentTarget = null;
    this.endPanel.isVisible = false;
    this.gasJoystickContainer.isVisible = this.isTouchDevice;

    if (this.car) this.car.dispose();
    this.car = MeshBuilder.CreateBox("car", { width: CAR_WIDTH, height: CAR_HEIGHT, depth: CAR_LENGTH }, this.scene);
    const carMat = new StandardMaterial("carMat", this.scene);
    carMat.diffuseColor = new Color3(1, 0.85, 0);
    carMat.emissiveColor = new Color3(0.2, 0.17, 0);
    this.car.material = carMat;

    if (this.camera) this.camera.dispose();
    this.camera = new UniversalCamera("cam", this.carPos.add(new Vector3(0, 28, -6)), this.scene);
    this.camera.setTarget(this.carPos);
    this.camera.fov = BASE_FOV;
    this.camera.inputs.clear();

    this.spawnPassengers();
    this.scoreText.text = "$0";
    this.statusText.text = "PICK UP PASSENGER";
    this.statusText.color = "#aaffaa";
  }

  // =============================================
  // PASSENGERS
  // =============================================
  private getRandomRoadPos(): Vector3 {
    const halfCity = CITY_SIZE / 2;
    const gridStep = BLOCK_SIZE + ROAD_WIDTH;
    const roads: number[] = [];
    for (let g = -halfCity; g < halfCity; g += gridStep) roads.push(g + ROAD_WIDTH / 2);
    if (Math.random() < 0.5) {
      return new Vector3(roads[Math.floor(Math.random() * roads.length)], 0, -halfCity + Math.random() * CITY_SIZE);
    }
    return new Vector3(-halfCity + Math.random() * CITY_SIZE, 0, roads[Math.floor(Math.random() * roads.length)]);
  }

  private spawnPassengers() {
    for (let i = 0; i < NUM_PASSENGERS; i++) {
      const pos = this.getRandomRoadPos();
      const mesh = MeshBuilder.CreateCylinder(`pass_${i}`, { height: 1.5, diameterTop: 0.4, diameterBottom: 0.6 }, this.scene);
      mesh.position = new Vector3(pos.x, 0.75, pos.z);
      const mat = new StandardMaterial(`pm_${i}`, this.scene);
      mat.diffuseColor = new Color3(0.2, 1, 0.3);
      mat.emissiveColor = new Color3(0.05, 0.3, 0.08);
      mesh.material = mat;

      const bob = new Animation("bob", "position.y", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
      bob.setKeys([{ frame: 0, value: 0.75 }, { frame: 20, value: 1.1 }, { frame: 40, value: 0.75 }]);
      mesh.animations = [bob];
      this.scene.beginAnimation(mesh, 0, 40, true);

      // Dropoff — farther away as score climbs (increasing difficulty)
      let dropPos: Vector3;
      const minDist = 30 + this.deliveryCount * 5;
      do { dropPos = this.getRandomRoadPos(); } while (Vector3.Distance(pos, dropPos) < minDist);

      const marker = MeshBuilder.CreateTorus(`drop_${i}`, { diameter: 2.5, thickness: 0.3 }, this.scene);
      marker.position = new Vector3(dropPos.x, 0.2, dropPos.z);
      const dMat = new StandardMaterial(`dm_${i}`, this.scene);
      dMat.diffuseColor = new Color3(1, 0.3, 0.3);
      dMat.emissiveColor = new Color3(0.5, 0.1, 0.1);
      marker.material = dMat;
      marker.visibility = 0;

      this.passengers.push({ mesh, dropoff: dropPos, dropoffMarker: marker, active: true, pickedUp: false, pickupTime: 0 });
    }
  }

  // =============================================
  // JUICE: floating text, particles, shake
  // =============================================
  private spawnFloatingText(text: string, color: string) {
    const block = new TextBlock("ft_" + Math.random(), text);
    block.color = color; block.fontSize = 32; block.fontWeight = "bold";
    block.outlineColor = "black"; block.outlineWidth = 3;
    block.height = "40px";
    block.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    block.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    block.top = "0px";
    this.gui.addControl(block);
    this.floatingTexts.push({ block, endTime: performance.now() + 1500 });
  }

  private spawnDeliveryParticles(pos: Vector3) {
    const ps = new ParticleSystem("deliv", 60, this.scene);
    ps.createPointEmitter(new Vector3(-1, 0.5, -1), new Vector3(1, 2, 1));
    ps.emitter = pos.clone();
    ps.particleTexture = new Texture("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", this.scene);
    ps.color1 = new Color4(1, 1, 0.2, 1);
    ps.color2 = new Color4(1, 0.6, 0, 1);
    ps.colorDead = new Color4(1, 0.3, 0, 0);
    ps.minSize = 0.15; ps.maxSize = 0.4;
    ps.minLifeTime = 0.3; ps.maxLifeTime = 1.0;
    ps.emitRate = 0;
    ps.minEmitPower = 3; ps.maxEmitPower = 8;
    ps.manualEmitCount = 60;
    ps.targetStopDuration = 1.0;
    ps.disposeOnStop = true;
    ps.start();
  }

  // =============================================
  // COLLISION
  // =============================================
  private collidesWithBuilding(x: number, z: number, hw: number, hd: number): boolean {
    for (const b of this.buildings) {
      if (x + hw > b.minX && x - hw < b.maxX && z + hd > b.minZ && z - hd < b.maxZ) return true;
    }
    return false;
  }

  // =============================================
  // DIRECTIONAL ARROW
  // =============================================
  private updateArrow() {
    if (!this.currentTarget) { this.arrowText.text = ""; return; }

    const dx = this.currentTarget.x - this.carPos.x;
    const dz = this.currentTarget.z - this.carPos.z;
    // Angle from car forward to target
    const targetAngle = Math.atan2(dx, dz);
    let relAngle = targetAngle - this.carYaw;
    // Normalize to -PI..PI
    while (relAngle > Math.PI) relAngle -= Math.PI * 2;
    while (relAngle < -Math.PI) relAngle += Math.PI * 2;

    const dist = Math.sqrt(dx * dx + dz * dz);
    const distText = dist < 10 ? "CLOSE!" : `${Math.round(dist)}m`;

    // 8-direction arrow using unicode
    let arrow: string;
    if (relAngle > -Math.PI / 8 && relAngle <= Math.PI / 8) arrow = "\u2191"; // up
    else if (relAngle > Math.PI / 8 && relAngle <= 3 * Math.PI / 8) arrow = "\u2197"; // up-right
    else if (relAngle > 3 * Math.PI / 8 && relAngle <= 5 * Math.PI / 8) arrow = "\u2192"; // right
    else if (relAngle > 5 * Math.PI / 8 && relAngle <= 7 * Math.PI / 8) arrow = "\u2198"; // down-right
    else if (relAngle < -Math.PI / 8 && relAngle >= -3 * Math.PI / 8) arrow = "\u2196"; // up-left
    else if (relAngle < -3 * Math.PI / 8 && relAngle >= -5 * Math.PI / 8) arrow = "\u2190"; // left
    else if (relAngle < -5 * Math.PI / 8 && relAngle >= -7 * Math.PI / 8) arrow = "\u2199"; // down-left
    else arrow = "\u2193"; // down (behind)

    this.arrowText.text = `${arrow} ${distText}`;
  }

  // =============================================
  // MAIN UPDATE
  // =============================================
  private update() {
    if (this.gameOver || !this.camera) return;

    const now = performance.now();
    const dt = Math.min((now - this.lastFrameTime) / 16.67, 3); // normalize to ~60fps, cap at 3x
    this.lastFrameTime = now;

    // Timer
    this.timeRemaining -= (dt * 16.67) / 1000;
    if (this.timeRemaining <= 0) { this.triggerEnd(); return; }

    this.timerText.text = `${Math.ceil(this.timeRemaining)}s`;
    this.timerText.color = this.timeRemaining < 10 ? "#ff4444" : "white";

    // --- Controls ---
    let accel = 0;
    let turn = 0;

    // Keyboard
    if (this.keysDown.has("w") || this.keysDown.has("arrowup")) accel += 1;
    if (this.keysDown.has("s") || this.keysDown.has("arrowdown")) accel -= 1;
    if (this.keysDown.has("a") || this.keysDown.has("arrowleft")) turn -= 1;
    if (this.keysDown.has("d") || this.keysDown.has("arrowright")) turn += 1;

    // Touch: gas joystick (Y only) + steer (right drag X)
    if (this.gasValue !== 0) accel += this.gasValue;
    if (this.steerValue !== 0) turn += this.steerValue;

    accel = Math.max(-1, Math.min(1, accel));
    turn = Math.max(-1, Math.min(1, turn));

    // --- Drift physics ---
    // Acceleration
    if (accel > 0) {
      this.carSpeed = Math.min(this.carSpeed + ACCEL * accel * dt, MAX_SPEED);
    } else if (accel < 0) {
      this.carSpeed -= BRAKE_FORCE * Math.abs(accel) * dt;
      if (this.carSpeed < -MAX_SPEED * 0.3) this.carSpeed = -MAX_SPEED * 0.3;
    } else {
      this.carSpeed *= Math.pow(FRICTION, dt);
      if (Math.abs(this.carSpeed) < 0.002) this.carSpeed = 0;
    }

    // Turn rate scales with speed — faster = more responsive + oversteer
    const speedFactor = Math.abs(this.carSpeed) / MAX_SPEED;
    const turnRate = BASE_TURN * (0.5 + speedFactor * 1.5) * dt; // more turn at speed
    if (Math.abs(this.carSpeed) > 0.01) {
      this.carYaw += turn * turnRate * Math.sign(this.carSpeed);
    }

    // When turning at speed, build lateral velocity (drift)
    if (Math.abs(turn) > 0.2 && speedFactor > 0.3) {
      this.carLateral += turn * speedFactor * 0.008 * dt;
    }
    // Drift decays
    this.carLateral *= Math.pow(DRIFT_FACTOR, dt);
    if (Math.abs(this.carLateral) < 0.001) this.carLateral = 0;

    // Forward + lateral movement
    const fwd = new Vector3(Math.sin(this.carYaw), 0, Math.cos(this.carYaw));
    const right = new Vector3(Math.cos(this.carYaw), 0, -Math.sin(this.carYaw));
    const moveX = fwd.x * this.carSpeed * dt + right.x * this.carLateral * dt;
    const moveZ = fwd.z * this.carSpeed * dt + right.z * this.carLateral * dt;

    const newX = this.carPos.x + moveX;
    const newZ = this.carPos.z + moveZ;

    // Collision
    const hw = CAR_WIDTH / 2 + 0.1;
    const hd = CAR_LENGTH / 2 + 0.1;
    let hitX = false, hitZ = false;
    if (!this.collidesWithBuilding(newX, this.carPos.z, hw, hd)) {
      this.carPos.x = newX;
    } else { hitX = true; }
    if (!this.collidesWithBuilding(this.carPos.x, newZ, hw, hd)) {
      this.carPos.z = newZ;
    } else { hitZ = true; }

    if (hitX || hitZ) {
      // Screen shake on collision
      this.shakeAmount = Math.max(this.shakeAmount, Math.abs(this.carSpeed) * 0.5);
      this.carSpeed *= -0.25;
      this.carLateral *= 0.3;
    }

    // City bounds
    const half = CITY_SIZE / 2 - 2;
    this.carPos.x = Math.max(-half, Math.min(half, this.carPos.x));
    this.carPos.z = Math.max(-half, Math.min(half, this.carPos.z));

    // Update car mesh
    this.car.position.copyFrom(this.carPos);
    this.car.rotation.y = this.carYaw;

    // --- Screen shake ---
    let shakeX = 0, shakeY = 0;
    if (this.shakeAmount > 0.002) {
      shakeX = (Math.random() - 0.5) * this.shakeAmount;
      shakeY = (Math.random() - 0.5) * this.shakeAmount * 0.5;
      this.shakeAmount *= Math.pow(SHAKE_DECAY, dt);
    } else { this.shakeAmount = 0; }

    // --- Camera (high top-down with slight offset behind car) ---
    const camBehind = 6;
    const camHeight = 28;
    const camLookAhead = 8;
    const camTarget = this.carPos.add(fwd.scale(camLookAhead));
    const camPos = this.carPos.subtract(fwd.scale(camBehind)).add(new Vector3(shakeX, camHeight + shakeY, 0));
    this.camera.position = Vector3.Lerp(this.camera.position, camPos, 0.08 * dt);
    this.camera.setTarget(Vector3.Lerp(this.camera.getTarget(), camTarget, 0.08 * dt));

    // --- FOV boost at speed ---
    const targetFov = BASE_FOV + speedFactor * SPEED_FOV_BOOST;
    this.camera.fov += (targetFov - this.camera.fov) * 0.05 * dt;

    // --- Speed display ---
    const mph = Math.round(Math.abs(this.carSpeed) / MAX_SPEED * 120);
    this.speedText.text = `${mph} mph`;

    // --- Passenger logic ---
    this.currentTarget = null;
    let foundActive = false;
    for (const p of this.passengers) {
      if (!p.active) continue;
      foundActive = true;

      if (!p.pickedUp) {
        this.currentTarget = p.mesh.position;
        const d = Vector3.Distance(new Vector3(this.carPos.x, 0, this.carPos.z), new Vector3(p.mesh.position.x, 0, p.mesh.position.z));
        if (d < PICKUP_RADIUS && Math.abs(this.carSpeed) < 0.08) {
          p.pickedUp = true;
          p.pickupTime = performance.now();
          p.mesh.visibility = 0;
          this.scene.stopAnimation(p.mesh);
          p.dropoffMarker.visibility = 1;
          const spin = new Animation("spin", "rotation.y", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
          spin.setKeys([{ frame: 0, value: 0 }, { frame: 60, value: Math.PI * 2 }]);
          p.dropoffMarker.animations = [spin];
          this.scene.beginAnimation(p.dropoffMarker, 0, 60, true);
          this.statusText.text = "GO TO DESTINATION";
          this.statusText.color = "#ffaaaa";
          this.currentTarget = p.dropoff;
        }
        break; // only track nearest undelivered
      } else {
        this.currentTarget = p.dropoff;
        const d = Vector3.Distance(new Vector3(this.carPos.x, 0, this.carPos.z), new Vector3(p.dropoff.x, 0, p.dropoff.z));
        if (d < DROPOFF_RADIUS) {
          const elapsed = (performance.now() - p.pickupTime) / 1000;
          const fare = Math.max(FARE_BASE, FARE_BASE + FARE_BONUS_PER_SEC * (20 - elapsed));
          this.score += Math.round(fare);
          this.scoreText.text = `$${this.score}`;
          this.deliveryCount++;

          // Time bonus (decreases slightly with each delivery)
          const bonus = Math.max(5, TIME_BONUS_BASE - this.deliveryCount);
          this.timeRemaining += bonus;

          // Juice
          this.spawnDeliveryParticles(new Vector3(p.dropoff.x, 1, p.dropoff.z));
          this.spawnFloatingText(`+${bonus}s`, "#44ff44");
          this.spawnFloatingText(`+$${Math.round(fare)}`, "#ffcc00");

          p.active = false;
          p.dropoffMarker.dispose();
          p.mesh.dispose();
          this.statusText.text = "PICK UP PASSENGER";
          this.statusText.color = "#aaffaa";
        }
        break;
      }
    }

    if (!foundActive) {
      this.spawnPassengers();
      this.statusText.text = "New passengers arrived!";
    }

    // Direction arrow
    this.updateArrow();

    // --- Floating text animation ---
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      const age = now - (ft.endTime - 1500);
      const t = age / 1500;
      ft.block.top = `${-t * 80}px`;
      ft.block.alpha = 1 - t;
      if (now > ft.endTime) {
        ft.block.dispose();
        this.floatingTexts.splice(i, 1);
      }
    }
  }

  // =============================================
  // END
  // =============================================
  private triggerEnd() {
    this.gameOver = true;
    this.endScore.text = `Total: $${this.score}  |  ${this.deliveryCount} deliveries`;
    this.endPanel.isVisible = true;
    this.gasJoystickContainer.isVisible = false;
  }
}
