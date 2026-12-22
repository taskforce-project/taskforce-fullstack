import { AccountPrivacy } from "@/components/legal/account-privacy"
import { DesktopLegal } from "@/components/legal/desktop-legal"
import { SelfHostedLegal, isSelfHosted } from "@/components/legal/self-hosted-legal"
import { IS_DESKTOP } from "@/lib/desktop"

export const metadata = {
  title: "Privacy Policy - TaskForce",
  description: "How TaskForce collects, uses, and protects your personal data.",
}

export default function PrivacyPolicyPage() {
  // App desktop : les projets restent sur l'ordinateur, seul le compte est en ligne.
  if (IS_DESKTOP) return <DesktopLegal kind="privacy" />
  // Instance auto-hébergée : ses données sont chez son administrateur, sans mesure d'audience du projet.
  if (isSelfHosted()) return <SelfHostedLegal kind="privacy" />
  // Le seul service que TaskForce fait tourner : les comptes.
  return <AccountPrivacy />
}
