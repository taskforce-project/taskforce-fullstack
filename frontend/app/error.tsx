"use client";

import { useEffect } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ErrorScreen } from "@/components/layout/error-screen";
import { Button } from "@/components/ui/button";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { reportClientError } from "@/lib/client-logger";

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function ErrorPage({ error, reset }: Readonly<ErrorPageProps>) {
  useEffect(() => {
    // Journalisation serveur (E25) - best-effort.
    reportClientError("error", error.message || "Route error", `error.tsx${error.digest ? " digest=" + error.digest : ""}`, error.stack);
    toast.error("An unexpected error occurred", {
      description: error.message || "Try reloading the page.",
      duration: 6000,
    });
  }, [error]);

  const digest = error.digest;

  return (
    <ErrorScreen
      code="500"
      failed
      title="Unexpected error"
      text="Something went wrong on our end. You can try again or head back to your dashboard."
      reference={digest}
    >
      <Button asChild size="sm" variant="outline">
        <Link href="/">
          <ArrowLeft className="h-4 w-4" />
          Dashboard
        </Link>
      </Button>
      <Button size="sm" onClick={reset}>
        <RefreshCw className="h-4 w-4" />
        Try again
      </Button>
    </ErrorScreen>
  );
}
