import { ButtonLink } from "@/components/ui/Button";
import { PageIntro } from "@/components/ui/Feedback";
import { sellHref } from "@/lib/sell";

import { CategoryEyebrow } from "./CategoryEyebrow";

/** `/sell?category=cs2` until the CS2 form lands (06 W-12). */
export function Cs2SellPlaceholder() {
  return (
    <div className="flex max-w-xl flex-col gap-8">
      <PageIntro eyebrow={<CategoryEyebrow label="Skin de CS2" />} title="Skins de CS2, muy pronto">
        Vas a poder elegir un ítem de tu inventario de Steam y cobrarlo con pago protegido. Mientras tanto, podés vender un
        producto.
      </PageIntro>
      <div className="flex flex-col gap-3 sm:flex-row">
        <ButtonLink href={sellHref("physical")}>Vendé un producto</ButtonLink>
        <ButtonLink href="/sell" variant="secondary">
          Volvé a elegir
        </ButtonLink>
      </div>
    </div>
  );
}
