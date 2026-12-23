/**
 * Les sources fournies d'une mission (ADR-032) : les adresses qu'une personne a données à l'agent, que le serveur envoie
 * avec la mission et écrit dans son début (`mission.started.sources`). Une page lue est `provided` quand son adresse en est
 * une, `found` sinon. Le runner le dit dans les faits de la lecture ; le vérificateur le recalcule ici, avec le même code,
 * dans le runner comme dans la copie de l'app.
 *
 * <p>Une adresse de la tâche ne vaut que lue à l'identique : la tâche a pu être écrite au-dehors (une issue importée), et
 * une adresse qui couvrirait ce qui est sous elle laisserait de la place pour des données. Une source de l'espace, donnée
 * par qui peut changer les règles, couvre aussi ce qui est sous elle quand son adresse, telle qu'elle a été donnée, finit
 * par `/` ({@link coversBelow}). L'URL standard (WHATWG) lit les deux : un autre schéma, un autre hôte, un autre port, un
 * `@` qui change d'hôte, et l'adresse est trouvée.</p>
 */

/** D'où vient une source : écrite dans la tâche, ou donnée dans les sources de l'espace. */
export type SourceOrigin = "task" | "workspace";

/** Une source fournie, telle que le serveur la donne avec la mission. */
export interface ProvidedSource {
  readonly url: string;
  readonly from: SourceOrigin;
  /** Qui l'a donnée dans les sources de l'espace, par son identifiant opaque dans le dossier. */
  readonly by?: string | null;
  /** Quand elle l'a été. */
  readonly at?: string | null;
}

/** Une adresse `http(s)` lue par l'URL standard, sans son ancre ; null pour toute autre chose. */
export function parsedUrl(address: string): URL | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.hash = "";
  return url;
}

/**
 * L'hôte d'une adresse tel que l'URL standard le donne (en minuscules, une IPv6 entre crochets), sans ses points finaux,
 * ou null. `pastebin.com.` est le site `pastebin.com` : une règle qui le nomme le vise aussi (R159 de #570, M2).
 */
export function hostOf(address: string): string | null {
  const host = parsedUrl(address)?.hostname.replace(/\.+$/, "") ?? "";
  return host ? host : null;
}

/**
 * Une source couvre ce qui est sous elle quand son adresse, telle qu'elle a été donnée et sans sa requête ni son ancre,
 * finit par `/`. Jugé sur le texte, pas sur l'adresse lue : l'URL standard donne le chemin `/` à `https://github.com`,
 * et la source aurait couvert le site entier (R159 de #570, M1).
 */
export function coversBelow(text: string): boolean {
  const given = text.trim();
  const end = given.search(/[?#]/);
  return (end < 0 ? given : given.slice(0, end)).endsWith("/");
}

/** Une adresse sous une source : même origine, et son chemin sous celui de la source, qui finit par `/`. */
function under(url: URL, source: URL): boolean {
  return url.origin === source.origin && source.pathname.endsWith("/") && url.pathname.startsWith(source.pathname);
}

/**
 * La source fournie dont une adresse relève, ou null : une adresse de la tâche à l'identique (sans l'ancre), une source de
 * l'espace à l'identique ou, quand son adresse donnée finit par `/`, ce qui est sous elle.
 */
export function providedBy(address: string, sources: readonly ProvidedSource[]): ProvidedSource | null {
  const url = parsedUrl(address);
  if (!url) return null;
  for (const source of sources) {
    const given = parsedUrl(source.url);
    if (!given) continue;
    if (url.href === given.href) return source;
    if (source.from === "workspace" && coversBelow(source.url) && under(url, given)) return source;
  }
  return null;
}

/** `provided` pour une adresse qu'une personne a fournie, `found` pour toute autre. */
export function sourceOf(address: string, sources: readonly ProvidedSource[]): "provided" | "found" {
  return providedBy(address, sources) ? "provided" : "found";
}
