import Image from "next/image";
import { formatRupiah, type PaymentMethod } from "../lib/menu";

interface QRDisplayProps {
  readonly qrImageUrl: string;
  readonly totalFinal: number;
  readonly queueCode: string;
  readonly paymentMethod: PaymentMethod;
}

function CashPaymentPanel({ totalFinal, queueCode }: { readonly totalFinal: number; readonly queueCode: string }) {
  const formattedTotal = formatRupiah(totalFinal);
  return (
    <section aria-labelledby="bayar-tunai-judul" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 id="bayar-tunai-judul" className="text-lg font-semibold text-arang">
          Bayar tunai di kasir
        </h2>
        <p className="angka-tabular font-display text-3xl font-black text-arang">{formattedTotal}</p>
        <p className="text-sm text-teks-sekunder">Siapkan uang pas kalau bisa, biar antrean cepat jalan.</p>
      </div>
      <ol className="flex flex-col gap-3 text-base text-arang">
        <li className="flex gap-3">
          <span aria-hidden="true" className="angka-tabular font-semibold text-bara">
            1.
          </span>
          <span>
            Datang ke kasir dan sebut nomor antrian <strong className="angka-tabular font-semibold">#{queueCode}</strong>.
          </span>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className="angka-tabular font-semibold text-bara">
            2.
          </span>
          <span>
            Bayar <strong className="angka-tabular font-semibold">{formattedTotal}</strong> tunai.
          </span>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className="angka-tabular font-semibold text-bara">
            3.
          </span>
          <span>Tunggu di meja, mie-mu langsung dibakar setelah kasir mengonfirmasi.</span>
        </li>
      </ol>
    </section>
  );
}

export function QRDisplay({ qrImageUrl, totalFinal, queueCode, paymentMethod }: QRDisplayProps) {
  if (paymentMethod === "tunai") {
    return <CashPaymentPanel totalFinal={totalFinal} queueCode={queueCode} />;
  }
  const formattedTotal = formatRupiah(totalFinal);
  return (
    <section aria-labelledby="bayar-judul" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 id="bayar-judul" className="text-lg font-semibold text-arang">
          Bayar lewat DANA
        </h2>
        <p className="angka-tabular font-display text-3xl font-black text-arang">{formattedTotal}</p>
        <p className="text-sm text-teks-sekunder">Masukkan nominal persis seperti di atas supaya kasir cepat mencocokkan.</p>
      </div>

      <figure className="flex flex-col items-center gap-3">
        <div className="relative w-full max-w-[280px] overflow-hidden rounded-kartu border border-abu/20 bg-asap p-3 aspect-square lg:max-w-[320px]">
          <Image
            src={qrImageUrl}
            alt={`QR pembayaran DANA Mie Bara untuk nominal ${formattedTotal}`}
            width={640}
            height={640}
            priority
            sizes="(min-width: 1024px) 320px, 280px"
            className="h-full w-full object-contain"
          />
        </div>
        <figcaption className="font-display text-xs font-bold tracking-[0.18em] text-abu">Mie Bara</figcaption>
      </figure>

      <ol className="flex flex-col gap-3 text-base text-arang">
        <li className="flex gap-3">
          <span aria-hidden="true" className="angka-tabular font-semibold text-bara">
            1.
          </span>
          <span>Buka aplikasi DANA, lalu pindai QR di atas.</span>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className="angka-tabular font-semibold text-bara">
            2.
          </span>
          <span>
            Isi nominal <strong className="angka-tabular font-semibold">{formattedTotal}</strong>, lalu selesaikan
            pembayaran.
          </span>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className="angka-tabular font-semibold text-bara">
            3.
          </span>
          <span>
            Sebutkan nomor antrian <strong className="angka-tabular font-semibold">#{queueCode}</strong> ke kasir kalau
            dipanggil.
          </span>
        </li>
      </ol>
    </section>
  );
}
