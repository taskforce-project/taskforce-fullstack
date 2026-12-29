import { useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";

/**
 * La personne réduit-elle les animations ? Faux au premier rendu, comme au build : `useReducedMotion` seul répond tout de
 * suite dans le navigateur, et React trouve alors une autre page que celle qui a été servie (erreur 418). Le vrai
 * réglage vient juste après.
 */
export function useReduced(): boolean {
  const reduce = useReducedMotion() ?? false;
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready && reduce;
}
