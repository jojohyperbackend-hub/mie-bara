import type { Appearance, BuildingDefinition, EventWorldDefinition, NpcDefinition, PropDefinition } from "../../lib/world/eventMap";
import type { WorldTarget } from "../../lib/world/interactions";
import type { Facing, NpcState, Vector } from "../../lib/world/physics";

export const WORLD_COLORS = {
  luar: "#D6CCBB",
  lantai: "#E9E1D3",
  garisLantai: "rgba(107, 98, 90, 0.07)",
  jalan: "#DECBA5",
  tepiJalan: "rgba(107, 98, 90, 0.16)",
  pagar: "#6B625A",
  bayangan: "rgba(27, 21, 18, 0.18)",
  arang: "#1B1512",
  asap: "#EDE7DD",
  bara: "#C21E2A",
  api: "#E8651F",
  mihun: "#CBA052",
  kayu: "#3A2F29",
  kayuTerang: "#5A4334",
  kanopi: "#6F7D4F",
  kanopiTerang: "#84935F",
  kaki: "#2A211C",
  meja: "#D9B877",
  mejaTepi: "#B8954F",
  bangku: "#B9AE9F",
} as const;

const BUILDING_FRONT_HEIGHT = 28;
const UNBOUNDED = "Unbounded, 'Segoe UI', sans-serif";
const WORK_SANS = "'Work Sans', 'Segoe UI', sans-serif";

export interface CharacterPose {
  readonly position: Vector;
  readonly facing: Facing;
  readonly walking: boolean;
}

export interface SceneFrame {
  readonly world: EventWorldDefinition;
  readonly camera: Vector;
  readonly zoom: number;
  readonly pixelRatio: number;
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly timeSeconds: number;
  readonly reducedMotion: boolean;
  readonly storeOpen: boolean;
  readonly player: CharacterPose;
  readonly npcs: readonly { readonly definition: NpcDefinition; readonly state: NpcState }[];
  readonly target: WorldTarget | null;
  readonly touchControls: boolean;
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const safeRadius = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + safeRadius, y);
  context.arcTo(x + width, y, x + width, y + height, safeRadius);
  context.arcTo(x + width, y + height, x, y + height, safeRadius);
  context.arcTo(x, y + height, x, y, safeRadius);
  context.arcTo(x, y, x + width, y, safeRadius);
  context.closePath();
}

function ellipseShadow(context: CanvasRenderingContext2D, x: number, y: number, radiusX: number, radiusY: number): void {
  context.fillStyle = WORLD_COLORS.bayangan;
  context.beginPath();
  context.ellipse(x, y, radiusX, radiusY, 0, 0, Math.PI * 2);
  context.fill();
}

function isLightColor(hex: string): boolean {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return 0.299 * red + 0.587 * green + 0.114 * blue > 150;
}

function drawGround(context: CanvasRenderingContext2D, frame: SceneFrame): void {
  const { world, camera, viewWidth, viewHeight } = frame;
  context.fillStyle = WORLD_COLORS.lantai;
  context.fillRect(world.size.x, world.size.y, world.size.width, world.size.height);
  context.strokeStyle = WORLD_COLORS.garisLantai;
  context.lineWidth = 1;
  const tile = 40;
  const startX = Math.max(world.size.x, Math.floor(camera.x / tile) * tile);
  const endX = Math.min(world.size.x + world.size.width, camera.x + viewWidth);
  const startY = Math.max(world.size.y, Math.floor(camera.y / tile) * tile);
  const endY = Math.min(world.size.y + world.size.height, camera.y + viewHeight);
  context.beginPath();
  for (let x = startX; x <= endX; x += tile) {
    context.moveTo(x, startY);
    context.lineTo(x, endY);
  }
  for (let y = startY; y <= endY; y += tile) {
    context.moveTo(startX, y);
    context.lineTo(endX, y);
  }
  context.stroke();

  world.paths.forEach((path) => {
    context.fillStyle = WORLD_COLORS.jalan;
    context.fillRect(path.x, path.y, path.width, path.height);
  });
  context.strokeStyle = WORLD_COLORS.tepiJalan;
  context.lineWidth = 2;
  world.paths.forEach((path) => {
    context.strokeRect(path.x + 1, path.y + 1, path.width - 2, path.height - 2);
  });

  const { bounds } = world;
  context.strokeStyle = WORLD_COLORS.pagar;
  context.lineWidth = 3;
  context.strokeRect(bounds.x - 8, bounds.y - 8, bounds.width + 16, bounds.height + 16);
  context.fillStyle = WORLD_COLORS.pagar;
  for (let x = bounds.x - 8; x <= bounds.x + bounds.width + 8; x += 48) {
    context.fillRect(x - 3, bounds.y - 12, 6, 8);
    context.fillRect(x - 3, bounds.y + bounds.height + 4, 6, 8);
  }
  for (let y = bounds.y - 8; y <= bounds.y + bounds.height + 8; y += 48) {
    context.fillRect(bounds.x - 12, y - 3, 8, 6);
    context.fillRect(bounds.x + bounds.width + 4, y - 3, 8, 6);
  }
}

