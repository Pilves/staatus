import type { ReactNode } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { AuthHeading } from "@/components/auth/auth-heading";
import { LocaleSwitcher } from "@/components/locale-switcher";

export async function AuthShell({
  title,
  description,
  children,
}: {
  /** Omitted when the child renders its own heading (the token pages, `AuthForm`). */
  title?: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh justify-center px-6 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:items-center sm:px-8">
      <div className="w-full max-w-sm">
        <header className="mb-12 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <Link href="/" className="inline-flex min-h-11 items-center rounded-sm text-lg font-semibold underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
            <BrandMark />
          </Link>
          <LocaleSwitcher />
        </header>
        {title && <AuthHeading title={title} description={description} />}
        {children}
      </div>
    </main>
  );
}
