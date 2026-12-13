"use client";

// A link in an empty state. «Subir archivo de costos» is a link to the cost
// file card on Costos: when we are already on that page it opens the file
// picker in the same click instead of a hash link that does nothing.

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import {
  OPEN_COSTS_PICKER_EVENT,
  OPEN_INVOICE_ADD_EVENT,
} from "@/lib/restaurant/costs-picker";

/** Path only: usePathname() has no query string or hash. */
const pathOf = (href: string) => href.split("#")[0].split("?")[0];

export function EmptyActionLink({
  href,
  className,
  opensCostsPicker = false,
  opensInvoiceAdd = false,
  children,
}: {
  href: string;
  className: string;
  /** Costos only: open the cost-file picker here when the page is already open. */
  opensCostsPicker?: boolean;
  /** Costos › Compras: open «Agregar factura» even when the URL does not change. */
  opensInvoiceAdd?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  return (
    <Link
      href={href}
      className={className}
      onClick={(event) => {
        if (opensInvoiceAdd) {
          // Already on this exact URL (same query, same hash): Next does not
          // navigate and the hashchange never fires, so ask Compras directly.
          const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
          if (here === href) {
            event.preventDefault();
            window.dispatchEvent(new CustomEvent(OPEN_INVOICE_ADD_EVENT));
          }
          return;
        }
        if (!opensCostsPicker || pathname !== pathOf(href)) return;
        const detail = { handled: false };
        window.dispatchEvent(
          new CustomEvent(OPEN_COSTS_PICKER_EVENT, { detail })
        );
        if (detail.handled) event.preventDefault();
      }}
    >
      {children}
    </Link>
  );
}
