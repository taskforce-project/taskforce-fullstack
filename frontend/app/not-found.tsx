"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ErrorScreen } from "@/components/layout/error-screen";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  const router = useRouter();

  return (
    <ErrorScreen code="404" title="Page not found" text="This page doesn't exist or has moved. Head back to keep going.">
      <Button size="sm" variant="outline" onClick={() => router.back()}>
        Previous page
      </Button>
      <Button asChild size="sm">
        <Link href="/">Home</Link>
      </Button>
    </ErrorScreen>
  );
}
