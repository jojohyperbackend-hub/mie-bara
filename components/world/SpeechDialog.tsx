"use client";

import { useEffect, useRef, useState } from "react";

interface SpeechDialogProps {
  readonly speaker: string;
  readonly role: string;
  readonly lines: readonly string[];
  readonly onClose: () => void;
}

export function SpeechDialog({ speaker, role, lines, onClose }: SpeechDialogProps) {
  const [page, setPage] = useState(0);
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  const isLastPage = page >= lines.length - 1;

  useEffect(() => {
    primaryButtonRef.current?.focus();
  }, [page]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.repeat) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "e" || event.key === "E") {
        event.preventDefault();
        if (isLastPage) {
          onClose();
        } else {
          setPage((current) => current + 1);
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
    };
  }, [isLastPage, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialog-dunia-nama"
      aria-describedby="dialog-dunia-isi"
      className="langkah-masuk pointer-events-auto w-full max-w-[440px] rounded-kartu bg-asap p-5 text-arang shadow-modal"
    >
      <div className="flex items-baseline justify-between gap-3">
        <p id="dialog-dunia-nama" className="font-display text-base font-bold">
          {speaker}
        </p>
        <p className="text-xs font-semibold tracking-[0.06em] text-teks-sekunder uppercase">{role}</p>
      </div>
      <p id="dialog-dunia-isi" aria-live="polite" className="mt-2 min-h-[3.2em] text-base">
        {lines[page] ?? ""}
      </p>
      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="angka-tabular text-xs text-teks-sekunder" aria-hidden={lines.length <= 1}>
          {lines.length > 1 ? `${page + 1}/${lines.length}` : ""}
        </span>
        <div className="flex gap-2">
          {isLastPage ? null : (
            <button
              type="button"
              onClick={onClose}
              className="tekan-fisik h-11 cursor-pointer rounded-tombol px-4 text-sm font-semibold text-arang hover:text-bara"
            >
              Tutup
            </button>
          )}
          <button
            ref={primaryButtonRef}
            type="button"
            onClick={() => {
              if (isLastPage) {
                onClose();
              } else {
                setPage((current) => current + 1);
              }
            }}
            className="tekan-fisik h-11 cursor-pointer rounded-tombol bg-arang px-5 text-sm font-semibold text-asap hover:bg-bara"
          >
            {isLastPage ? "Oke" : "Lanjut"}
          </button>
        </div>
      </div>
    </div>
  );
}
