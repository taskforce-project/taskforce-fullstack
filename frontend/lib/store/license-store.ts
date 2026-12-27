import { create } from "zustand"
import { createJSONStorage, persist } from "zustand/middleware"

import { getLicenseStatus, type LicenseStatus } from "../api/license-service"
import { isPaidTeam } from "../desktop-billing"
import {
  desktopBridge,
  IS_DESKTOP,
  readLicenseRefresh,
  readBillingPrices,
  type DesktopBillingPrices,
  type DesktopBillingResult,
  type DesktopCheckoutChoice,
  type DesktopLicenseRefresh,
} from "../desktop"

// ---------------------------------------------------------------------------
// Store de la licence de l'app desktop (le CEO, 06/12/2026 : gratuit pour une personne seule, payant pour une équipe).
// Le backend local dit ce que vaut la licence du poste ; hors de l'app desktop, il n'y en a pas.
// Erreurs avalées (renvoie null), l'appelant branche sur le retour.
// ---------------------------------------------------------------------------

/**
 * Ce qu'une relecture demandée par la personne a donné : l'offre à jour, le service muet, trop de demandes, ou la session
 * de l'app fermée en ligne (la coque détache alors le compte de cet ordinateur).
 */
export type PlanCheck = "current" | "unreachable" | "limited" | "ended"

interface LicenseStore {
  /** La licence du poste ; `null` tant qu'elle n'est pas lue. */
  status: LicenseStatus | null
  /** La dernière lecture a échoué (le backend local n'a pas répondu) ; une lecture réussie l'efface. */
  failed: boolean
  /** Le bandeau sans échéance (l'offre perdue hors ligne, l'horloge) a été fermé pour cette session de l'app. */
  noticeDismissed: boolean
  /** Les bandeaux fermés, retenus d'un lancement à l'autre par leur clé (`noticeKey`) : l'état, sa date, la phase. */
  dismissed: string[]
  /** Une page de Stripe s'ouvre dans le navigateur (le paiement, le portail). */
  opening: boolean
  /** Ce qui a empêché la dernière page de Stripe de s'ouvrir, dit pour la personne ; la demande suivante l'efface. */
  billingError: string | null
  /**
   * La raison que le service a nommée pour ce refus, avec `billingError` : `TOO_FEW_SEATS` fait marquer le champ des
   * sièges par le dialogue.
   */
  billingRefusal: string | null
  /**
   * Le paiement de l'équipe : attendu dans le navigateur (la licence se relit, cf. {@link PAYMENT_POLL_MS}), reçu (la
   * licence de l'équipe payée est là), pas encore arrivé au bout de l'attente (cf. {@link PAYMENT_WAIT_MS}), ou fait
   * mais pas encore confirmé : le service refuse une autre page tant qu'il n'a pas reçu l'abonnement de la précédente.
   * Fait sans être confirmé, la licence se relit comme pendant l'attente, et pour le même quart d'heure ; passé ce
   * quart d'heure, la confirmation tarde (`unconfirmed`) : la licence ne se relit plus qu'à la demande, et la vue dit à
   * qui écrire.
   */
  payment: "idle" | "waiting" | "received" | "late" | "confirming" | "unconfirmed"
  /** Relire la licence, une fois, pendant l'attente ou après elle. */
  checking: boolean
  /** Ce que coûte un siège, tel que Stripe le facture ; `null` tant qu'il n'est pas lu, ou que le service ne le dit pas. */
  prices: DesktopBillingPrices | null
  /** Les prix ont été demandés et la réponse est là, qu'elle en donne ou non. */
  pricesRead: boolean

