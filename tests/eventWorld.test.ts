import { describe, expect, it } from "vitest";
import { collectObstacles, EVENT_WORLD } from "../lib/world/eventMap";
import { buildWorldTargets, describePrompt, NPC_TALK_REACH } from "../lib/world/interactions";
import {
  advanceNpc,
  circleIntersectsRect,
  clampInputVector,
  computeCameraOrigin,
  computeZoom,
  createNpcState,
  directionToward,
  findNearestTarget,
  isPositionFree,
  moveCircle,
  NPC_STOP_DISTANCE,
  type NpcState,
} from "../lib/world/physics";

const OBSTACLES = collectObstacles(EVENT_WORLD);
const FREE_SPACE = { obstacles: OBSTACLES, blockers: [], bounds: EVENT_WORLD.bounds };

describe("fisika dunia", () => {
  it("input joystick/keyboard dibatasi panjangnya maksimal 1", () => {
    const diagonal = clampInputVector(1, 1);
    expect(diagonal.x).toBeCloseTo(Math.SQRT1_2, 10);
    expect(diagonal.y).toBeCloseTo(Math.SQRT1_2, 10);
    expect(clampInputVector(0.3, 0)).toEqual({ x: 0.3, y: 0 });
    expect(clampInputVector(0, 0)).toEqual({ x: 0, y: 0 });
    expect(clampInputVector(Number.NaN, 1)).toEqual({ x: 0, y: 0 });
  });

  it("lingkaran menabrak kotak dan berhenti di sumbu yang menabrak saja", () => {
    const wall = { x: 100, y: 0, width: 20, height: 200 };
    expect(circleIntersectsRect({ x: 90, y: 50 }, 14, wall)).toBe(true);
    expect(circleIntersectsRect({ x: 80, y: 50 }, 14, wall)).toBe(false);
    const moved = moveCircle({
      position: { x: 80, y: 50 },
      delta: { x: 10, y: 10 },
      radius: 14,
      obstacles: [wall],
      blockers: [],
      bounds: { x: 0, y: 0, width: 400, height: 400 },
    });
    expect(moved).toEqual({ x: 80, y: 60 });
  });

  it("tidak bisa keluar batas dunia atau menembus NPC", () => {
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    expect(moveCircle({ position: { x: 20, y: 50 }, delta: { x: -10, y: 0 }, radius: 14, obstacles: [], blockers: [], bounds })).toEqual({
      x: 20,
      y: 50,
    });
    expect(
      moveCircle({
        position: { x: 20, y: 50 },
        delta: { x: 5, y: 0 },
        radius: 14,
        obstacles: [],
        blockers: [{ center: { x: 50, y: 50 }, radius: 13 }],
        bounds,
      }),
    ).toEqual({ x: 20, y: 50 });
  });

  it("memilih target interaksi terdekat yang masih dalam jangkauan", () => {
    const targets = [
      { id: "jauh", point: { x: 100, y: 0 }, reach: 50 },
      { id: "dekat", point: { x: 30, y: 0 }, reach: 50 },
      { id: "juga", point: { x: 40, y: 0 }, reach: 50 },
    ];
    expect(findNearestTarget({ x: 0, y: 0 }, targets)?.id).toBe("dekat");
    expect(findNearestTarget({ x: 500, y: 0 }, targets)).toBeNull();
  });

  it("kamera mengikuti pemain tapi tidak keluar tepi dunia, dan di tengah kalau dunia lebih kecil", () => {
    const world = { x: 0, y: 0, width: 1000, height: 800 };
    expect(computeCameraOrigin({ x: 500, y: 400 }, 200, 100, world)).toEqual({ x: 400, y: 350 });
    expect(computeCameraOrigin({ x: 10, y: 10 }, 200, 100, world)).toEqual({ x: 0, y: 0 });
    expect(computeCameraOrigin({ x: 990, y: 790 }, 200, 100, world)).toEqual({ x: 800, y: 700 });
    expect(computeCameraOrigin({ x: 0, y: 0 }, 1200, 1000, world)).toEqual({ x: -100, y: -100 });
  });

  it("zoom menyesuaikan ukuran layar dalam batas wajar", () => {
    expect(computeZoom(390, 700)).toBeCloseTo(0.696, 2);
    expect(computeZoom(200, 200)).toBe(0.62);
    expect(computeZoom(2000, 1400)).toBe(1.35);
  });

  it("NPC berjalan ke titik tujuan, berhenti sebentar, lalu lanjut", () => {
    const movement = { waypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }], pauseSeconds: 1, speed: 100 };
    let state: NpcState = createNpcState({ x: 0, y: 0 });
    const farPlayer = { x: 999, y: 999 };
    state = advanceNpc(state, movement, 0.05, farPlayer);
    expect(state).toMatchObject({ waypointIndex: 1, pauseRemaining: 1, walking: false });
    state = advanceNpc(state, movement, 0.5, farPlayer);
    expect(state.pauseRemaining).toBe(0.5);
    state = advanceNpc(state, movement, 0.6, farPlayer);
    state = advanceNpc(state, movement, 0.05, farPlayer);
    expect(state).toMatchObject({ walking: true, facing: "kanan" });
    expect(state.position.x).toBeCloseTo(5, 5);
  });

  it("NPC berhenti dan menoleh saat pemain mendekat, NPC diam juga menoleh", () => {
    const movement = { waypoints: [{ x: 100, y: 0 }], pauseSeconds: 0, speed: 100 };
    const walking = advanceNpc(createNpcState({ x: 0, y: 0 }), movement, 0.05, { x: -NPC_STOP_DISTANCE + 1, y: 0 });
    expect(walking).toMatchObject({ walking: false, facing: "kiri", position: { x: 0, y: 0 } });
    const idle = advanceNpc(createNpcState({ x: 0, y: 0 }), null, 0.05, { x: -60, y: 0 });
    expect(idle.facing).toBe("kiri");
    expect(advanceNpc(createNpcState({ x: 0, y: 0 }), null, 0.05, { x: -999, y: 0 }).facing).toBe("kanan");
  });

  it("arah menuju target dinormalisasi", () => {
    expect(directionToward({ x: 0, y: 0 }, { x: 3, y: 4 })).toEqual({ x: 0.6, y: 0.8 });
    expect(directionToward({ x: 1, y: 1 }, { x: 1, y: 1 })).toEqual({ x: 0, y: 0 });
  });
});

