"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { RARITY_VALUES } from "../lib/discount";
import { formatRupiah } from "../lib/menu";

type RevealPhase = "mengaduk" | "menyala" | "tenang";

interface FireProfile {
  readonly durationMs: number;
  readonly particleCount: number;
  readonly headline: string;
  readonly badgeClassName: string;
}

const SPIN_DURATION_MS = 1100;
const SPIN_TICK_MS = 90;
const NARROW_VIEWPORT_QUERY = "(max-width: 399px)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const NARROW_VIEWPORT_PARTICLE_CAP = 3;

const FIRE_PROFILES: Readonly<Record<number, FireProfile>> = {
  0: {
    durationMs: 2000,
    particleCount: 6,
    headline: "Bara paling langka keluar. Ini rezekimu hari ini.",
    badgeClassName: "bg-arang text-mihun lencana-langka",
  },
  5: {
    durationMs: 1400,
    particleCount: 5,
    headline: "Baranya lagi besar, potongannya lumayan buat kamu.",
    badgeClassName: "bg-bara text-asap border-2 border-bara",
  },
  10: {
    durationMs: 800,
    particleCount: 4,
    headline: "Bara menyala stabil, ada potongan buat kamu.",
    badgeClassName: "bg-asap text-bara border-2 border-bara",
  },
  15: {
    durationMs: 400,
    particleCount: 3,
    headline: "Bara hangat menemani mie-mu, potongannya tetap jalan.",
    badgeClassName: "bg-asap text-abu border-2 border-abu/40",
  },
};

const FALLBACK_FIRE_PROFILE: FireProfile = {
  durationMs: 400,
  particleCount: 3,
  headline: "Potonganmu sudah dihitung.",
  badgeClassName: "bg-asap text-abu border-2 border-abu/40",
};

interface ParticleTrajectory {
  readonly leftPercent: number;
  readonly driftPx: number;
  readonly risePx: number;
  readonly tiltDeg: number;
  readonly delayMs: number;
}

const PARTICLE_TRAJECTORIES: readonly ParticleTrajectory[] = [
  { leftPercent: 34, driftPx: -14, risePx: 130, tiltDeg: -10, delayMs: 0 },
  { leftPercent: 58, driftPx: 10, risePx: 160, tiltDeg: 8, delayMs: 110 },
  { leftPercent: 46, driftPx: -6, risePx: 180, tiltDeg: -4, delayMs: 220 },
  { leftPercent: 66, driftPx: 16, risePx: 120, tiltDeg: 12, delayMs: 60 },
  { leftPercent: 28, driftPx: -18, risePx: 150, tiltDeg: -14, delayMs: 300 },
  { leftPercent: 52, driftPx: 6, risePx: 200, tiltDeg: 4, delayMs: 180 },
];

const PERCENT_FORMAT = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 });

function subscribeToMediaQuery(query: string): (onChange: () => void) => () => void {
  return (onChange) => {
    const mediaQueryList = window.matchMedia(query);
    mediaQueryList.addEventListener("change", onChange);
    return () => {
      mediaQueryList.removeEventListener("change", onChange);
    };
  };
}

const subscribeToReducedMotion = subscribeToMediaQuery(REDUCED_MOTION_QUERY);
const subscribeToNarrowViewport = subscribeToMediaQuery(NARROW_VIEWPORT_QUERY);

function useMediaQuery(query: string, subscribe: (onChange: () => void) => () => void): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function formatDiscountPercent(discountPercent: number): string {
  return `${PERCENT_FORMAT.format(discountPercent)}%`;
}

interface RaritySpinAnimationProps {
  readonly rarity: number;
  readonly discountPercent: number;
  readonly totalBeforeDiscount: number;
  readonly totalFinal: number;
  readonly onRevealComplete: () => void;
}

