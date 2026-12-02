import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AuthForm } from "@/components/auth/auth-form";
import { AuthShell } from "@/components/auth/auth-shell";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth");
  return { title: t("resetTitle"), description: t("resetDescription"), robots: { index: false, follow: false } };
}

export default async function ResetPasswordPage() {
  const t = await getTranslations("Auth");
  return <AuthShell><AuthForm mode="reset" heading={{ title: t("resetTitle"), description: t("resetDescription") }} /></AuthShell>;
}