describe("peta event", () => {
  it("titik awal pemain tidak terjebak di dalam bangunan", () => {
    expect(isPositionFree(EVENT_WORLD.spawn, EVENT_WORLD.playerRadius, FREE_SPACE)).toBe(true);
  });

  it("semua titik interaksi bisa didatangi pemain", () => {
    const points = [
      EVENT_WORLD.stand.point,
      ...EVENT_WORLD.buildings.map((building) => building.interaction.point),
      ...EVENT_WORLD.seating.map((area) => area.interaction.point),
    ];
    points.forEach((point) => {
      expect(isPositionFree(point, EVENT_WORLD.playerRadius, FREE_SPACE)).toBe(true);
    });
  });

  it("semua NPC dan jalur jalannya ada di tempat terbuka", () => {
    EVENT_WORLD.npcs.forEach((npc) => {
      [npc.spawn, ...(npc.movement?.waypoints ?? [])].forEach((point) => {
        expect(isPositionFree(point, EVENT_WORLD.npcRadius, FREE_SPACE), `${npc.id} ${point.x},${point.y}`).toBe(true);
      });
    });
  });

  it("pemain bisa berjalan dari gerbang sampai ke depan stand Mie Bara", () => {
    let position = EVENT_WORLD.spawn;
    for (let step = 0; step < 400; step += 1) {
      const direction = directionToward(position, EVENT_WORLD.stand.point);
      position = moveCircle({
        position,
        delta: { x: direction.x * 4, y: direction.y * 4 },
        radius: EVENT_WORLD.playerRadius,
        obstacles: OBSTACLES,
        blockers: [],
        bounds: EVENT_WORLD.bounds,
      });
    }
    expect(Math.hypot(position.x - EVENT_WORLD.stand.point.x, position.y - EVENT_WORLD.stand.point.y)).toBeLessThan(EVENT_WORLD.stand.reach);
  });

  it("id NPC dan bangunan unik, setiap NPC punya dialog", () => {
    const ids = [...EVENT_WORLD.npcs.map((npc) => npc.id), ...EVENT_WORLD.buildings.map((building) => building.id)];
    expect(new Set(ids).size).toBe(ids.length);
    EVENT_WORLD.npcs.forEach((npc) => {
      expect(npc.lines.length).toBeGreaterThan(0);
    });
  });
});

describe("interaksi dunia", () => {
  it("daftar target memuat stand, semua NPC di posisi terkininya, bangunan, dan area makan", () => {
    const states = new Map<string, NpcState>([["rio", createNpcState({ x: 999, y: 735 })]]);
    const targets = buildWorldTargets(EVENT_WORLD, states);
    expect(targets[0]).toMatchObject({ kind: "stand", verb: "Pesan" });
    expect(targets.find((target) => target.id === "rio")).toMatchObject({ point: { x: 999, y: 735 }, reach: NPC_TALK_REACH, verb: "Bicara" });
    expect(targets.find((target) => target.id === "darto")?.point).toEqual(EVENT_WORLD.npcs[0]?.spawn);
    expect(targets).toHaveLength(1 + EVENT_WORLD.npcs.length + EVENT_WORLD.buildings.length + EVENT_WORLD.seating.length);
  });

  it("pemain di depan stand mendapat target stand", () => {
    const targets = buildWorldTargets(EVENT_WORLD, new Map());
    expect(findNearestTarget(EVENT_WORLD.stand.point, targets)?.kind).toBe("stand");
  });

  it("teks petunjuk menyesuaikan kontrol sentuh atau keyboard", () => {
    const targets = buildWorldTargets(EVENT_WORLD, new Map());
    const stand = targets[0];
    const npc = targets.find((target) => target.id === "darto");
    if (stand === undefined || npc === undefined) {
      throw new Error("target tidak ada");
    }
    expect(describePrompt(stand, false)).toBe("Tekan E untuk pesan di Stand Mie Bara");
    expect(describePrompt(npc, true)).toBe("Tekan tombol Bicara: Pak Darto");
  });
});
