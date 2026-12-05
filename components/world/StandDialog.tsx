"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { USERNAME_MAX_CHARACTERS, countCharacters, validateUsername } from "../../lib/menu";
import { CheckoutProgress } from "../CheckoutProgress";
import { StoreClosedNotice } from "../StoreClosedNotice";

const USERNAME_INPUT_ID = "nama-pelanggan";
const USERNAME_HELPER_ID = "nama-pelanggan-bantuan";
const USERNAME_ERROR_ID = "nama-pelanggan-galat";

interface StandDialogProps {
  readonly keeper: string;
  readonly greeting: string;
  readonly closedGreeting: string;
  readonly closedMessage: string | null;
  readonly initialName: string;
  readonly onSubmitName: (username: string) => void;
  readonly onClose: () => void;
}

export function StandDialog({ keeper, greeting, closedGreeting, closedMessage, initialName, onSubmitName, onClose }: StandDialogProps) {
  const [usernameInput, setUsernameInput] = useState(initialName);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const characterCount = countCharacters(usernameInput.trim());

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    setUsernameInput(event.target.value);
    if (errorMessage !== null) {
      setErrorMessage(null);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const validation = validateUsername(usernameInput);
    if (!validation.valid) {
      setErrorMessage(validation.message);
      inputRef.current?.focus();
      return;
    }
    onSubmitName(validation.username);
  };

  const describedBy = errorMessage === null ? USERNAME_HELPER_ID : `${USERNAME_HELPER_ID} ${USERNAME_ERROR_ID}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialog-stand-judul"
      aria-describedby="dialog-stand-sapaan"
      className="langkah-masuk pointer-events-auto flex max-h-full w-full max-w-[440px] flex-col gap-5 overflow-y-auto rounded-kartu bg-asap p-5 text-arang shadow-modal"
    >
      <CheckoutProgress currentStep="Nama" />
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-semibold tracking-[0.06em] text-teks-sekunder uppercase">{keeper} · Stand Mie Bara</p>
        <h2 id="dialog-stand-judul" className="font-display text-xl font-bold">
          Siapa namamu?
        </h2>
        <p id="dialog-stand-sapaan" className="text-base text-teks-sekunder">
          {closedMessage === null ? greeting : closedGreeting}
        </p>
      </div>

      {closedMessage === null ? null : <StoreClosedNotice message={closedMessage} />}

      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <label htmlFor={USERNAME_INPUT_ID} className="text-sm font-semibold">
            Nama panggilan
          </label>
          <input
            ref={inputRef}
            id={USERNAME_INPUT_ID}
            name="username"
            type="text"
            inputMode="text"
            autoComplete="nickname"
            autoCapitalize="words"
            enterKeyHint="go"
            spellCheck={false}
            maxLength={USERNAME_MAX_CHARACTERS * 2}
            value={usernameInput}
            onChange={handleChange}
            aria-invalid={errorMessage !== null}
            aria-describedby={describedBy}
            placeholder="Contoh: Dimas"
            className={`h-12 w-full rounded-input border-[1.5px] bg-permukaan px-4 text-base text-arang placeholder:text-abu transition-colors duration-mikro ease-out focus:border-2 focus:border-bara focus:px-[15.5px] ${
              errorMessage === null ? "border-abu" : "border-peringatan"
            }`}
          />
          <div className="flex items-start justify-between gap-4">
            <p id={USERNAME_HELPER_ID} className="text-sm text-teks-sekunder">
              Nama ini yang dipanggil kasir waktu mie-mu siap.
            </p>
            <p
              aria-hidden="true"
              className={`angka-tabular shrink-0 text-sm ${
                characterCount > USERNAME_MAX_CHARACTERS ? "text-peringatan" : "text-teks-sekunder"
              }`}
            >
              {characterCount}/{USERNAME_MAX_CHARACTERS}
            </p>
          </div>
          {errorMessage === null ? null : (
            <p id={USERNAME_ERROR_ID} role="alert" className="flex items-center gap-2 text-sm font-medium text-peringatan">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
                <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 4.5v4.5M8 11.2v.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              {errorMessage}
            </p>
          )}
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <button
            type="button"
            onClick={onClose}
            className="tekan-fisik h-12 shrink-0 cursor-pointer rounded-tombol px-5 text-base font-semibold text-arang hover:text-bara"
          >
            Nanti dulu
          </button>
          <button
            type="submit"
            className="tekan-fisik h-12 shrink-0 cursor-pointer rounded-tombol bg-bara px-6 text-base font-semibold text-asap hover:bg-bara-gelap sm:flex-1"
          >
            Lanjut pilih menu
          </button>
        </div>
      </form>
    </div>
  );
}
