import { Engine, Scene, ArcRotateCamera, Vector3, Color4, HemisphericLight, MeshBuilder, StandardMaterial, Color3, Animation } from "@babylonjs/core";
import { AdvancedDynamicTexture, TextBlock, Button, StackPanel, Control, Rectangle } from "@babylonjs/gui";
import "./style.css";
import type { Game } from "./games/types";
import { EchoLocate } from "./games/echo-locate/index";
import { RushFare } from "./games/rush-fare/index";

const canvas = document.getElementById("renderCanvas") as HTMLCanvasElement;
const engine = new Engine(canvas, true);

// Game registry
const games: Game[] = [
  new EchoLocate(),
  new RushFare(),
];

let activeGame: Game | null = null;

// =============================================
// HOME SCREEN
// =============================================
let homeScene: Scene | null = null;
let homeGUI: AdvancedDynamicTexture | null = null;

function showHome() {
  if (activeGame) {
    activeGame.dispose();
    activeGame = null;
  }
  engine.stopRenderLoop();

  homeScene = new Scene(engine);
  homeScene.clearColor = new Color4(0.03, 0.03, 0.06, 1);

  // Ambient light
  const light = new HemisphericLight("light", new Vector3(0, 1, 0), homeScene);
  light.intensity = 0.3;

  // Slowly rotating decorative shapes
  const cam = new ArcRotateCamera("cam", -Math.PI / 2, Math.PI / 3, 20, Vector3.Zero(), homeScene);
  cam.inputs.clear();

  // Floating shapes background
  const shapeMat = new StandardMaterial("shapeMat", homeScene);
  shapeMat.diffuseColor = new Color3(0.1, 0.15, 0.25);
  shapeMat.emissiveColor = new Color3(0.03, 0.05, 0.08);
  shapeMat.alpha = 0.6;

  for (let i = 0; i < 12; i++) {
    const shape = Math.random() < 0.5
      ? MeshBuilder.CreateBox(`s${i}`, { size: 0.8 + Math.random() * 1.5 }, homeScene)
      : MeshBuilder.CreateSphere(`s${i}`, { diameter: 0.8 + Math.random() * 1.5 }, homeScene);
    shape.position = new Vector3(
      (Math.random() - 0.5) * 16,
      (Math.random() - 0.5) * 8,
      (Math.random() - 0.5) * 16,
    );
    shape.material = shapeMat;

    const spin = new Animation(`spin${i}`, "rotation.y", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
    const speed = 30 + Math.random() * 60;
    spin.setKeys([{ frame: 0, value: 0 }, { frame: speed, value: Math.PI * 2 }]);
    shape.animations = [spin];
    homeScene.beginAnimation(shape, 0, speed, true);
  }

  // Rotate camera slowly
  const camSpin = new Animation("camSpin", "alpha", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
  camSpin.setKeys([{ frame: 0, value: -Math.PI / 2 }, { frame: 600, value: -Math.PI / 2 + Math.PI * 2 }]);
  cam.animations = [camSpin];
  homeScene.beginAnimation(cam, 0, 600, true);

  // GUI overlay
  homeGUI = AdvancedDynamicTexture.CreateFullscreenUI("homeUI", true, homeScene);

  // Title
  const title = new TextBlock("title", "BABYLON ARCADE");
  title.color = "white";
  title.fontSize = 42;
  title.fontWeight = "bold";
  title.height = "60px";
  title.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
  title.paddingTop = "40px";
  title.outlineColor = "rgba(0,150,255,0.4)";
  title.outlineWidth = 2;
  homeGUI.addControl(title);

  const subtitle = new TextBlock("sub", "Choose a game");
  subtitle.color = "rgba(255,255,255,0.5)";
  subtitle.fontSize = 16;
  subtitle.height = "28px";
  subtitle.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
  subtitle.paddingTop = "100px";
  homeGUI.addControl(subtitle);

  // Game cards
  const cardPanel = new StackPanel("cards");
  cardPanel.isVertical = false;
  cardPanel.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
  cardPanel.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
  cardPanel.height = "260px";
  cardPanel.adaptWidthToChildren = true;
  homeGUI.addControl(cardPanel);

  for (const game of games) {
    const card = new Rectangle(`card_${game.name}`);
    card.width = "220px";
    card.height = "240px";
    card.cornerRadius = 16;
    card.color = game.color;
    card.thickness = 2;
    card.background = "rgba(255,255,255,0.06)";
    card.paddingLeft = "12px";
    card.paddingRight = "12px";
    cardPanel.addControl(card);

    const inner = new StackPanel(`inner_${game.name}`);
    inner.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    card.addControl(inner);

    // Color accent bar
    const accent = new Rectangle("accent");
    accent.width = "60px";
    accent.height = "6px";
    accent.cornerRadius = 3;
    accent.background = game.color;
    accent.color = "transparent";
    accent.paddingBottom = "8px";
    inner.addControl(accent);

    const nameText = new TextBlock("name", game.name);
    nameText.color = "white";
    nameText.fontSize = 22;
    nameText.fontWeight = "bold";
    nameText.height = "34px";
    inner.addControl(nameText);

    const descText = new TextBlock("desc", game.description);
    descText.color = "rgba(255,255,255,0.6)";
    descText.fontSize = 12;
    descText.height = "48px";
    descText.textWrapping = true;
    descText.paddingBottom = "12px";
    inner.addControl(descText);

    const playBtn = Button.CreateSimpleButton(`play_${game.name}`, "PLAY");
    playBtn.width = "120px";
    playBtn.height = "40px";
    playBtn.color = "white";
    playBtn.background = game.color;
    playBtn.cornerRadius = 8;
    playBtn.fontSize = 16;
    playBtn.fontWeight = "bold";
    playBtn.onPointerUpObservable.add(() => launchGame(game));
    inner.addControl(playBtn);
  }

  engine.runRenderLoop(() => {
    if (homeScene) homeScene.render();
  });
}

function launchGame(game: Game) {
  engine.stopRenderLoop();

  if (homeGUI) { homeGUI.dispose(); homeGUI = null; }
  if (homeScene) { homeScene.dispose(); homeScene = null; }

  activeGame = game;
  game.start(engine, canvas, showHome);
}

// =============================================
// START
// =============================================
showHome();

window.addEventListener("resize", () => engine.resize());
