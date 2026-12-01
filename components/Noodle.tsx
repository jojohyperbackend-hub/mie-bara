const NOODLE_STRAND_PATH = "M4 34 C10 18 18 18 22 32 S32 48 38 32 S48 16 54 30 S60 40 62 34";
const NOODLE_DIVIDER_PATH =
  "M0 8 C15 1 25 1 40 8 S65 15 80 8 S105 1 120 8 S145 15 160 8 S185 1 200 8 S225 15 240 8 S265 1 280 8 S305 15 320 8";

const NOODLE_TONE_CLASS: Readonly<Record<NoodleTone, string>> = {
  mihun: "text-mihun",
  asap: "text-asap",
  arang: "text-arang",
};

const NOODLE_SIZE_PX: Readonly<Record<NoodleSize, number>> = {
  tombol: 20,
  halaman: 64,
};

export type NoodleTone = "mihun" | "asap" | "arang";
export type NoodleSize = "tombol" | "halaman";

interface NoodleLoaderProps {
  readonly size: NoodleSize;
  readonly tone: NoodleTone;
  readonly label?: string;
}

export function NoodleLoader({ size, tone, label }: NoodleLoaderProps) {
  const dimension = NOODLE_SIZE_PX[size];
  const strokeWidth = size === "tombol" ? 6 : 3.5;
  return (
    <span
      role={label === undefined ? undefined : "status"}
      aria-label={label}
      className={`inline-flex shrink-0 items-center justify-center ${NOODLE_TONE_CLASS[tone]}`}
    >
      <svg
        width={dimension}
        height={dimension}
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        focusable="false"
        style={{ ["--panjang-mie" as string]: "100" }}
      >
        <path
          className="mie-bergerak"
          d={NOODLE_STRAND_PATH}
          pathLength={100}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

interface NoodleDividerProps {
  readonly tone?: NoodleTone;
}

export function NoodleDivider({ tone = "arang" }: NoodleDividerProps) {
  return (
    <div className={`w-full opacity-40 ${NOODLE_TONE_CLASS[tone]}`} aria-hidden="true">
      <svg className="block h-4 w-full" viewBox="0 0 320 16" preserveAspectRatio="none" fill="none" focusable="false">
        <path
          d={NOODLE_DIVIDER_PATH}
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}
