import { Engine } from "@babylonjs/core";

export interface Game {
  name: string;
  description: string;
  color: string; // accent color for the home screen card
  start(engine: Engine, canvas: HTMLCanvasElement, onExit: () => void): void;
  dispose(): void;
}
