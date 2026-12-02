import { AuthForm } from "@/components/auth/AuthForm";
import { getAdvertisedSignupBonusCredits } from "@/config/pricing";

export default function AuthPage() {
  return <AuthForm signupBonus={getAdvertisedSignupBonusCredits()} />;
}
