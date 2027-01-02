'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

/** Loads the page anew and keeps what stands in its forms. */
export function ReloadButton({ text }: { text: string }) {
  const router = useRouter();
  const [loading, start] = useTransition();
  return (
    <button type="button" className="secondary" disabled={loading} onClick={() => start(() => router.refresh())}>
      {loading ? 'Đang tải…' : text}
    </button>
  );
}
