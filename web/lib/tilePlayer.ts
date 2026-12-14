import type { VolumeChoice } from "./videoPlayer.ts";

/** A sound player for a grid of tiles: one file at a time, played and paused
 * from its tile. Tiles come and go with the scroll, so it keeps the file, and
 * a tile drawn for that file asks it whether it plays. */
export interface TilePlayer {
  /** Plays the file, from where it was paused if it is the one loaded, or
   * pauses it while it plays. */
  toggle(path: string): void;
  /** Pauses the file playing, which a toggle plays on from there. */
  pause(): void;
  /** The file loaded, playing or paused. */
  path(): string | undefined;
  playing(): boolean;
  /** Where the play is, in seconds, and the file's length once it is known. */
  position(): { current: number; duration?: number };
  /** Ends the play and lets the file go. */
  stop(): void;
  dispose(): void;
}

export interface TilePlayerOptions {
  url(path: string): string;
  /** The volume every player shares. */
  volume: VolumeChoice;
  /** The file played, paused, ended or stopped: the tiles show it. */
  changed(): void;
  /** Each frame while the file plays: its tile shows where the play is. */
  progressed(): void;
}

export function createTilePlayer(options: TilePlayerOptions): TilePlayer {
  const audio = document.createElement("audio");
  let loaded: string | undefined;

  const showVolume = () => {
    const { level, muted } = options.volume.get();
    audio.volume = level;
    audio.muted = muted;
  };
  showVolume();
  const stopVolume = options.volume.subscribe(showVolume);
  for (const type of ["play", "pause", "ended"]) audio.addEventListener(type, () => options.changed());

  let frameRequest = 0;
  const tick = () => {
    options.progressed();
    frameRequest = audio.paused ? 0 : requestAnimationFrame(tick);
  };
  audio.addEventListener("play", () => {
    if (frameRequest === 0) frameRequest = requestAnimationFrame(tick);
  });

  const stop = () => {
    if (loaded === undefined) return;
    loaded = undefined;
    cancelAnimationFrame(frameRequest);
    frameRequest = 0;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    options.changed();
  };

  return {
    toggle(path) {
      if (path === loaded && !audio.paused) {
        audio.pause();
        return;
      }
      if (path !== loaded) {
        loaded = path;
        audio.src = options.url(path);
      }
      // A play refused (a format the browser can't decode) leaves the tile
      // showing play, as a pause would.
      audio.play().catch(() => options.changed());
    },
    pause: () => audio.pause(),
    path: () => loaded,
    playing: () => loaded !== undefined && !audio.paused,
    position: () => ({
      current: audio.currentTime,
      ...(Number.isFinite(audio.duration) ? { duration: audio.duration } : {}),
    }),
    stop,
    dispose() {
      stop();
      stopVolume();
    },
  };
}
