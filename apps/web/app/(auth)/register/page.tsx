import type { Metadata } from "next";
import { RegisterForm } from "@/components/auth/register-form";
import { redirectIfAuthenticated } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Create Account | Doctor CRM",
};

export default async function RegisterPage() {
  await redirectIfAuthenticated();
  return <RegisterForm />;
}
