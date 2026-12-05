"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

interface BackButtonProps {
  readonly href: string;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
}

export function BackButton({ href, ariaLabel, disabled = false }: BackButtonProps) {
  const router = useRouter();

  useEffect(() => {
    router.prefetch(href);
  }, [href, router]);

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        router.push(href);
      }}
      className="tekan-fisik -ml-2 flex h-11 w-fit cursor-pointer items-center gap-2 rounded-tombol px-2 text-sm font-semibold text-arang hover:text-bara disabled:cursor-not-allowed disabled:text-abu"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
        <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Kembali
    </button>
  );
}
