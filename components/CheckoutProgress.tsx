const CHECKOUT_STEPS = ["Nama", "Menu", "Ringkasan", "Bayar"] as const;

export type CheckoutStep = (typeof CHECKOUT_STEPS)[number];

interface CheckoutProgressProps {
  readonly currentStep: CheckoutStep;
}

export function CheckoutProgress({ currentStep }: CheckoutProgressProps) {
  const currentIndex = CHECKOUT_STEPS.indexOf(currentStep);
  return (
    <nav aria-label="Langkah pemesanan">
      <ol className="flex items-center gap-2">
        {CHECKOUT_STEPS.map((step, index) => {
          const isReached = index <= currentIndex;
          const isCurrent = index === currentIndex;
          return (
            <li
              key={step}
              className={`flex items-center gap-2 ${index < CHECKOUT_STEPS.length - 1 ? "flex-1" : ""}`}
              aria-current={isCurrent ? "step" : undefined}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full transition-colors duration-mikro ${
                  isReached ? "bg-bara" : "bg-abu/30"
                }`}
              />
              <span className="sr-only">
                Langkah {index + 1} dari {CHECKOUT_STEPS.length}: {step}
                {isCurrent ? ", sedang di sini" : ""}
              </span>
              {index < CHECKOUT_STEPS.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={`h-px flex-1 transition-colors duration-mikro ${index < currentIndex ? "bg-bara" : "bg-abu/30"}`}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