  load: () => Promise<LicenseStatus | null>
  /**
   * Relit la licence quand elle a pu changer : la coque l'a relue en ligne, tout de suite ; la fenêtre revient au premier
   * plan (une date a pu passer), une minute au moins après la lecture précédente (cf. {@link REREAD_AFTER_MS}). L'horloge
   * reculée se relit à chaque retour : la personne la remet à l'heure, puis revient voir. Pendant l'attente d'un paiement,
   * et le quart d'heure qui suit l'ouverture du portail de Stripe (cf. {@link PORTAL_WATCH_MS}), chaque retour relit la
   * licence en ligne, à {@link PAYMENT_BACK_GAP_MS} au moins de la relecture précédente ; s'il ne montre rien de nouveau,
   * une autre suit {@link FOLLOW_UP_MS} après. Le bouton « Return to TaskForce » d'une page de Stripe relit l'offre en
   * ligne de même, à tout moment. Rend de quoi arrêter.
   */
  watch: () => () => void
  /** Ferme le bandeau : retenu par sa clé, ou jusqu'au prochain lancement sans clé. */
  dismissNotice: (key: string | null) => void
  /**
   * Ouvre la page de paiement de Stripe, puis relit la licence jusqu'à celle de l'équipe payée, que la fenêtre du dialogue
   * reste ouverte ou non. `false` si la page ne s'est pas ouverte (`billingError` dit pourquoi).
   */
  checkout: (choice: DesktopCheckoutChoice) => Promise<boolean>
  /** Ouvre le portail client de Stripe ; `false` s'il ne s'est pas ouvert (`billingError` dit pourquoi). */
  openPortal: () => Promise<boolean>
  /**
   * Lit les prix d'un siège, une fois par lancement : un prix de Stripe ne change pas de montant. `null` quand la coque ou
   * le service ne les donne pas ; la lecture se refait alors à la prochaine ouverture du dialogue.
   */
  loadPrices: () => Promise<DesktopBillingPrices | null>
  /**
   * Relit la licence en ligne tout de suite : pendant l'attente d'un paiement ou après elle, au retour du portail ; `true`
   * quand l'équipe payée est là.
   */
  checkPayment: () => Promise<boolean>
  /**
   * La personne demande si son offre a changé : la même relecture en ligne, qui dit en plus ce qu'elle a donné. Un refus
   * pour trop de demandes laisse la licence gardée, comme les relectures d'elles-mêmes, qui n'en disent rien.
   */
  checkPlan: () => Promise<PlanCheck>
  /**
   * La personne a vu la fin de l'attente : le dialogue repart du choix, l'erreur s'efface. Un paiement fait que Stripe
   * n'a pas encore confirmé reste dit pendant son quart d'heure : rouvert, le dialogue ne propose pas de payer encore.
   * Passé ce quart d'heure, il repart du choix ; le service refuse alors une autre page tant que le paiement attend.
   */
  resetBilling: () => void
  /**
   * La personne recommence pendant l'attente, ou après elle : la relecture s'arrête, le dialogue rend le choix. La page
   * de paiement restée ouverte se ferme chez Stripe à la demande suivante (le service ferme la précédente).
   */
  abandonPayment: () => void
  /**
   * Le dialogue du paiement s'ouvre ou se ferme. Ouvert pendant l'attente, ou le paiement fait mais pas encore confirmé,
   * il relit la licence tout de suite, puis toutes les {@link PAYMENT_POLL_MS} ; fermé, l'attente ne relit plus qu'au
   * retour sur la fenêtre.
   */
  viewPayment: (open: boolean) => void
  /**
   * La carte de l'offre s'affiche ou s'en va. À l'écran dans le quart d'heure qui suit l'ouverture du portail, elle relit
   * la licence toutes les {@link PAYMENT_POLL_MS}, et tout de suite si la dernière relecture date un peu.
   */
  viewPlan: (open: boolean) => void
}

/** Les fermetures retenues au plus : les plus anciennes partent. */
const MAX_DISMISSED = 20

/**
 * Le retour sur la fenêtre ne relit pas la licence moins d'une minute après la lecture précédente : chaque lecture coûte
 * une demande au backend local et une écriture de fichier, à chaque Alt+Tab, alors que la licence ne change qu'au
 * renouvellement, que la coque signale aussitôt, ou au passage d'une date.
 */
