import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthForm } from "@/components/auth/auth-form";
import { AuthShell } from "@/components/auth/auth-shell";
import { signedInWorkspacePath } from "@/lib/auth/page-access";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth");
  return { title: t("forgotTitle"), description: t("forgotDescription") };
}

export default async function ForgotPasswordPage() {
  const workspace = await signedInWorkspacePath();
  if (workspace) redirect(workspace);
  const t = await getTranslations("Auth");
  return <AuthShell title={t("forgotTitle")} description={t("forgotDescription")}><AuthForm mode="forgot" /></AuthShell>;
}
