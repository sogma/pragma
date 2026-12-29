// The lights a canvas's 3D objects can stand in: what each is called and what
// it is made of. Apart from the stage that draws by them, which loads only
// when an object is changed.
import type { ObjectSetup } from "../../src/protocol/canvasObject.ts";

export interface LightSetup {
  name: string;
  /** The color of its one directional light. */
  key: string;
  /** The color of the room around the object, which its fill comes from. */
  room: string;
  /** Each a color, how bright it is, where it stands and its size. */
  boxes: [string, number, [number, number, number], [number, number, number]][];
}

export const LIGHT_SETUPS: Readonly<Record<ObjectSetup, LightSetup>> = {
  studio: {
    name: "Studio",
    key: "#ffffff",
    room: "#5a5f66",
    boxes: [
      ["#ffffff", 9, [-5, 4, 3], [0.2, 5, 5]],
      ["#dfe9ff", 5, [5, 2, 1], [0.2, 5, 4]],
      ["#ffffff", 6, [0, 6, 0], [6, 0.2, 6]],
    ],
  },
  daylight: {
    name: "Daylight",
    key: "#fff4e0",
    room: "#8fa6bd",
    boxes: [
      ["#cfe4ff", 5, [0, 6, 0], [10, 0.2, 10]],
      ["#fff1d6", 6, [-5, 3, 2], [0.2, 4, 4]],
    ],
  },
  sunset: {
    name: "Sunset",
    key: "#ffb06a",
    room: "#5b3a52",
    boxes: [
      ["#ff8a3c", 9, [-5, 1.2, 2], [0.2, 2.4, 6]],
      ["#6c5cff", 4, [5, 3, -2], [0.2, 4, 6]],
    ],
  },
  neon: {
    name: "Neon",
    key: "#ff5fd2",
    room: "#2b2358",
    boxes: [
      ["#ff2fb9", 16, [-5, 2, 2], [0.2, 5, 1.2]],
      ["#18d8ff", 16, [5, 2, 1], [0.2, 5, 1.2]],
    ],
  },
};
