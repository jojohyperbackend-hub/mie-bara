import type { Config } from "tailwindcss";

const tailwindConfig: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    screens: {
      sm: "480px",
      md: "600px",
      lg: "1024px",
      xl: "1440px",
    },
    colors: {
      transparent: "transparent",
      current: "currentColor",
      arang: "var(--color-arang)",
      bara: "var(--color-bara)",
      "bara-gelap": "var(--color-bara-gelap)",
      api: "var(--color-api)",
      asap: "var(--color-asap)",
      abu: "var(--color-abu)",
      mihun: "var(--color-mihun)",
      peringatan: "var(--color-peringatan)",
      permukaan: "var(--color-permukaan)",
      "teks-utama": "var(--color-teks-utama)",
      "teks-sekunder": "var(--color-teks-sekunder)",
      garis: "var(--color-garis)",
      nonaktif: "var(--color-nonaktif)",
    },
    fontFamily: {
      display: ["Unbounded", "Segoe UI", "sans-serif"],
      sans: ["Work Sans", "Segoe UI", "Roboto", "sans-serif"],
    },
    fontSize: {
      xs: ["0.75rem", { lineHeight: "1.5" }],
      sm: ["0.875rem", { lineHeight: "1.55" }],
      base: ["1rem", { lineHeight: "1.6" }],
      lg: ["1.25rem", { lineHeight: "1.5" }],
      xl: ["1.5625rem", { lineHeight: "1.2" }],
      "2xl": ["1.9375rem", { lineHeight: "1.15" }],
      "3xl": ["2.4375rem", { lineHeight: "1.1" }],
      "4xl": ["3.0625rem", { lineHeight: "1.1" }],
      "5xl": ["3.8125rem", { lineHeight: "1.1" }],
      "6xl": ["4.75rem", { lineHeight: "1.1" }],
    },
    fontWeight: {
      normal: "400",
      medium: "500",
      semibold: "600",
      bold: "700",
      black: "900",
    },
    borderRadius: {
      none: "0",
      kasir: "6px",
      input: "8px",
      tombol: "10px",
      kartu: "14px",
      lebar: "16px",
      full: "9999px",
    },
    extend: {
      boxShadow: {
        "kartu-aktif": "0 6px 20px var(--bayangan-bara)",
        modal: "0 18px 48px var(--bayangan-arang)",
      },
      transitionDuration: {
        mikro: "150ms",
        langkah: "250ms",
        modal: "300ms",
      },
      maxWidth: {
        alur: "480px",
        kasir: "1100px",
        teks: "75ch",
      },
    },
  },
};

export default tailwindConfig;
