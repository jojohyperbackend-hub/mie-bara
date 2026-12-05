import type { EventWorldDefinition } from "./eventMap";
import type { InteractionTarget, NpcState } from "./physics";

export const NPC_TALK_REACH = 58;

export type InteractionVerb = "Pesan" | "Bicara" | "Lihat" | "Duduk";

export interface StandTarget extends InteractionTarget {
  readonly kind: "stand";
  readonly verb: "Pesan";
  readonly title: string;
}

export interface SpeechTarget extends InteractionTarget {
  readonly kind: "ucapan";
  readonly verb: Exclude<InteractionVerb, "Pesan">;
  readonly title: string;
  readonly role: string;
  readonly lines: readonly string[];
}

export type WorldTarget = StandTarget | SpeechTarget;

export function buildWorldTargets(world: EventWorldDefinition, npcStates: ReadonlyMap<string, NpcState>): readonly WorldTarget[] {
  const standTarget: StandTarget = {
    kind: "stand",
    id: "stand",
    point: world.stand.point,
    reach: world.stand.reach,
    verb: "Pesan",
    title: "Stand Mie Bara",
  };
  const placeTargets: SpeechTarget[] = [
    ...world.buildings.map((building) => ({ id: building.id, interaction: building.interaction })),
    ...world.seating,
  ].map((place) => ({
    kind: "ucapan",
    id: place.id,
    point: place.interaction.point,
    reach: place.interaction.reach,
    verb: place.interaction.verb,
    title: place.interaction.speaker,
    role: place.interaction.role,
    lines: place.interaction.lines,
  }));
  const npcTargets: SpeechTarget[] = world.npcs.map((npc) => ({
    kind: "ucapan",
    id: npc.id,
    point: npcStates.get(npc.id)?.position ?? npc.spawn,
    reach: NPC_TALK_REACH,
    verb: "Bicara",
    title: npc.name,
    role: npc.role,
    lines: npc.lines,
  }));
  return [standTarget, ...npcTargets, ...placeTargets];
}

export function describePrompt(target: WorldTarget, touchControls: boolean): string {
  const action = touchControls ? `Tekan tombol ${target.verb}` : `Tekan E untuk ${target.verb.toLowerCase()}`;
  return target.kind === "stand" ? `${action} di Stand Mie Bara` : `${action}: ${target.title}`;
}
