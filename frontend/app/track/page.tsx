'use client';

/** /track?project=...&id=... - the old file page address; forwards to /file. */
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';

export default function OldTrackPage() {
  return (
    <Suspense fallback={<main className="tracks-page" aria-busy="true" />}>
      <Forward />
    </Suspense>
  );
}

function Forward() {
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    router.replace(`/file?${params.toString()}`);
  }, [router, params]);
  return <main className="tracks-page" aria-busy="true" />;
}
