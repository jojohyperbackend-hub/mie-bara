import type { NpcMovement, Rect, Vector } from "./physics";

export type BuildingKind = "panggung" | "pameran" | "info" | "toilet" | "musala";

export interface Appearance {
  readonly shirt: string;
  readonly hair: string;
  readonly skin: string;
  readonly hat: string | null;
}

export interface SpokenInteraction {
  readonly point: Vector;
  readonly reach: number;
  readonly speaker: string;
  readonly role: string;
  readonly verb: "Lihat" | "Bicara" | "Duduk";
  readonly lines: readonly string[];
}

export interface BuildingDefinition {
  readonly id: string;
  readonly kind: BuildingKind;
  readonly label: string;
  readonly rect: Rect;
  readonly roof: string;
  readonly wall: string;
  readonly interaction: SpokenInteraction;
}

export interface StandDefinition {
  readonly rect: Rect;
  readonly point: Vector;
  readonly reach: number;
  readonly keeper: string;
  readonly greeting: string;
  readonly closedGreeting: string;
}

export interface NpcDefinition {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly spawn: Vector;
  readonly appearance: Appearance;
  readonly movement: NpcMovement | null;
  readonly lines: readonly string[];
}

export type PropKind = "pohon" | "meja" | "lampu" | "pilar";

export interface PropDefinition {
  readonly kind: PropKind;
  readonly center: Vector;
  readonly collider: Rect;
}

export interface SeatingArea {
  readonly id: string;
  readonly interaction: SpokenInteraction;
}

export interface EventWorldDefinition {
  readonly size: Rect;
  readonly bounds: Rect;
  readonly spawn: Vector;
  readonly playerRadius: number;
  readonly npcRadius: number;
  readonly playerSpeed: number;
  readonly playerAppearance: Appearance;
  readonly paths: readonly Rect[];
  readonly buildings: readonly BuildingDefinition[];
  readonly stand: StandDefinition;
  readonly props: readonly PropDefinition[];
  readonly seating: readonly SeatingArea[];
  readonly npcs: readonly NpcDefinition[];
  readonly lightStrings: readonly (readonly [Vector, Vector])[];
}

function rectAround(center: Vector, width: number, height: number): Rect {
  return { x: center.x - width / 2, y: center.y - height / 2, width, height };
}

function prop(kind: PropKind, x: number, y: number): PropDefinition {
  const colliderSize: Readonly<Record<PropKind, readonly [number, number]>> = {
    pohon: [22, 22],
    meja: [64, 40],
    lampu: [10, 10],
    pilar: [40, 50],
  };
  const [width, height] = colliderSize[kind];
  return { kind, center: { x, y }, collider: rectAround({ x, y }, width, height) };
}

const SKIN_TONES = ["#C99A6E", "#A8714A", "#E0B48C", "#8C5A3C"] as const;

