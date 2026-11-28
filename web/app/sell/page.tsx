import type { Metadata } from "next";
import { Suspense } from "react";

import { SellEntry } from "@/components/sell/SellEntry";
import { Loading } from "@/components/ui/Feedback";

export const metadata: Metadata = {
  title: "Creá tu link de pago · Vaultix",
};

export default function SellPage() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
      {/* The category lives in the URL, only known at request time. */}
      <Suspense fallback={<Loading />}>
        <SellEntry />
      </Suspense>
    </main>
  );
}