export const REREAD_AFTER_MS = 60_000

/** L'heure de la dernière lecture, monotone : une horloge remise à l'heure ne la fausse pas. */
let readAt = Number.NEGATIVE_INFINITY

/**
 * Pendant que la personne paie, la licence se relit en ligne quand la fenêtre revient au premier plan (elle revient du
 * navigateur, où elle a payé), et toutes les 30 secondes tant que le dialogue du paiement est ouvert. Chaque relecture
 * coûte deux demandes au service : la coque relit la session, puis la licence.
 */
export const PAYMENT_POLL_MS = 30_000

/** L'attente s'arrête au bout d'un quart d'heure : la licence payée vient de toute façon à la relecture du lendemain. */
export const PAYMENT_WAIT_MS = 15 * 60_000

/** Le refus du service quand la page de paiement précédente est payée, sans que son abonnement soit encore arrivé. */
const PAYMENT_PENDING = "PAYMENT_PENDING"

/** Le retour sur la fenêtre (le focus, puis la page visible) ne relit qu'une fois : pas deux relectures pour un retour. */
export const PAYMENT_BACK_GAP_MS = 5_000

/**
 * Un retour sur la fenêtre qui ne montre rien de nouveau est suivi d'une autre relecture, quelques secondes après : la
 * personne a pu revenir avant que Stripe ait prévenu le service.
 */
export const FOLLOW_UP_MS = 5_000

/**
 * Après l'ouverture du portail de Stripe, la licence se relit en ligne pendant un quart d'heure : au retour sur la
 * fenêtre, et toutes les {@link PAYMENT_POLL_MS} tant que la carte de l'offre est à l'écran. On y change souvent plusieurs
 * choses de suite (la période, puis la résiliation) : un changement n'arrête pas l'attente. Au plus, deux demandes au
 * service par relecture, une relecture toutes les {@link PAYMENT_BACK_GAP_MS} : sous la limite du service, 20 par minute.
 */
export const PORTAL_WATCH_MS = 15 * 60_000

const NOT_IN_APP = "Only available in the TaskForce desktop app"
const OPEN_FAILED = "The payment page didn't open. Try again in a moment."
const PORTAL_FAILED = "The subscription page didn't open. Try again in a moment."

/**
 * Les deux attentes qui relisent la licence d'elles-mêmes : le paiement attendu dans le navigateur, et le paiement fait
 * que Stripe n'a pas encore confirmé au service, que le dialogue promet d'afficher dès qu'il arrive.
 */
function rereads(payment: LicenseStore["payment"]): boolean {
  return payment === "waiting" || payment === "confirming"
}

/** Ce qu'une relecture en ligne a trouvé : l'équipe payée, et ce que la coque a pu faire. */
type Reread = { paid: boolean; refresh: DesktopLicenseRefresh }

/** La prochaine relecture de l'attente, quand l'attente a commencé, et la dernière relecture (monotones). */
let paymentTimer: ReturnType<typeof setTimeout> | null = null
let paymentSince = 0
let paymentCheckedAt = Number.NEGATIVE_INFINITY
/** Le dialogue du paiement est ouvert : l'attente relit d'elle-même. */
let paymentInView = false

/** Le quart d'heure de l'attente est passé. */
function paymentOver(): boolean {
  return performance.now() - paymentSince >= PAYMENT_WAIT_MS
}

/**
 * Le portail de Stripe s'est ouvert dans le navigateur : le prochain retour sur la fenêtre relit la licence en ligne,
 * même passé le quart d'heure de l'attente.
 */
let backFromPortal = false
/** Quand le portail s'est ouvert la dernière fois (monotone), la carte de l'offre à l'écran, et sa prochaine relecture. */
let portalSince = Number.NEGATIVE_INFINITY
let planInView = false
let planTimer: ReturnType<typeof setTimeout> | null = null

