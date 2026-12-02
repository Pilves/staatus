import type { Metadata } from "next";
import { GoogleLogo } from "@phosphor-icons/react/dist/ssr";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthForm } from "@/components/auth/auth-form";
import { AuthShell } from "@/components/auth/auth-shell";
import { icon } from "@/components/icon";
import { ClearShiftSnapshot } from "@/components/pwa/shift-snapshot";
import { consentReturnPath, isGoogleSignInConfigured } from "@/lib/auth/google";
import { signedInWorkspacePath } from "@/lib/auth/page-access";
import { getRequestTenantContext } from "@/lib/tenant/context";
import motion from "@/components/auth/auth-motion.module.css";

// The Google callback has no page of its own; it sends people back here with
// the one thing that went wrong. Anything else in the query is ignored.
const GOOGLE_ERRORS: Record<string, string> = {
  no_account: "googleNoAccount",
  unverified_email: "googleUnverifiedEmail",
  failed: "googleFailed",
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth");
  const admin = (await getRequestTenantContext()).kind === "admin";
  return { title: t("loginTitle"), description: t(admin ? "adminLoginDescription" : "loginDescription") };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[] }>;
}) {
  const { error, next: requested } = await searchParams;
  // Only the AI-app consent screen asks to be returned to (ADR 0069); any
  // other `next` is ignored, so the page can never be turned into a redirector.
  const next = consentReturnPath(requested) ?? undefined;
  // Already signed in here: the workspace, not a second sign-in form.
  const workspace = await signedInWorkspacePath();
  if (workspace) redirect(next ?? workspace);
  const t = await getTranslations("Auth");
  const tl = await getTranslations("Login");
  const message = typeof error === "string" ? GOOGLE_ERRORS[error] : undefined;
  // The admin host signs in platform administrators only (Google included:
  // `authorizeIdentity` admits them there), never a workplace's staff.
  const admin = (await getRequestTenantContext()).kind === "admin";

  return (
    <AuthShell title={t("loginTitle")} description={admin ? t("adminLoginDescription") : undefined}>
      {/* A session that expired never ran sign-out; the offline copy goes here too. */}
      <ClearShiftSnapshot />
      <div className={admin ? undefined : "mt-8"}><AuthForm mode="login" next={next} /></div>
      <p className="mt-6 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{tl(admin ? "adminOnly" : "inviteOnly")}</p>
      {isGoogleSignInConfigured() && (
        <div className="mt-8 border-t border-zinc-300 pt-8 dark:border-zinc-700">
          {message && (
            <p role="alert" className="mb-4 text-sm leading-6 text-red-700 dark:text-red-300">{t(message)}</p>
          )}
          <a
            href={next ? `/api/auth/google?next=${encodeURIComponent(next)}` : "/api/auth/google"}
            className={`flex min-h-12 w-full touch-manipulation select-none items-center justify-center gap-2 rounded-[6px] border border-zinc-500 px-4 py-3 text-base font-medium hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent ${motion.press}`}
          >
            <GoogleLogo size={20} {...icon} />
            {t("continueWithGoogle")}
          </a>
        </div>
      )}
    </AuthShell>
  );
}