export function RaritySpinAnimation({
  rarity,
  discountPercent,
  totalBeforeDiscount,
  totalFinal,
  onRevealComplete,
}: RaritySpinAnimationProps) {
  const prefersReducedMotion = useMediaQuery(REDUCED_MOTION_QUERY, subscribeToReducedMotion);
  const isNarrowViewport = useMediaQuery(NARROW_VIEWPORT_QUERY, subscribeToNarrowViewport);
  const [phase, setPhase] = useState<RevealPhase>("mengaduk");
  const [spinIndex, setSpinIndex] = useState(0);
  const onRevealCompleteRef = useRef(onRevealComplete);
  const fireProfile = FIRE_PROFILES[rarity] ?? FALLBACK_FIRE_PROFILE;

  useEffect(() => {
    onRevealCompleteRef.current = onRevealComplete;
  }, [onRevealComplete]);

  useEffect(() => {
    if (phase !== "mengaduk") {
      return undefined;
    }
    const spinDuration = prefersReducedMotion ? 0 : SPIN_DURATION_MS;
    const spinInterval = prefersReducedMotion
      ? null
      : setInterval(() => {
          setSpinIndex((currentIndex) => (currentIndex + 1) % RARITY_VALUES.length);
        }, SPIN_TICK_MS);
    const stopTimeout = setTimeout(() => {
      setPhase("menyala");
    }, spinDuration);
    return () => {
      if (spinInterval !== null) {
        clearInterval(spinInterval);
      }
      clearTimeout(stopTimeout);
    };
  }, [phase, prefersReducedMotion]);

  useEffect(() => {
    if (phase !== "menyala") {
      return undefined;
    }
    const settleTimeout = setTimeout(() => {
      setPhase("tenang");
      onRevealCompleteRef.current();
    }, fireProfile.durationMs);
    return () => {
      clearTimeout(settleTimeout);
    };
  }, [phase, fireProfile.durationMs]);

  const isSpinning = phase === "mengaduk";
  const displayedRarity = isSpinning ? (RARITY_VALUES[spinIndex] ?? rarity) : rarity;
  const particleCount = isNarrowViewport
    ? Math.min(fireProfile.particleCount, NARROW_VIEWPORT_PARTICLE_CAP)
    : fireProfile.particleCount;
  const savedAmount = totalBeforeDiscount - totalFinal;
  const hasSavings = savedAmount > 0;
  const fireStageStyle = {
    "--ukuran-api": "clamp(240px, 62vw, 400px)",
    "--durasi-api": `${fireProfile.durationMs}ms`,
  } as CSSProperties;

  return (
    <section aria-labelledby="hasil-bara-judul" className="flex flex-col items-center text-center">
      <div
        className={`relative flex w-full max-h-[60vh] items-end justify-center overflow-hidden ${
          phase === "tenang" ? "h-auto pt-4" : "h-56 md:h-64"
        }`}
      >
        {phase === "menyala" ? (
          <div className="api-panggung" style={fireStageStyle} aria-hidden="true">
            <span className="api-lidah api-lidah-luar" />
            <span className="api-lidah api-lidah-dalam" />
            {PARTICLE_TRAJECTORIES.slice(0, particleCount).map((trajectory) => (
              <span
                key={`${trajectory.leftPercent}-${trajectory.delayMs}`}
                className="api-percik"
                style={
                  {
                    left: `${trajectory.leftPercent}%`,
                    animationDelay: `${trajectory.delayMs}ms`,
                    "--geser-percik": `${trajectory.driftPx}px`,
                    "--tinggi-percik": `${trajectory.risePx}px`,
                    "--miring-percik": `${trajectory.tiltDeg}deg`,
                    "--durasi-percik": `${Math.max(400, fireProfile.durationMs - trajectory.delayMs)}ms`,
                  } as CSSProperties
                }
              />
            ))}
          </div>
        ) : null}
        <div
          role="img"
          aria-label={isSpinning ? "Rarity sedang diundi" : `Rarity ${rarity}`}
          className={`relative z-10 mb-6 flex h-16 w-16 flex-col items-center justify-center rounded-full md:h-20 md:w-20 ${
            isSpinning ? "bg-arang text-asap" : `lencana-masuk ${fireProfile.badgeClassName}`
          }`}
        >
          <span className="angka-tabular font-display text-xl font-black leading-none">{displayedRarity}</span>
          <span className="mt-1 text-xs font-medium leading-none">rarity</span>
        </div>
      </div>

      {isSpinning ? (
        <p id="hasil-bara-judul" className="font-display text-xl font-bold text-arang">
          Mengaduk bara…
        </p>
      ) : (
        <div className="hasil-muncul flex flex-col items-center gap-3">
          <h1
            id="hasil-bara-judul"
            className="font-display font-black leading-[1.1] text-bara"
            style={{ fontSize: "clamp(2.5rem, 8vw, 4.75rem)" }}
          >
            {hasSavings ? `Diskon ${formatDiscountPercent(discountPercent)}` : "Harga normal"}
          </h1>
          <p className="max-w-teks text-base text-teks-sekunder">
            {hasSavings
              ? fireProfile.headline
              : discountPercent === 0
                ? "Harga Paket Bara sudah spesial, jadi tidak ikut potongan acak."
                : "Bara kali ini cuma hangat, potongannya belum sampai Rp100."}
          </p>
          {hasSavings ? (
            <p className="text-sm text-teks-sekunder">
              Hemat <span className="angka-tabular font-semibold text-arang">{formatRupiah(savedAmount)}</span> dari harga
              awal <span className="angka-tabular">{formatRupiah(totalBeforeDiscount)}</span>.
            </p>
          ) : (
            <p className="text-sm text-teks-sekunder">
              Kamu bayar <span className="angka-tabular font-semibold text-arang">{formatRupiah(totalFinal)}</span>, sama
              dengan harga menu.
            </p>
          )}
        </div>
      )}

      <p className="sr-only" aria-live="polite">
        {isSpinning
          ? ""
          : hasSavings
            ? `Kamu dapat diskon ${formatDiscountPercent(discountPercent)}. Total bayar ${formatRupiah(totalFinal)}.`
            : `Kali ini tanpa potongan. Total bayar ${formatRupiah(totalFinal)}.`}
      </p>
    </section>
  );
}