/** Le quart d'heure qui suit l'ouverture du portail. */
function portalWatching(): boolean {
  return performance.now() - portalSince < PORTAL_WATCH_MS
}

function stopPlanTimer(): void {
  if (planTimer !== null) clearTimeout(planTimer)
  planTimer = null
}

/** Ce que Stripe peut changer de l'offre ; l'échéance de la licence, elle, avance à chaque relecture. */
function planKey(status: LicenseStatus | null): string {
  if (!status) return ""
  const { state, plan, organization, role, seats, endsAt, renewsAt, paymentFailed } = status
  return JSON.stringify([state, plan, organization, role, seats, endsAt, renewsAt, paymentFailed])
}

/** La dernière relecture en ligne date d'assez pour en faire une autre au retour sur la fenêtre. */
function backGapPassed(): boolean {
  return performance.now() - paymentCheckedAt >= PAYMENT_BACK_GAP_MS
}

function stopPaymentTimer(): void {
  if (paymentTimer !== null) clearTimeout(paymentTimer)
  paymentTimer = null
}

/** Une page de Stripe demandée à la coque ; une coque qui lève compte comme un échec dit pour la personne. */
async function openPage(open: () => Promise<DesktopBillingResult>, failed: string): Promise<DesktopBillingResult> {
  try {
    return await open()
  } catch {
    return { ok: false, error: failed }
  }
}

