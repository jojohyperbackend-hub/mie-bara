"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { collectObstacles, EVENT_WORLD } from "../../lib/world/eventMap";
import { buildWorldTargets, describePrompt, type SpeechTarget, type WorldTarget } from "../../lib/world/interactions";
import {
  advanceNpc,
  clampInputVector,
  computeCameraOrigin,
  computeZoom,
  createNpcState,
  directionToward,
  findNearestTarget,
  MAX_STEP_SECONDS,
  moveCircle,
  type Facing,
  type NpcState,
  type Vector,
} from "../../lib/world/physics";
import { drawScene } from "./drawWorld";
import { SpeechDialog } from "./SpeechDialog";
import { StandDialog } from "./StandDialog";
import { VirtualJoystick } from "./VirtualJoystick";

const OBSTACLES = collectObstacles(EVENT_WORLD);
const TAP_TARGET_RADIUS = 40;
const ARRIVAL_DISTANCE = 6;
const STUCK_FRAME_LIMIT = 24;
const CAMERA_FOLLOW_RATE = 9;

const MOVE_KEYS: Readonly<Record<string, Vector>> = {
  ArrowUp: { x: 0, y: -1 },
  KeyW: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  KeyS: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  KeyA: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  KeyD: { x: 1, y: 0 },
};

const INTERACT_KEYS: ReadonlySet<string> = new Set(["KeyE", "Enter", "Space"]);

type OpenDialog = { readonly kind: "stand" } | { readonly kind: "ucapan"; readonly target: SpeechTarget } | null;

interface MoveTarget {
  readonly point: Vector;
  readonly targetId: string | null;
  bestDistance: number;
  stuckFrames: number;
}

interface Simulation {
  position: Vector;
  facing: Facing;
  walking: boolean;
  npcStates: Map<string, NpcState>;
  keys: Set<string>;
  joystick: Vector;
  moveTarget: MoveTarget | null;
  time: number;
  camera: Vector | null;
  zoom: number;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

function isActivatableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && ["BUTTON", "A", "SUMMARY"].includes(target.tagName);
}

function keyboardVector(keys: ReadonlySet<string>): Vector {
  let x = 0;
  let y = 0;
  keys.forEach((code) => {
    const direction = MOVE_KEYS[code];
    if (direction !== undefined) {
      x += direction.x;
      y += direction.y;
    }
  });
  return clampInputVector(x, y);
}

function createSimulation(): Simulation {
  return {
    position: EVENT_WORLD.spawn,
    facing: "kanan",
    walking: false,
    npcStates: new Map(EVENT_WORLD.npcs.map((npc) => [npc.id, createNpcState(npc.spawn)] as const)),
    keys: new Set(),
    joystick: { x: 0, y: 0 },
    moveTarget: null,
    time: 0,
    camera: null,
    zoom: 1,
  };
}

interface EventWorldProps {
  readonly storeOpen: boolean;
  readonly closedMessage: string | null;
  readonly initialName: string;
  readonly onSubmitName: (username: string) => void;
}