function drawBuilding(context: CanvasRenderingContext2D, building: BuildingDefinition): void {
  const { rect } = building;
  ellipseShadow(context, rect.x + rect.width / 2, rect.y + rect.height + 4, rect.width / 2 + 6, 10);
  context.fillStyle = building.roof;
  roundedRect(context, rect.x, rect.y, rect.width, rect.height - BUILDING_FRONT_HEIGHT + 6, 6);
  context.fill();
  context.fillStyle = building.wall;
  context.fillRect(rect.x, rect.y + rect.height - BUILDING_FRONT_HEIGHT, rect.width, BUILDING_FRONT_HEIGHT);
  context.fillStyle = "rgba(27, 21, 18, 0.14)";
  context.fillRect(rect.x, rect.y + rect.height - BUILDING_FRONT_HEIGHT, rect.width, 4);

  const doorX = building.interaction.point.x;
  context.fillStyle = WORLD_COLORS.arang;
  roundedRect(context, doorX - 16, rect.y + rect.height - BUILDING_FRONT_HEIGHT + 6, 32, BUILDING_FRONT_HEIGHT - 6, 4);
  context.fill();

  if (building.kind === "panggung") {
    context.fillStyle = WORLD_COLORS.kayuTerang;
    context.fillRect(rect.x + 24, rect.y + 30, rect.width - 48, rect.height - BUILDING_FRONT_HEIGHT - 60);
    context.fillStyle = WORLD_COLORS.arang;
    [rect.x + 30, rect.x + rect.width - 58].forEach((speakerX) => {
      roundedRect(context, speakerX, rect.y + 44, 28, 40, 4);
      context.fill();
    });
    context.fillStyle = WORLD_COLORS.bara;
    context.fillRect(rect.x, rect.y, rect.width, 10);
  }
  if (building.kind === "pameran") {
    context.fillStyle = "rgba(237, 231, 221, 0.55)";
    for (let windowX = rect.x + 26; windowX < rect.x + rect.width - 40; windowX += 54) {
      context.fillRect(windowX, rect.y + rect.height - BUILDING_FRONT_HEIGHT + 8, 30, 12);
    }
  }

  const textColor = isLightColor(building.roof) ? WORLD_COLORS.arang : WORLD_COLORS.asap;
  context.fillStyle = textColor;
  context.font = `700 ${building.kind === "info" ? 13 : 18}px ${UNBOUNDED}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  const labelY = building.kind === "panggung" ? rect.y + rect.height - BUILDING_FRONT_HEIGHT - 16 : rect.y + (rect.height - BUILDING_FRONT_HEIGHT) / 2;
  context.fillText(building.label, rect.x + rect.width / 2, labelY);
}

function drawStand(context: CanvasRenderingContext2D, frame: SceneFrame): void {
  const { rect } = frame.world.stand;
  const awningHeight = 70;
  ellipseShadow(context, rect.x + rect.width / 2, rect.y + rect.height + 4, rect.width / 2 + 10, 12);

  context.fillStyle = WORLD_COLORS.kayu;
  context.fillRect(rect.x + 6, rect.y + 10, rect.width - 12, rect.height - 10);

  const stripeWidth = 22;
  for (let index = 0; index * stripeWidth < rect.width; index += 1) {
    context.fillStyle = index % 2 === 0 ? WORLD_COLORS.bara : WORLD_COLORS.asap;
    context.fillRect(rect.x + index * stripeWidth, rect.y, Math.min(stripeWidth, rect.width - index * stripeWidth), awningHeight);
  }
  for (let index = 0; index * stripeWidth < rect.width; index += 1) {
    context.fillStyle = index % 2 === 0 ? WORLD_COLORS.bara : WORLD_COLORS.asap;
    context.beginPath();
    context.arc(rect.x + index * stripeWidth + stripeWidth / 2, rect.y + awningHeight, stripeWidth / 2, 0, Math.PI);
    context.fill();
  }
  context.fillStyle = "rgba(27, 21, 18, 0.12)";
  context.fillRect(rect.x, rect.y, rect.width, 6);

  drawCharacter(
    context,
    { position: { x: rect.x + rect.width / 2 + 30, y: rect.y + awningHeight + 34 }, facing: "kiri", walking: false },
    { shirt: WORLD_COLORS.arang, hair: WORLD_COLORS.arang, skin: "#C99A6E", hat: WORLD_COLORS.asap },
    frame.timeSeconds,
    frame.reducedMotion,
    false,
  );

  const counterTop = rect.y + rect.height - 44;
  context.fillStyle = WORLD_COLORS.mihun;
  context.fillRect(rect.x, counterTop, rect.width, 10);
  context.fillStyle = WORLD_COLORS.kayu;
  context.fillRect(rect.x, counterTop + 10, rect.width, 34);
  context.fillStyle = "rgba(237, 231, 221, 0.08)";
  for (let plankY = counterTop + 18; plankY < rect.y + rect.height; plankY += 9) {
    context.fillRect(rect.x + 4, plankY, rect.width - 8, 2);
  }

  const potX = rect.x + 52;
  context.fillStyle = "#857B72";
  context.beginPath();
  context.ellipse(potX, counterTop + 2, 18, 9, 0, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = WORLD_COLORS.arang;
  context.beginPath();
  context.ellipse(potX, counterTop + 1, 13, 6, 0, 0, Math.PI * 2);
  context.fill();
  if (!frame.reducedMotion && frame.storeOpen) {
    for (let puff = 0; puff < 3; puff += 1) {
      const progress = (frame.timeSeconds * 0.45 + puff / 3) % 1;
      context.fillStyle = `rgba(255, 255, 255, ${0.42 * (1 - progress)})`;
      context.beginPath();
      context.arc(potX + Math.sin((progress + puff) * 6) * 5, counterTop - 6 - progress * 34, 5 + progress * 7, 0, Math.PI * 2);
      context.fill();
    }
  }

  const signWidth = 158;
  const signX = rect.x + rect.width / 2 - signWidth / 2;
  const signY = rect.y - 30;
  context.fillStyle = WORLD_COLORS.kayu;
  context.fillRect(signX + 18, signY + 30, 6, 14);
  context.fillRect(signX + signWidth - 24, signY + 30, 6, 14);
  context.fillStyle = WORLD_COLORS.arang;
  roundedRect(context, signX, signY, signWidth, 38, 6);
  context.fill();
  context.fillStyle = WORLD_COLORS.asap;
  context.font = `900 17px ${UNBOUNDED}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("MIE BARA", rect.x + rect.width / 2, signY + 18);
  context.fillStyle = WORLD_COLORS.api;
  context.fillRect(rect.x + rect.width / 2 - 26, signY + 30, 52, 3);

  if (!frame.storeOpen) {
    const boardX = rect.x + rect.width / 2;
    const boardY = counterTop + 26;
    context.fillStyle = WORLD_COLORS.asap;
    roundedRect(context, boardX - 38, boardY - 12, 76, 24, 4);
    context.fill();
    context.fillStyle = WORLD_COLORS.bara;
    context.font = `900 12px ${UNBOUNDED}`;
    context.fillText("TUTUP", boardX, boardY + 1);
  }
}

