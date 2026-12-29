import * as THREE from "three";
import type { ObjectSetup } from "../../src/protocol/canvasObject.ts";
import { LIGHT_SETUPS } from "./lightSetups.ts";

/** The same room supplies both the shipped reflections and a custom fill. */
export function makeLightRoom(generator: THREE.PMREMGenerator, setup: ObjectSetup, fillColor?: string) {
  const { room, boxes } = LIGHT_SETUPS[setup];
  // A fill color replaces the hue of every surface, keeping its brightness.
  const colorOf = (color: string, power: number) => {
    const lit = new THREE.Color(color).multiplyScalar(power);
    return fillColor
      ? new THREE.Color(fillColor).multiplyScalar(0.2126 * lit.r + 0.7152 * lit.g + 0.0722 * lit.b)
      : lit;
  };
  const walls = new THREE.MeshBasicMaterial({ color: colorOf(room, 1), side: THREE.BackSide });
  const parts = [new THREE.Mesh(new THREE.BoxGeometry(14, 14, 14), walls)];
  for (const [color, power, at, size] of boxes) {
    const lit = new THREE.MeshBasicMaterial({ color: colorOf(color, power) });
    const box = new THREE.Mesh(new THREE.BoxGeometry(...size), lit);
    box.position.set(...at);
    parts.push(box);
  }
  const scene = new THREE.Scene();
  scene.add(...parts);
  try {
    return generator.fromScene(scene, 0.03);
  } finally {
    for (const part of parts) {
      part.geometry.dispose();
      part.material.dispose();
    }
  }
}
