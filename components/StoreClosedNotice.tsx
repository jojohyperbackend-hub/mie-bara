interface StoreClosedNoticeProps {
  readonly message: string;
}

export function StoreClosedNotice({ message }: StoreClosedNoticeProps) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-kartu bg-arang px-4 py-4 text-asap">
      <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-api" />
      <div className="flex flex-col gap-1">
        <p className="font-display text-base font-bold">{message}</p>
        <p className="text-sm text-asap/75">Pemesanan sedang ditutup. Menu masih bisa kamu lihat, checkout dibuka lagi nanti.</p>
      </div>
    </div>
  );
}
