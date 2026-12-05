export interface Vector {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Circle {
  readonly center: Vector;
  readonly radius: number;
}

export interface InteractionTarget {
  readonly id: string;
  readonly point: Vector;
  readonly reach: number;
}

export type Facing = "kiri" | "kanan";

export interface NpcMovement {
  readonly waypoints: readonly Vector[];
  readonly pauseSeconds: number;
  readonly speed: number;
}

export interface NpcState {
  readonly position: Vector;
  readonly waypointIndex: number;
  readonly pauseRemaining: number;
  readonly facing: Facing;
  readonly walking: boolean;
}

export const NPC_STOP_DISTANCE = 46;
export const NPC_LOOK_DISTANCE = 140;
export const WAYPOINT_ARRIVAL_DISTANCE = 2;
export const MAX_STEP_SECONDS = 0.05;

export function clampInputVector(x: number, y: number): Vector {
  const magnitude = Math.hypot(x, y);
  if (magnitude === 0 || !Number.isFinite(magnitude)) {
    return { x: 0, y: 0 };
  }
  return magnitude > 1 ? { x: x / magnitude, y: y / magnitude } : { x, y };
}

export function circleIntersectsRect(center: Vector, radius: number, rect: Rect): boolean {
  const closestX = Math.max(rect.x, Math.min(center.x, rect.x + rect.width));
  const closestY = Math.max(rect.y, Math.min(center.y, rect.y + rect.height));
  return Math.hypot(center.x - closestX, center.y - closestY) < radius;
}

export function circlesOverlap(center: Vector, radius: number, other: Circle): boolean {
  return Math.hypot(center.x - other.center.x, center.y - other.center.y) < radius + other.radius;
}

function insideBounds(center: Vector, radius: number, bounds: Rect): boolean {
  return (
    center.x - radius >= bounds.x &&
    center.x + radius <= bounds.x + bounds.width &&
    center.y - radius >= bounds.y &&
    center.y + radius <= bounds.y + bounds.height
  );
}

export interface MoveCircleInput {
  readonly position: Vector;
  readonly delta: Vector;
  readonly radius: number;
  readonly obstacles: readonly Rect[];
  readonly blockers: readonly Circle[];
  readonly bounds: Rect;
}

export function isPositionFree(center: Vector, radius: number, input: Omit<MoveCircleInput, "position" | "delta" | "radius">): boolean {
  return (
    insideBounds(center, radius, input.bounds) &&
    !input.obstacles.some((rect) => circleIntersectsRect(center, radius, rect)) &&
    !input.blockers.some((circle) => circlesOverlap(center, radius, circle))
  );
}

export function moveCircle(input: MoveCircleInput): Vector {
  const afterX = { x: input.position.x + input.delta.x, y: input.position.y };
  const resolvedX = input.delta.x !== 0 && isPositionFree(afterX, input.radius, input) ? afterX : input.position;
  const afterY = { x: resolvedX.x, y: resolvedX.y + input.delta.y };
  return input.delta.y !== 0 && isPositionFree(afterY, input.radius, input) ? afterY : resolvedX;
}

export function findNearestTarget<TTarget extends InteractionTarget>(position: Vector, targets: readonly TTarget[]): TTarget | null {
  let nearest: TTarget | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const target of targets) {
    const distance = Math.hypot(position.x - target.point.x, position.y - target.point.y);
    if (distance <= target.reach && distance < nearestDistance) {
      nearest = target;
      nearestDistance = distance;
    }
  }
  return nearest;
}

export function computeCameraOrigin(focus: Vector, viewWidth: number, viewHeight: number, world: Rect): Vector {
  const axis = (focusValue: number, viewSize: number, worldStart: number, worldSize: number): number => {
    if (viewSize >= worldSize) {
      return worldStart - (viewSize - worldSize) / 2;
    }
    return Math.min(Math.max(focusValue - viewSize / 2, worldStart), worldStart + worldSize - viewSize);
  };
  return {
    x: axis(focus.x, viewWidth, world.x, world.width),
    y: axis(focus.y, viewHeight, world.y, world.height),
  };
}

export function computeZoom(viewportWidth: number, viewportHeight: number): number {
  const shortSide = Math.min(viewportWidth, viewportHeight);
  return Math.min(Math.max(shortSide / 560, 0.62), 1.35);
}

export function createNpcState(spawn: Vector): NpcState {
  return { position: spawn, waypointIndex: 0, pauseRemaining: 0, facing: "kanan", walking: false };
}

export function advanceNpc(state: NpcState, movement: NpcMovement | null, seconds: number, player: Vector): NpcState {
  const distanceToPlayer = Math.hypot(player.x - state.position.x, player.y - state.position.y);
  const facePlayer: Facing = player.x < state.position.x ? "kiri" : "kanan";
  if (movement === null || movement.waypoints.length === 0) {
    return { ...state, walking: false, facing: distanceToPlayer <= NPC_LOOK_DISTANCE ? facePlayer : state.facing };
  }
  if (distanceToPlayer <= NPC_STOP_DISTANCE) {
    return { ...state, walking: false, facing: facePlayer };
  }
  if (state.pauseRemaining > 0) {
    return { ...state, walking: false, pauseRemaining: Math.max(0, state.pauseRemaining - seconds) };
  }
  const target = movement.waypoints[state.waypointIndex % movement.waypoints.length] ?? state.position;
  const offsetX = target.x - state.position.x;
  const offsetY = target.y - state.position.y;
  const distance = Math.hypot(offsetX, offsetY);
  const step = movement.speed * Math.min(seconds, MAX_STEP_SECONDS);
  if (distance <= Math.max(step, WAYPOINT_ARRIVAL_DISTANCE)) {
    return {
      position: target,
      waypointIndex: (state.waypointIndex + 1) % movement.waypoints.length,
      pauseRemaining: movement.pauseSeconds,
      facing: state.facing,
      walking: false,
    };
  }
  return {
    position: { x: state.position.x + (offsetX / distance) * step, y: state.position.y + (offsetY / distance) * step },
    waypointIndex: state.waypointIndex,
    pauseRemaining: 0,
    facing: Math.abs(offsetX) < 0.5 ? state.facing : offsetX < 0 ? "kiri" : "kanan",
    walking: true,
  };
}

export function directionToward(from: Vector, to: Vector): Vector {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return distance === 0 ? { x: 0, y: 0 } : { x: (to.x - from.x) / distance, y: (to.y - from.y) / distance };
}