export const useLicenseStore = create<LicenseStore>()(persist((set, get) => {
  /**
   * La relecture suivante de l'attente, toutes les {@link PAYMENT_POLL_MS} si le dialogue est ouvert ; la relecture de
   * suite d'un retour sur la fenêtre (`delay` plus court) se fait dialogue fermé aussi.
   */
  const schedulePoll = (delay = PAYMENT_POLL_MS) => {
    stopPaymentTimer()
    if (!rereads(get().payment) || (delay === PAYMENT_POLL_MS && !paymentInView)) return
    paymentTimer = setTimeout(() => void poll(), delay)
  }
  /**
   * La fin du quart d'heure : l'attente du navigateur dit son retard ; le paiement fait dit que la confirmation tarde, et
   * à qui écrire. Ni l'une ni l'autre ne relit plus d'elle-même ; « Check again » relit encore.
   */
  const endWait = () => {
    const { payment } = get()
    if (payment === "waiting") set({ payment: "late" })
    else if (payment === "confirming") set({ payment: "unconfirmed" })
  }
  /**
   * Une relecture de l'attente : le paiement arrivé, l'attente finie, ou la suivante. Celle d'un retour sur la fenêtre
   * (`back`) qui ne trouve rien est suivie d'une autre, {@link FOLLOW_UP_MS} après.
   */
  const poll = async (back = false) => {
    stopPaymentTimer()
    if (!rereads(get().payment)) return
    if (paymentOver()) {
      endWait()
      return
    }
    const paid = await get().checkPayment()
    if (paid || !rereads(get().payment)) return
    if (paymentOver()) {
      endWait()
      return
    }
    schedulePoll(back ? FOLLOW_UP_MS : PAYMENT_POLL_MS)
  }
  /**
   * La relecture suivante après l'ouverture du portail : toutes les {@link PAYMENT_POLL_MS} pendant son quart d'heure,
   * la carte de l'offre à l'écran ; celle de suite d'un retour, quoi qu'il en soit. L'attente d'un paiement relit déjà.
   */
  const schedulePlan = (delay = PAYMENT_POLL_MS) => {
    stopPlanTimer()
    if (get().payment === "waiting") return
    if (delay === PAYMENT_POLL_MS && (!planInView || !portalWatching())) return
    planTimer = setTimeout(() => void planPoll(), delay)
  }
  /** Une relecture après l'ouverture du portail ; celle d'un retour qui ne montre rien de nouveau en appelle une autre. */
  const planPoll = async (back = false) => {
    stopPlanTimer()
    const before = planKey(get().status)
    await get().checkPayment()
    schedulePlan(back && planKey(get().status) === before ? FOLLOW_UP_MS : PAYMENT_POLL_MS)
  }

  /**
   * La coque relit la licence en ligne, puis la page la relit d'elle : l'équipe payée est-elle là, et ce que la coque a
   * pu faire. Le backend local muet compte comme le service muet : l'offre n'a pas pu se lire.
   */
  const readOnline = async (): Promise<Reread> => {
    const billing = desktopBridge()?.billing
    if (!billing) return { paid: false, refresh: "offline" }
    paymentCheckedAt = performance.now()
    set({ checking: true })
    let refresh: DesktopLicenseRefresh = "offline"
    try {
      refresh = readLicenseRefresh(await billing.refreshLicense())
    } catch {
      // Hors ligne, ou la coque n'a pas pu relire : la licence gardée se lit quand même, la relecture suivante réessaie.
    }
    const status = await get().load()
    const paid = isPaidTeam(status)
    set((s) => ({ checking: false, payment: paid && s.payment !== "idle" ? "received" : s.payment }))
    if (paid) stopPaymentTimer()
    return { paid, refresh: status === null ? "offline" : refresh }
  }
  /**
   * Une relecture en ligne à la fois : demandée pendant qu'une autre attend le service (un retour sur la fenêtre, « Check
   * again »), elle en prend la réponse au lieu d'en croiser une seconde.
   */
  let rereading: Promise<Reread> | null = null
  const reread = (): Promise<Reread> => {
    rereading ??= readOnline().finally(() => {
      rereading = null
    })
    return rereading
  }

  return {
    status: null,
    failed: false,
    noticeDismissed: false,
    dismissed: [],

    load: async () => {
      if (!IS_DESKTOP) return null
      readAt = performance.now()
      try {
        const status = await getLicenseStatus()
        set({ status, failed: false })
        return status
      } catch {
        set({ failed: true })
        return null
      }
    },

    watch: () => {
      if (!IS_DESKTOP) return () => {}
      const reload = () => void get().load()
      const back = () => {
        // La personne revient du navigateur pendant l'attente : une relecture, pas deux pour le focus et la page visible.
        if (rereads(get().payment)) {
          if (paymentOver()) endWait()
          else if (backGapPassed()) void poll(true)
          return
        }
        // Du portail : l'abonnement a pu y changer (résilié, l'autre période), pendant tout le quart d'heure.
        if (backFromPortal || portalWatching()) {
          if (!backGapPassed()) return
          backFromPortal = false
          void planPoll(true)
          return
        }
        if (get().status?.state !== "CLOCK" && performance.now() - readAt < REREAD_AFTER_MS) return
        reload()
      }
      const visible = () => {
        if (document.visibilityState === "visible") back()
      }
      // Revenue par le bouton d'une page de Stripe : l'offre se relit en ligne, attente ou non, portail récent ou non.
      const returned = () => {
        if (!backGapPassed()) return
        if (rereads(get().payment) && !paymentOver()) {
          void poll(true)
          return
        }
        endWait()
        backFromPortal = false
        void planPoll(true)
      }
      window.addEventListener("focus", back)
      document.addEventListener("visibilitychange", visible)
      const stopShell = desktopBridge()?.onLicenseChanged?.(reload)
      const stopReturn = desktopBridge()?.onBillingReturn?.(returned)
      return () => {
        window.removeEventListener("focus", back)
        document.removeEventListener("visibilitychange", visible)
        stopShell?.()
        stopReturn?.()
      }
    },

    dismissNotice: (key) => set((s) => key === null
      ? { noticeDismissed: true }
      : { dismissed: [...s.dismissed.filter((other) => other !== key), key].slice(-MAX_DISMISSED) }),

    opening: false,
    billingError: null,
    billingRefusal: null,
    payment: "idle",
    checking: false,
    prices: null,
    pricesRead: false,

    loadPrices: async () => {
      const known = get().prices
      if (known) return known
      const ask = desktopBridge()?.billing?.prices
      let prices: DesktopBillingPrices | null = null
      if (ask) {
        try {
          prices = readBillingPrices(await ask())
        } catch {
          prices = null
        }
      }
      set({ prices, pricesRead: true })
      return prices
    },

    checkout: async (choice) => {
      const billing = desktopBridge()?.billing
      if (!billing) {
        set({ billingError: NOT_IN_APP })
        return false
      }
      if (get().opening) return false
      set({ opening: true, billingError: null, billingRefusal: null })
      const result = await openPage(() => billing.checkout(choice), OPEN_FAILED)
      if (!result.ok && result.refusal === PAYMENT_PENDING) {
        // La page précédente est payée : une autre ferait payer deux fois. Le dialogue le dit, et la licence se relit
        // comme pendant l'attente, jusqu'à l'abonnement arrivé ou la fin du quart d'heure.
        stopPaymentTimer()
        paymentSince = performance.now()
        set({ opening: false, payment: "confirming" })
        schedulePoll()
        return false
      }
      if (!result.ok) {
        set({ opening: false, billingError: result.error, billingRefusal: result.refusal ?? null })
        return false
      }
      stopPaymentTimer()
      paymentSince = performance.now()
      set({ opening: false, payment: "waiting" })
      schedulePoll()
      return true
    },

    openPortal: async () => {
      const billing = desktopBridge()?.billing
      if (!billing) {
        set({ billingError: NOT_IN_APP })
        return false
      }
      if (get().opening) return false
      set({ opening: true, billingError: null })
      const result = await openPage(() => billing.portal(), PORTAL_FAILED)
      set({ opening: false, billingError: result.ok ? null : result.error })
      if (result.ok) {
        backFromPortal = true
        portalSince = performance.now()
        schedulePlan()
      }
      return result.ok
    },

    checkPayment: async () => (await reread()).paid,

    checkPlan: async () => {
      const { refresh } = await reread()
      return refresh === "renewed" ? "current" : refresh === "limited" ? "limited" : refresh === "ended" ? "ended"
        : "unreachable"
    },

    resetBilling: () => {
      // Un paiement fait que Stripe tarde à confirmer reste dit : rouvert, le dialogue ne repropose pas de payer.
      const payment = get().payment
      if (payment === "waiting" || payment === "unconfirmed" || (payment === "confirming" && !paymentOver())) return
      set({ payment: "idle", billingError: null })
    },

    abandonPayment: () => {
      stopPaymentTimer()
      set({ payment: "idle", billingError: null })
    },

    viewPayment: (open) => {
      paymentInView = open
      if (!open) {
        stopPaymentTimer()
        return
      }
      // Une relecture en cours reprendra seule la suivante, dialogue ouvert.
      if (!rereads(get().payment) || get().checking) return
      // Rouvert après le quart d'heure : la vue dit que la confirmation tarde, sans relire d'elle-même.
      if (paymentOver()) {
        endWait()
        return
      }
      // Rouvert pendant l'attente : ce qui a pu arriver depuis la fermeture se lit tout de suite.
      void poll()
    },

    viewPlan: (open) => {
      planInView = open
      if (!open) {
        stopPlanTimer()
        return
      }
      if (!portalWatching() || get().checking) return
      // Revenue à l'écran pendant le quart d'heure : tout de suite si la dernière relecture date un peu, sinon au rythme.
      if (backGapPassed()) void planPoll()
      else schedulePlan()
    },
  }
}, {
  name: "tf-license",
  storage: createJSONStorage(() => localStorage),
  partialize: (s) => ({ dismissed: s.dismissed }),
}))
