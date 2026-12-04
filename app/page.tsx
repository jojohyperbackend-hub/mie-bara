"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { CheckoutProgress } from "../components/CheckoutProgress";
import { StoreClosedNotice } from "../components/StoreClosedNotice";
import { USERNAME_MAX_CHARACTERS, countCharacters, validateUsername } from "../lib/menu";
import { fetchMenuStatus, MENU_STATUS_TIMEOUT_MS } from "../lib/menuStatus";
import { orderDraftActions, useOrderDraft } from "../lib/orderDraft";

const USERNAME_INPUT_ID = "nama-pelanggan";
const USERNAME_HELPER_ID = "nama-pelanggan-bantuan";
const USERNAME_ERROR_ID = "nama-pelanggan-galat";

export default function UsernamePage() {
  const router = useRouter();
  const draft = useOrderDraft();
  const [usernameInput, setUsernameInput] = useState(draft.username);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const characterCount = countCharacters(usernameInput.trim());
  const [closedMessage, setClosedMessage] = useState<string | null>(null);

  useEffect(() => {
    const requestController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      requestController.abort();
    }, MENU_STATUS_TIMEOUT_MS);
    fetchMenuStatus("", requestController.signal)
      .then((snapshot) => {
        if (snapshot !== null) {
          setClosedMessage(snapshot.storeOpen ? null : snapshot.storeClosedMessage);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timeoutHandle);
      });
    return () => {
      clearTimeout(timeoutHandle);
      requestController.abort();
    };
  }, []);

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
      return;
    }
    orderDraftActions.setUsername(validation.username);
    router.push("/menu");
  };

  const describedBy = errorMessage === null ? USERNAME_HELPER_ID : `${USERNAME_HELPER_ID} ${USERNAME_ERROR_ID}`;

  return (
    <main className="langkah-masuk mx-auto flex w-full max-w-alur flex-1 flex-col gap-8 pb-8 pt-4">
      <CheckoutProgress currentStep="Nama" />

      <div className="flex flex-col gap-3">
        <h1 className="font-display text-2xl font-bold text-arang">Siapa namamu?</h1>
        <p className="max-w-teks text-base text-teks-sekunder">
          Nama ini yang dipanggil kasir waktu mie-mu sudah siap diantar.
        </p>
      </div>

      {closedMessage === null ? null : <StoreClosedNotice message={closedMessage} />}

      <form noValidate onSubmit={handleSubmit} className="flex flex-1 flex-col gap-8">
        <div className="flex flex-col gap-2">
          <label htmlFor={USERNAME_INPUT_ID} className="text-sm font-semibold text-arang">
            Nama panggilan
          </label>
          <input
            id={USERNAME_INPUT_ID}
            name="username"
            type="text"
            inputMode="text"
            autoComplete="nickname"
            autoCapitalize="words"
            enterKeyHint="next"
            spellCheck={false}
            maxLength={USERNAME_MAX_CHARACTERS * 2}
            value={usernameInput}
            onChange={handleChange}
            aria-invalid={errorMessage !== null}
            aria-describedby={describedBy}
            placeholder="Contoh: Dimas"
            className={`h-12 w-full rounded-input border-[1.5px] bg-asap px-4 text-base text-arang placeholder:text-abu transition-colors duration-mikro ease-out focus:border-2 focus:border-bara focus:px-[15.5px] ${
              errorMessage === null ? "border-abu" : "border-peringatan"
            }`}
          />
          <div className="flex items-start justify-between gap-4">
            <p id={USERNAME_HELPER_ID} className="text-sm text-teks-sekunder">
              Maksimal {USERNAME_MAX_CHARACTERS} karakter, boleh pakai huruf apa saja.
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

        <div className="sticky bottom-0 mt-auto -mx-[clamp(1rem,4vw,2rem)] bg-asap px-[clamp(1rem,4vw,2rem)] pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 lg:static lg:mx-0 lg:px-0">
          <button
            type="submit"
            className="tekan-fisik h-12 w-full cursor-pointer rounded-tombol bg-bara px-6 text-base font-semibold text-asap hover:bg-bara-gelap"
          >
            Lanjut pilih menu
          </button>
        </div>
      </form>
    </main>
  );
}
