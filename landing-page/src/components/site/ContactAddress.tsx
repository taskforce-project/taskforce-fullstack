/**
 * L'adresse de contact, comme l'app la donne (desktop-plan-card.tsx) : le lien, puis « Copy address ». Si le
 * presse-papiers refuse, l'adresse se sélectionne entière, pour la copier à la main.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { LINKS } from "@/lib/site";

const COPIED_MS = 2000;
const NOTE = { copied: "Copied", failed: "Couldn't copy it. The address is selected: copy it by hand." } as const;

export default function ContactAddress() {
  const [copy, setCopy] = useState<keyof typeof NOTE | null>(null);
  const address = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = setTimeout(() => setCopy(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(LINKS.email);
      setCopy("copied");
    } catch {
      if (address.current) window.getSelection()?.selectAllChildren(address.current);
      setCopy("failed");
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-center gap-2">
        <a ref={address} href={`mailto:${LINKS.email}`} className="link-inline t-body select-text font-medium">
          {LINKS.email}
        </a>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          title="Copy address"
          aria-label="Copy address"
          onClick={() => void copyAddress()}
        >
          {copy === "copied" ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
        </button>
      </p>
      <span role="status" className="t-small text-muted-foreground">{copy && NOTE[copy]}</span>
    </div>
  );
}