export function EventWorld({ storeOpen, closedMessage, initialName, onSubmitName }: EventWorldProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simulationRef = useRef<Simulation>(createSimulation());
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const dialogRef = useRef<OpenDialog>(null);
  const [nearest, setNearest] = useState<WorldTarget | null>(null);
  const nearestRef = useRef<WorldTarget | null>(null);
  const [touchControls, setTouchControls] = useState(false);
  const touchControlsRef = useRef(false);
  const reducedMotionRef = useRef(false);
  const storeOpenRef = useRef(storeOpen);
  const [hasMoved, setHasMoved] = useState(false);
  const hasMovedRef = useRef(false);

  useEffect(() => {
    storeOpenRef.current = storeOpen;
  }, [storeOpen]);

  const openDialog = useCallback((next: OpenDialog) => {
    dialogRef.current = next;
    simulationRef.current.keys.clear();
    simulationRef.current.joystick = { x: 0, y: 0 };
    simulationRef.current.moveTarget = null;
    setDialog(next);
  }, []);

  const closeDialog = useCallback(() => {
    dialogRef.current = null;
    setDialog(null);
    containerRef.current?.focus({ preventScroll: true });
  }, []);

  const interactWith = useCallback(
    (target: WorldTarget | null) => {
      if (target === null || dialogRef.current !== null) {
        return;
      }
      openDialog(target.kind === "stand" ? { kind: "stand" } : { kind: "ucapan", target });
    },
    [openDialog],
  );

  useEffect(() => {
    const coarsePointer = window.matchMedia("(pointer: coarse)");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = (): void => {
      touchControlsRef.current = coarsePointer.matches;
      setTouchControls(coarsePointer.matches);
      reducedMotionRef.current = reducedMotion.matches;
    };
    sync();
    coarsePointer.addEventListener("change", sync);
    reducedMotion.addEventListener("change", sync);
    void document.fonts.load("900 17px Unbounded").catch(() => undefined);
    void document.fonts.load("700 18px Unbounded").catch(() => undefined);
    void document.fonts.load("600 12px 'Work Sans'").catch(() => undefined);
    return () => {
      coarsePointer.removeEventListener("change", sync);
      reducedMotion.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (dialogRef.current !== null || isTypingTarget(event.target) || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      if (MOVE_KEYS[event.code] !== undefined) {
        event.preventDefault();
        simulationRef.current.keys.add(event.code);
        simulationRef.current.moveTarget = null;
        return;
      }
      if (INTERACT_KEYS.has(event.code) && !isActivatableTarget(event.target)) {
        event.preventDefault();
        if (!event.repeat) {
          interactWith(nearestRef.current);
        }
      }
    };
    const handleKeyUp = (event: KeyboardEvent): void => {
      simulationRef.current.keys.delete(event.code);
    };
    const clearKeys = (): void => {
      simulationRef.current.keys.clear();
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", clearKeys);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", clearKeys);
    };
  }, [interactWith]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: false }) ?? null;
    if (container === null || canvas === null || context === null) {
      return;
    }
    let cssWidth = 0;
    let cssHeight = 0;
    let pixelRatio = 1;
    const resize = (): void => {
      const bounds = container.getBoundingClientRect();
      cssWidth = Math.max(1, bounds.width);
      cssHeight = Math.max(1, bounds.height);
      pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(cssWidth * pixelRatio);
      canvas.height = Math.round(cssHeight * pixelRatio);
    };
    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);

    let frameHandle = 0;
    let lastFrame = performance.now();

    const step = (seconds: number): void => {
      const simulation = simulationRef.current;
      const keyInput = keyboardVector(simulation.keys);
      let input = keyInput.x !== 0 || keyInput.y !== 0 ? keyInput : simulation.joystick;
      if (input.x !== 0 || input.y !== 0) {
        simulation.moveTarget = null;
      } else if (simulation.moveTarget !== null) {
        const remaining = Math.hypot(
          simulation.moveTarget.point.x - simulation.position.x,
          simulation.moveTarget.point.y - simulation.position.y,
        );
        if (remaining <= ARRIVAL_DISTANCE) {
          simulation.moveTarget = null;
        } else {
          input = directionToward(simulation.position, simulation.moveTarget.point);
          if (remaining < simulation.moveTarget.bestDistance - 0.5) {
            simulation.moveTarget.bestDistance = remaining;
            simulation.moveTarget.stuckFrames = 0;
          } else {
            simulation.moveTarget.stuckFrames += 1;
          }
        }
      }

      const blockers = EVENT_WORLD.npcs.map((npc) => ({
        center: simulation.npcStates.get(npc.id)?.position ?? npc.spawn,
        radius: EVENT_WORLD.npcRadius,
      }));
      const previous = simulation.position;
      simulation.position = moveCircle({
        position: previous,
        delta: { x: input.x * EVENT_WORLD.playerSpeed * seconds, y: input.y * EVENT_WORLD.playerSpeed * seconds },
        radius: EVENT_WORLD.playerRadius,
        obstacles: OBSTACLES,
        blockers,
        bounds: EVENT_WORLD.bounds,
      });
      const movedDistance = Math.hypot(simulation.position.x - previous.x, simulation.position.y - previous.y);
      simulation.walking = movedDistance > 0.05;
      if (Math.abs(input.x) > 0.15) {
        simulation.facing = input.x < 0 ? "kiri" : "kanan";
      }
      if (simulation.walking && !hasMovedRef.current) {
        hasMovedRef.current = true;
        setHasMoved(true);
      }

      if (!reducedMotionRef.current) {
        EVENT_WORLD.npcs.forEach((npc) => {
          const current = simulation.npcStates.get(npc.id) ?? createNpcState(npc.spawn);
          simulation.npcStates.set(npc.id, advanceNpc(current, npc.movement, seconds, simulation.position));
        });
      }

      const target = findNearestTarget(simulation.position, buildWorldTargets(EVENT_WORLD, simulation.npcStates));
      if (target?.id !== nearestRef.current?.id) {
        nearestRef.current = target;
        setNearest(target);
      }
      const pending = simulation.moveTarget;
      if (pending !== null && pending.targetId !== null && target?.id === pending.targetId) {
        simulation.moveTarget = null;
        interactWith(target);
      } else if (pending !== null && pending.stuckFrames > STUCK_FRAME_LIMIT) {
        simulation.moveTarget = null;
      }
    };

    const render = (seconds: number): void => {
      const simulation = simulationRef.current;
      const zoom = computeZoom(cssWidth, cssHeight);
      const viewWidth = cssWidth / zoom;
      const viewHeight = cssHeight / zoom;
      const desiredCamera = computeCameraOrigin(simulation.position, viewWidth, viewHeight, EVENT_WORLD.size);
      const follow = reducedMotionRef.current || simulation.camera === null ? 1 : 1 - Math.exp(-seconds * CAMERA_FOLLOW_RATE);
      const previousCamera = simulation.camera ?? desiredCamera;
      simulation.camera = {
        x: previousCamera.x + (desiredCamera.x - previousCamera.x) * follow,
        y: previousCamera.y + (desiredCamera.y - previousCamera.y) * follow,
      };
      simulation.zoom = zoom;
      drawScene(context, {
        world: EVENT_WORLD,
        camera: simulation.camera,
        zoom,
        pixelRatio,
        viewWidth,
        viewHeight,
        timeSeconds: simulation.time,
        reducedMotion: reducedMotionRef.current,
        storeOpen: storeOpenRef.current,
        player: { position: simulation.position, facing: simulation.facing, walking: simulation.walking },
        npcs: EVENT_WORLD.npcs.map((definition) => ({
          definition,
          state: simulation.npcStates.get(definition.id) ?? createNpcState(definition.spawn),
        })),
        target: dialogRef.current === null ? nearestRef.current : null,
        touchControls: touchControlsRef.current,
      });
    };

    const tick = (now: number): void => {
      const seconds = Math.min(Math.max((now - lastFrame) / 1000, 0), MAX_STEP_SECONDS);
      lastFrame = now;
      simulationRef.current.time += seconds;
      if (dialogRef.current === null) {
        step(seconds);
      } else {
        simulationRef.current.walking = false;
      }
      render(seconds);
      frameHandle = window.requestAnimationFrame(tick);
    };
    frameHandle = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(frameHandle);
      resizeObserver.disconnect();
    };
  }, [interactWith]);

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (dialogRef.current !== null || event.button !== 0) {
      return;
    }
    const simulation = simulationRef.current;
    const camera = simulation.camera;
    const container = containerRef.current;
    if (camera === null || container === null) {
      return;
    }
    const bounds = container.getBoundingClientRect();
    const worldPoint = {
      x: camera.x + (event.clientX - bounds.left) / simulation.zoom,
      y: camera.y + (event.clientY - bounds.top) / simulation.zoom,
    };
    const stand = EVENT_WORLD.stand.rect;
    const tappedStand =
      worldPoint.x >= stand.x && worldPoint.x <= stand.x + stand.width && worldPoint.y >= stand.y - 40 && worldPoint.y <= stand.y + stand.height;
    const targets = buildWorldTargets(EVENT_WORLD, simulation.npcStates);
    const tappedTarget = tappedStand
      ? (targets.find((target) => target.kind === "stand") ?? null)
      : findNearestTarget(
          worldPoint,
          targets.map((target) => ({ ...target, reach: TAP_TARGET_RADIUS })),
        );
    if (tappedTarget !== null && nearestRef.current?.id === tappedTarget.id) {
      interactWith(nearestRef.current);
      return;
    }
    const destination = tappedTarget?.point ?? worldPoint;
    simulation.moveTarget = {
      point: destination,
      targetId: tappedTarget?.id ?? null,
      bestDistance: Math.hypot(destination.x - simulation.position.x, destination.y - simulation.position.y),
      stuckFrames: 0,
    };
    container.focus({ preventScroll: true });
  };

  const promptText = nearest === null ? "" : describePrompt(nearest, touchControls);

  return (
    <div className="relative -mx-[clamp(1rem,4vw,2rem)] flex min-h-[440px] flex-1 overflow-hidden bg-[#D6CCBB] md:mx-0 md:rounded-lebar">
      <div
        ref={containerRef}
        tabIndex={0}
        role="application"
        aria-label="Area event Mie Bara. Jalan dengan tombol panah atau WASD, tekan E untuk bicara atau pesan."
        aria-describedby="dunia-petunjuk"
        onPointerDown={handleCanvasPointerDown}
        className="absolute inset-0 cursor-pointer touch-none outline-none focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-api"
      >
        <canvas ref={canvasRef} aria-hidden="true" className="block h-full w-full" />
      </div>

      <p id="dunia-petunjuk" className="sr-only" aria-live="polite">
        {promptText}
      </p>

      <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
          <div className="flex min-w-0 items-center gap-2 rounded-full bg-arang/85 px-3 py-2 text-sm font-medium text-asap">
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${storeOpen ? "status-berdenyut bg-api" : "bg-abu"}`} />
            <span className="truncate">
              {storeOpen ? (
                <>
                  <span className="sm:hidden">Cari stand Mie Bara</span>
                  <span className="hidden sm:inline">Datangi stand Mie Bara untuk pesan</span>
                </>
              ) : (
                (closedMessage ?? "Stand sedang tutup")
              )}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            openDialog({ kind: "stand" });
          }}
          aria-label="Lewati dunia, langsung isi nama dan pesan"
          className="tekan-fisik pointer-events-auto h-11 shrink-0 cursor-pointer rounded-full bg-asap px-4 text-sm font-semibold text-arang shadow-modal hover:text-bara"
        >
          <span className="sm:hidden">Langsung pesan</span>
          <span className="hidden sm:inline">Lewati, langsung pesan</span>
        </button>
      </div>

      {touchControls ? (
        <>
          <div className="pointer-events-none absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-4">
            <VirtualJoystick
              onChange={(vector) => {
                simulationRef.current.joystick = vector;
                if (vector.x !== 0 || vector.y !== 0) {
                  simulationRef.current.moveTarget = null;
                }
              }}
            />
          </div>
          <button
            type="button"
            disabled={nearest === null}
            onClick={() => {
              interactWith(nearestRef.current);
            }}
            aria-label={nearest === null ? "Tidak ada yang bisa diajak interaksi" : promptText}
            className={`tekan-fisik absolute bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.5rem))] right-5 flex h-20 w-20 cursor-pointer items-center justify-center rounded-full text-sm font-bold shadow-modal disabled:cursor-not-allowed ${
              nearest?.kind === "stand" ? "bg-bara text-asap" : nearest === null ? "bg-arang/45 text-asap/70" : "bg-asap text-arang"
            }`}
          >
            {nearest?.verb ?? "Aksi"}
          </button>
        </>
      ) : (
        <p
          className={`pointer-events-none absolute bottom-3 left-3 rounded-full bg-arang/80 px-3 py-1.5 text-xs font-medium text-asap transition-opacity duration-langkah ${
            hasMoved ? "opacity-0" : "opacity-100"
          }`}
        >
          WASD / panah untuk jalan · klik untuk menuju · E untuk bicara
        </p>
      )}

      {dialog === null ? null : (
        <div className="absolute inset-0 flex items-end justify-center bg-arang/35 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:items-center">
          {dialog.kind === "stand" ? (
            <StandDialog
              keeper={EVENT_WORLD.stand.keeper}
              greeting={EVENT_WORLD.stand.greeting}
              closedGreeting={EVENT_WORLD.stand.closedGreeting}
              closedMessage={storeOpen ? null : closedMessage}
              initialName={initialName}
              onSubmitName={onSubmitName}
              onClose={closeDialog}
            />
          ) : (
            <SpeechDialog speaker={dialog.target.title} role={dialog.target.role} lines={dialog.target.lines} onClose={closeDialog} />
          )}
        </div>
      )}
    </div>
  );
}