function drawProp(context: CanvasRenderingContext2D, item: PropDefinition): void {
  const { x, y } = item.center;
  if (item.kind === "pohon") {
    ellipseShadow(context, x, y + 8, 26, 9);
    context.fillStyle = WORLD_COLORS.kayuTerang;
    context.fillRect(x - 5, y - 18, 10, 26);
    context.fillStyle = WORLD_COLORS.kanopi;
    context.beginPath();
    context.arc(x, y - 34, 30, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = WORLD_COLORS.kanopiTerang;
    context.beginPath();
    context.arc(x - 9, y - 42, 15, 0, Math.PI * 2);
    context.fill();
    return;
  }
  if (item.kind === "meja") {
    context.fillStyle = WORLD_COLORS.bangku;
    context.fillRect(x - 30, y - 32, 60, 8);
    context.fillRect(x - 30, y + 24, 60, 8);
    ellipseShadow(context, x, y + 22, 34, 6);
    context.fillStyle = WORLD_COLORS.mejaTepi;
    context.fillRect(x - 32, y - 14, 64, 34);
    context.fillStyle = WORLD_COLORS.meja;
    context.fillRect(x - 32, y - 20, 64, 30);
    return;
  }
  if (item.kind === "lampu") {
    ellipseShadow(context, x, y + 4, 10, 4);
    context.fillStyle = WORLD_COLORS.kayu;
    context.fillRect(x - 3, y - 44, 6, 48);
    context.fillStyle = "rgba(203, 160, 82, 0.28)";
    context.beginPath();
    context.arc(x, y - 48, 14, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = WORLD_COLORS.mihun;
    context.beginPath();
    context.arc(x, y - 48, 6, 0, Math.PI * 2);
    context.fill();
    return;
  }
  const top = item.collider.y - 16;
  ellipseShadow(context, x, item.collider.y + item.collider.height + 2, 26, 7);
  context.fillStyle = WORLD_COLORS.kayu;
  context.fillRect(item.collider.x, top, item.collider.width, item.collider.height + 16);
  context.fillStyle = WORLD_COLORS.bara;
  context.fillRect(item.collider.x - 4, top - 8, item.collider.width + 8, 10);
}

function drawGateBeam(context: CanvasRenderingContext2D, world: EventWorldDefinition): void {
  const pillars = world.props.filter((item) => item.kind === "pilar");
  const left = pillars[0];
  const right = pillars[pillars.length - 1];
  if (left === undefined || right === undefined || left === right) {
    return;
  }
  const beamY = left.collider.y - 46;
  context.fillStyle = WORLD_COLORS.arang;
  roundedRect(context, left.collider.x - 6, beamY, right.collider.x + right.collider.width - left.collider.x + 12, 26, 5);
  context.fill();
  context.fillStyle = WORLD_COLORS.asap;
  context.font = `700 12px ${UNBOUNDED}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("SELAMAT DATANG", (left.center.x + right.center.x) / 2, beamY + 13);
}

export function drawCharacter(
  context: CanvasRenderingContext2D,
  pose: CharacterPose,
  appearance: Appearance,
  timeSeconds: number,
  reducedMotion: boolean,
  isPlayer: boolean,
): void {
  const { x, y } = pose.position;
  const animate = pose.walking && !reducedMotion;
  const cycle = animate ? Math.sin(timeSeconds * 11) : 0;
  const bob = animate ? Math.abs(cycle) * 2 : 0;
  const direction = pose.facing === "kiri" ? -1 : 1;

  if (isPlayer) {
    context.strokeStyle = WORLD_COLORS.api;
    context.lineWidth = 2.5;
    context.beginPath();
    context.ellipse(x, y + 1, 17, 7, 0, 0, Math.PI * 2);
    context.stroke();
  }
  ellipseShadow(context, x, y + 1, 12, 5);

  context.fillStyle = WORLD_COLORS.kaki;
  context.fillRect(x - 7, y - 10 + cycle * 2, 5, 10 - cycle * 2);
  context.fillRect(x + 2, y - 10 - cycle * 2, 5, 10 + cycle * 2);

  context.fillStyle = appearance.shirt;
  roundedRect(context, x - 11, y - 30 - bob, 22, 22, 7);
  context.fill();
  context.fillStyle = appearance.skin;
  context.beginPath();
  context.arc(x - 12, y - 18 - bob - cycle * 2, 3.5, 0, Math.PI * 2);
  context.arc(x + 12, y - 18 - bob + cycle * 2, 3.5, 0, Math.PI * 2);
  context.fill();

  const headY = y - 38 - bob;
  context.fillStyle = appearance.skin;
  context.beginPath();
  context.arc(x, headY, 9.5, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = appearance.hair;
  context.beginPath();
  context.arc(x - direction * 1.5, headY - 1.5, 9.5, Math.PI, Math.PI * 2);
  context.fill();
  context.fillStyle = WORLD_COLORS.arang;
  context.beginPath();
  context.arc(x + direction * 3.5, headY + 1.5, 1.4, 0, Math.PI * 2);
  context.arc(x + direction * 7, headY + 1.5, 1.2, 0, Math.PI * 2);
  context.fill();
  if (appearance.hat !== null) {
    context.fillStyle = appearance.hat;
    context.beginPath();
    context.arc(x, headY - 2, 10, Math.PI, Math.PI * 2);
    context.fill();
    context.fillRect(x + (direction > 0 ? 2 : -12), headY - 3, 10, 3);
  }
}

function drawLightStrings(context: CanvasRenderingContext2D, frame: SceneFrame): void {
  frame.world.lightStrings.forEach(([start, end]) => {
    const startY = start.y - 46;
    const endY = end.y - 46;
    const sag = 16;
    const controlX = (start.x + end.x) / 2;
    const controlY = (startY + endY) / 2 + sag * 2;
    context.strokeStyle = "rgba(27, 21, 18, 0.45)";
    context.lineWidth = 1.2;
    context.beginPath();
    context.moveTo(start.x, startY);
    context.quadraticCurveTo(controlX, controlY, end.x, endY);
    context.stroke();
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const bulbs = Math.max(2, Math.floor(length / 24));
    for (let bulb = 1; bulb < bulbs; bulb += 1) {
      const t = bulb / bulbs;
      const bulbX = (1 - t) * (1 - t) * start.x + 2 * (1 - t) * t * controlX + t * t * end.x;
      const bulbY = (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * controlY + t * t * endY;
      context.fillStyle = bulb % 2 === 0 ? WORLD_COLORS.mihun : WORLD_COLORS.api;
      context.beginPath();
      context.arc(bulbX, bulbY + 3, 3, 0, Math.PI * 2);
      context.fill();
    }
  });
}

function drawTag(context: CanvasRenderingContext2D, centerX: number, bottomY: number, title: string, hint: string | null): void {
  context.font = `600 12px ${WORK_SANS}`;
  const titleWidth = context.measureText(title).width;
  context.font = `700 11px ${WORK_SANS}`;
  const hintWidth = hint === null ? 0 : context.measureText(hint).width + 14;
  const width = titleWidth + hintWidth + 20;
  const height = 24;
  const left = centerX - width / 2;
  const top = bottomY - height;
  context.fillStyle = WORLD_COLORS.arang;
  roundedRect(context, left, top, width, height, 7);
  context.fill();
  context.beginPath();
  context.moveTo(centerX - 5, top + height);
  context.lineTo(centerX + 5, top + height);
  context.lineTo(centerX, top + height + 6);
  context.closePath();
  context.fill();
  context.textBaseline = "middle";
  context.textAlign = "left";
  context.fillStyle = WORLD_COLORS.asap;
  context.font = `600 12px ${WORK_SANS}`;
  context.fillText(title, left + 10, top + height / 2 + 0.5);
  if (hint !== null) {
    const badgeLeft = left + 10 + titleWidth + 8;
    context.fillStyle = WORLD_COLORS.bara;
    roundedRect(context, badgeLeft, top + 4, hintWidth - 6, height - 8, 4);
    context.fill();
    context.fillStyle = WORLD_COLORS.asap;
    context.font = `700 11px ${WORK_SANS}`;
    context.fillText(hint, badgeLeft + 4, top + height / 2 + 0.5);
  }
}

function drawTargetTag(context: CanvasRenderingContext2D, frame: SceneFrame): void {
  const { target } = frame;
  if (target === null) {
    return;
  }
  const hint = frame.touchControls ? target.verb : `E · ${target.verb}`;
  if (target.kind === "stand") {
    drawTag(context, target.point.x, frame.world.stand.rect.y - 40, "Stand Mie Bara", hint);
    return;
  }
  const npc = frame.npcs.find((entry) => entry.definition.id === target.id);
  if (npc !== undefined) {
    drawTag(context, npc.state.position.x, npc.state.position.y - 56, target.title, hint);
    return;
  }
  drawTag(context, target.point.x, target.point.y - 30, target.title, hint);
}

function drawStandPointer(context: CanvasRenderingContext2D, frame: SceneFrame): void {
  const standPoint = frame.world.stand.point;
  const screenX = (standPoint.x - frame.camera.x) * frame.zoom;
  const screenY = (standPoint.y - 60 - frame.camera.y) * frame.zoom;
  const viewWidthPx = frame.viewWidth * frame.zoom;
  const viewHeightPx = frame.viewHeight * frame.zoom;
  const margin = 44;
  if (screenX >= margin && screenX <= viewWidthPx - margin && screenY >= margin && screenY <= viewHeightPx - margin) {
    return;
  }
  const centerX = viewWidthPx / 2;
  const centerY = viewHeightPx / 2;
  const angle = Math.atan2(screenY - centerY, screenX - centerX);
  const scale = Math.min(
    Math.abs((viewWidthPx / 2 - margin) / Math.cos(angle) || Number.POSITIVE_INFINITY),
    Math.abs((viewHeightPx / 2 - margin) / Math.sin(angle) || Number.POSITIVE_INFINITY),
  );
  const pointerX = centerX + Math.cos(angle) * scale;
  const pointerY = centerY + Math.sin(angle) * scale;
  context.save();
  context.translate(pointerX, pointerY);
  context.fillStyle = WORLD_COLORS.bara;
  context.beginPath();
  context.arc(0, 0, 20, 0, Math.PI * 2);
  context.fill();
  context.rotate(angle);
  context.fillStyle = WORLD_COLORS.asap;
  context.beginPath();
  context.moveTo(10, 0);
  context.lineTo(-5, -7);
  context.lineTo(-5, 7);
  context.closePath();
  context.fill();
  context.restore();
}

export function drawScene(context: CanvasRenderingContext2D, frame: SceneFrame): void {
  const scale = frame.pixelRatio * frame.zoom;
  context.setTransform(frame.pixelRatio, 0, 0, frame.pixelRatio, 0, 0);
  context.fillStyle = WORLD_COLORS.luar;
  context.fillRect(0, 0, frame.viewWidth * frame.zoom, frame.viewHeight * frame.zoom);
  context.setTransform(scale, 0, 0, scale, -frame.camera.x * scale, -frame.camera.y * scale);

  drawGround(context, frame);

  type Drawable = { readonly sortY: number; readonly draw: () => void };
  const drawables: Drawable[] = [
    ...frame.world.buildings.map((building) => ({
      sortY: building.rect.y + building.rect.height,
      draw: () => {
        drawBuilding(context, building);
      },
    })),
    {
      sortY: frame.world.stand.rect.y + frame.world.stand.rect.height,
      draw: () => {
        drawStand(context, frame);
      },
    },
    ...frame.world.props.map((item) => ({
      sortY: item.collider.y + item.collider.height,
      draw: () => {
        drawProp(context, item);
      },
    })),
    ...frame.npcs.map((npc) => ({
      sortY: npc.state.position.y,
      draw: () => {
        drawCharacter(
          context,
          { position: npc.state.position, facing: npc.state.facing, walking: npc.state.walking },
          npc.definition.appearance,
          frame.timeSeconds + npc.definition.spawn.x * 0.01,
          frame.reducedMotion,
          false,
        );
      },
    })),
    {
      sortY: frame.player.position.y,
      draw: () => {
        drawCharacter(context, frame.player, frame.world.playerAppearance, frame.timeSeconds, frame.reducedMotion, true);
      },
    },
  ];
  drawables.sort((left, right) => left.sortY - right.sortY).forEach((drawable) => {
    drawable.draw();
  });

  drawGateBeam(context, frame.world);
  drawLightStrings(context, frame);
  drawTargetTag(context, frame);

  context.setTransform(frame.pixelRatio, 0, 0, frame.pixelRatio, 0, 0);
  drawStandPointer(context, frame);
}