export const EVENT_WORLD: EventWorldDefinition = {
  size: { x: 0, y: 0, width: 1600, height: 1200 },
  bounds: { x: 40, y: 70, width: 1520, height: 1090 },
  spawn: { x: 800, y: 1025 },
  playerRadius: 14,
  npcRadius: 13,
  playerSpeed: 230,
  playerAppearance: { shirt: "#C21E2A", hair: "#1B1512", skin: SKIN_TONES[0], hat: null },
  paths: [
    { x: 760, y: 400, width: 80, height: 800 },
    { x: 140, y: 700, width: 1320, height: 70 },
    { x: 600, y: 380, width: 400, height: 140 },
    { x: 255, y: 360, width: 70, height: 340 },
    { x: 1275, y: 420, width: 70, height: 280 },
    { x: 1365, y: 1010, width: 70, height: 56 },
    { x: 170, y: 1010, width: 70, height: 56 },
    { x: 240, y: 1036, width: 520, height: 24 },
    { x: 840, y: 1036, width: 525, height: 24 },
    { x: 840, y: 950, width: 100, height: 50 },
  ],
  buildings: [
    {
      id: "panggung",
      kind: "panggung",
      label: "PANGGUNG",
      rect: { x: 110, y: 120, width: 360, height: 240 },
      roof: "#1B1512",
      wall: "#3A2F29",
      interaction: {
        point: { x: 290, y: 398 },
        reach: 72,
        speaker: "Panggung Utama",
        role: "Tempat",
        verb: "Lihat",
        lines: ["Panggungnya lagi kosong. Kru masih siap-siap di belakang.", "Sambil nunggu, mampir dulu ke stand Mie Bara di tengah."],
      },
    },
    {
      id: "pameran",
      kind: "pameran",
      label: "PAMERAN",
      rect: { x: 1130, y: 110, width: 360, height: 310 },
      roof: "#6B625A",
      wall: "#857B72",
      interaction: {
        point: { x: 1310, y: 458 },
        reach: 72,
        speaker: "Gedung Pameran",
        role: "Tempat",
        verb: "Lihat",
        lines: ["Pintunya tertutup. Dari jendela kelihatan meja-meja pameran yang masih dirapikan."],
      },
    },
    {
      id: "info",
      kind: "info",
      label: "INFO",
      rect: { x: 880, y: 860, width: 110, height: 80 },
      roof: "#CBA052",
      wall: "#B08A42",
      interaction: {
        point: { x: 935, y: 978 },
        reach: 64,
        speaker: "Pos Info",
        role: "Tempat",
        verb: "Lihat",
        lines: [
          "Cara pesan: datangi stand Mie Bara, sebut namamu, pilih menu, lalu checkout.",
          "Setelah pesan, nomor antrianmu muncul di pojok kanan atas. Bayar pakai QR DANA atau tunai di kasir.",
        ],
      },
    },
    {
      id: "toilet",
      kind: "toilet",
      label: "TOILET",
      rect: { x: 1320, y: 880, width: 160, height: 130 },
      roof: "#857B72",
      wall: "#9C9188",
      interaction: {
        point: { x: 1400, y: 1046 },
        reach: 60,
        speaker: "Toilet Umum",
        role: "Tempat",
        verb: "Lihat",
        lines: ["Toilet umum. Bersih dan wangi, aman."],
      },
    },
    {
      id: "musala",
      kind: "musala",
      label: "MUSALA",
      rect: { x: 120, y: 880, width: 170, height: 130 },
      roof: "#4A3B32",
      wall: "#5E4C41",
      interaction: {
        point: { x: 205, y: 1046 },
        reach: 60,
        speaker: "Musala",
        role: "Tempat",
        verb: "Lihat",
        lines: ["Musala. Lepas alas kaki sebelum masuk ya."],
      },
    },
  ],
  stand: {
    rect: { x: 690, y: 250, width: 220, height: 130 },
    point: { x: 800, y: 425 },
    reach: 82,
    keeper: "Bang Bara",
    greeting: "Halo, selamat datang di Mie Bara! Biar gampang dipanggil pas pesananmu siap, namamu siapa?",
    closedGreeting: "Halo! Kompornya belum nyala nih.",
  },
  props: [
    prop("meja", 532, 580),
    prop("meja", 652, 580),
    prop("meja", 532, 650),
    prop("meja", 652, 650),
    prop("meja", 972, 580),
    prop("meja", 1092, 580),
    prop("meja", 972, 650),
    prop("meja", 1092, 650),
    prop("pohon", 545, 125),
    prop("pohon", 625, 175),
    prop("pohon", 985, 160),
    prop("pohon", 1065, 115),
    prop("pohon", 80, 560),
    prop("pohon", 85, 645),
    prop("pohon", 1520, 560),
    prop("pohon", 1515, 645),
    prop("pohon", 120, 1105),
    prop("pohon", 215, 1130),
    prop("pohon", 1385, 1120),
    prop("pohon", 1480, 1095),
    prop("pohon", 470, 1112),
    prop("pohon", 1130, 1115),
    prop("lampu", 730, 600),
    prop("lampu", 870, 600),
    prop("lampu", 730, 880),
    prop("lampu", 870, 880),
    prop("pilar", 720, 1135),
    prop("pilar", 880, 1135),
  ],
  seating: [
    {
      id: "meja-kiri",
      interaction: {
        point: { x: 592, y: 615 },
        reach: 58,
        speaker: "Area Makan",
        role: "Tempat",
        verb: "Duduk",
        lines: ["Meja masih kosong. Pesan dulu di stand, nanti makan di sini."],
      },
    },
    {
      id: "meja-kanan",
      interaction: {
        point: { x: 1032, y: 615 },
        reach: 58,
        speaker: "Area Makan",
        role: "Tempat",
        verb: "Duduk",
        lines: ["Ada sisa sambal di meja. Kayaknya yang tadi duduk sini pesan level paling pedas."],
      },
    },
  ],
  npcs: [
    {
      id: "darto",
      name: "Pak Darto",
      role: "Satpam",
      spawn: { x: 670, y: 1065 },
      appearance: { shirt: "#2F3A4A", hair: "#2A1F1A", skin: SKIN_TONES[1], hat: "#1F2733" },
      movement: null,
      lines: [
        "Selamat datang! Stand Mie Bara lurus aja ke atas, yang tendanya merah.",
        "Jalan pakai tombol panah atau WASD. Kalau di HP, pakai joystick di kiri bawah.",
      ],
    },
    {
      id: "nadia",
      name: "Kak Nadia",
      role: "MC",
      spawn: { x: 385, y: 410 },
      appearance: { shirt: "#E8651F", hair: "#1B1512", skin: SKIN_TONES[2], hat: null },
      movement: null,
      lines: ["Halo! Panggung lagi istirahat sebentar.", "Mumpung sepi, pesan Mie Bara sekarang biar nggak antre panjang."],
    },
    {
      id: "rio",
      name: "Rio",
      role: "Pengunjung",
      spawn: { x: 300, y: 735 },
      appearance: { shirt: "#3F5A6B", hair: "#2A1F1A", skin: SKIN_TONES[0], hat: null },
      movement: {
        waypoints: [
          { x: 300, y: 735 },
          { x: 700, y: 735 },
          { x: 1210, y: 735 },
          { x: 700, y: 735 },
        ],
        pauseSeconds: 1.6,
        speed: 62,
      },
      lines: [
        "Gue udah pesan, tinggal tunggu nomor dipanggil.",
        "Bayarnya bisa QR DANA atau tunai di kasir. Gampang kok.",
      ],
    },
    {
      id: "sinta",
      name: "Sinta",
      role: "Lagi antre",
      spawn: { x: 735, y: 462 },
      appearance: { shirt: "#CBA052", hair: "#4A3426", skin: SKIN_TONES[2], hat: null },
      movement: null,
      lines: ["Katanya habis pesan ada potongan acak dari bara.", "Semoga dapet yang gede, hehe."],
    },
    {
      id: "bimo",
      name: "Bimo",
      role: "Lagi antre",
      spawn: { x: 692, y: 498 },
      appearance: { shirt: "#6B625A", hair: "#1B1512", skin: SKIN_TONES[3], hat: "#C21E2A" },
      movement: null,
      lines: ["Paket Bara stoknya terbatas. Jangan kelamaan mikir!"],
    },
    {
      id: "ayu",
      name: "Ayu",
      role: "Pengunjung",
      spawn: { x: 592, y: 540 },
      appearance: { shirt: "#7A8A5C", hair: "#2A1F1A", skin: SKIN_TONES[1], hat: null },
      movement: {
        waypoints: [
          { x: 592, y: 540 },
          { x: 462, y: 540 },
          { x: 462, y: 615 },
          { x: 592, y: 615 },
        ],
        pauseSeconds: 2.2,
        speed: 48,
      },
      lines: ["Level pedasnya mantap banget.", "Saran gue: pesan Es Teh juga. Percaya deh."],
    },
    {
      id: "fajar",
      name: "Mas Fajar",
      role: "Pengunjung",
      spawn: { x: 1200, y: 480 },
      appearance: { shirt: "#F4EFE6", hair: "#1B1512", skin: SKIN_TONES[0], hat: null },
      movement: {
        waypoints: [
          { x: 1200, y: 480 },
          { x: 1430, y: 480 },
          { x: 1430, y: 560 },
          { x: 1200, y: 560 },
        ],
        pauseSeconds: 1.8,
        speed: 54,
      },
      lines: ["Gedung pamerannya belum buka. Gue cuma numpang neduh."],
    },
    {
      id: "lia",
      name: "Tante Lia",
      role: "Pengunjung",
      spawn: { x: 1045, y: 965 },
      appearance: { shirt: "#A8473F", hair: "#4A3426", skin: SKIN_TONES[2], hat: null },
      movement: null,
      lines: [
        "Kalau bingung, baca Pos Info di sebelah.",
        "Nomor antrianmu nanti kelihatan di pojok kanan atas. Tinggal tunggu dipanggil.",
      ],
    },
  ],
  lightStrings: [
    [
      { x: 730, y: 600 },
      { x: 870, y: 600 },
    ],
    [
      { x: 730, y: 880 },
      { x: 870, y: 880 },
    ],
    [
      { x: 730, y: 600 },
      { x: 730, y: 880 },
    ],
    [
      { x: 870, y: 600 },
      { x: 870, y: 880 },
    ],
  ],
};

export function collectObstacles(world: EventWorldDefinition): readonly Rect[] {
  return [world.stand.rect, ...world.buildings.map((building) => building.rect), ...world.props.map((item) => item.collider)];
}
