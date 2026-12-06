package com.taskforce.tf_api.core.service.delivery;

import java.net.URI;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.MissionDossierSeal;
import com.taskforce.tf_api.core.repository.DeliveryRunEvidenceRepository;
import com.taskforce.tf_api.core.repository.DeliveryRunRepository;
import com.taskforce.tf_api.core.repository.MissionDossierSealRepository;
import com.taskforce.tf_api.core.service.GitHubPullRequests;
import com.taskforce.tf_api.shared.exception.BusinessException;
import com.taskforce.tf_api.shared.util.LogSafe;

import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;

/**
 * Le témoin du dossier d'une mission (R198 amendée, précision 5 ; point 9 de la séance n°30, « oui pour le témoin, le
 * moins cher ») : à la fin de la mission, la tête de sa chaîne s'écrit là où l'exploitant de TaskForce n'est pas seul à
 * écrire, d'abord dans la pull request de la mission. GitHub date le commentaire et garde l'historique de ses
 * modifications : un dossier réécrit ensuite ne retrouve plus cette tête dans sa chaîne.
 *
 * <p>Le commentaire porte toujours l'empreinte de tête scellée, et rien qui dise qui ou où (R159, B2 et M1) : un lien vers
 * la page de vérification seulement quand GitHub dit le dépôt privé, que l'instance n'est pas l'app de bureau et que son
 * adresse n'est pas celle de la machine ; dans le doute, pas de lien. Jamais le nom d'un espace, d'une personne ou d'un
 * hôte interne sur un dépôt public.</p>
 *
 * <p>Après le commit de la fin, hors de sa transaction : GitHub peut être lent ou injoignable, la mission est déjà close.
 * Un échec se retente (R159, L7), et un passage régulier écrit le témoin d'une mission scellée qui n'en a pas encore : le
 * serveur a redémarré avant, ou GitHub l'a empêché, pendant les sept jours qui suivent la fin (troisième tour, c-d). Ce
 * qui s'est passé entre au dossier, à la suite, en deux notes au plus : le premier échec, puis le commentaire écrit, ou
 * l'abandon ; pour une mission sans pull request, une note qui le dit.</p>
 */
@Slf4j
@Component
public class MissionWitness {

    /** Les attentes avant chaque nouvel essai, quand GitHub ne répond pas. */
    static final List<Duration> RETRIES = List.of(Duration.ofSeconds(2), Duration.ofSeconds(10));
    /** Le passage régulier ne revient pas plus loin : au-delà, la mission a son témoin, ou la note qui dit pourquoi. */
    static final Duration SWEEP_WINDOW = Duration.ofDays(7);
    /** Il laisse au témoin de la fin le temps de s'écrire avant de le remplacer. */
    static final Duration SWEEP_GRACE = Duration.ofMinutes(5);
    /**
     * Ses sept jours passés, un témoin ne s'abandonne que sur une recherche à laquelle GitHub a répondu ; au-delà de cette
     * borne après la fin de la mission, même sur un silence, et sa note le dit (R159 de #555, e-b).
     */
    static final Duration SILENCE_LIMIT = Duration.ofDays(10);

    private final DeliveryRunRepository runRepository;
    private final DeliveryRunEvidenceRepository evidenceRepository;
    private final MissionDossierSealRepository sealRepository;
    private final GitHubPullRequests pullRequests;
    private final MissionEvidenceService evidence;
    private final TransactionTemplate tx;
    private final String frontendUrl;
    private final boolean linkAllowed;
    private final List<Duration> retries;
    /**
     * Le fil du passage régulier, à lui seul (R159 de #551, quatrième tour, D1) : le planificateur du serveur n'a qu'un fil,
     * que partagent les webhooks, les purges du RGPD, la rétention, les alertes et l'index du Brain ; aucun n'attend GitHub.
     * Tiré au premier passage.
     */
    private ExecutorService sweeper;
    /** Un passage à la fois : celui qui tourne encore finit avant qu'un autre parte. */
    private final AtomicBoolean sweeping = new AtomicBoolean();
    /** Le serveur s'arrête : plus rien n'entre au dossier, le passage suivant, au redémarrage, reprendra (e-a). */
    private volatile boolean stopping;

    /** Le témoin comme avant la relecture R159 : un lien permis là où le dépôt est privé, les attentes par défaut. */
    public MissionWitness(DeliveryRunRepository runRepository, GitHubPullRequests pullRequests, MissionEvidenceService evidence,
                          PlatformTransactionManager transactionManager, String frontendUrl) {
        this(runRepository, null, null, pullRequests, evidence, transactionManager, frontendUrl, true, RETRIES);
    }

    @Autowired
    public MissionWitness(DeliveryRunRepository runRepository, DeliveryRunEvidenceRepository evidenceRepository,
                          MissionDossierSealRepository sealRepository, GitHubPullRequests pullRequests,
                          MissionEvidenceService evidence, PlatformTransactionManager transactionManager,
                          @Value("${app.frontend-url:http://localhost:3000}") String frontendUrl,
                          @Value("${delivery.evidence.witness-link:true}") boolean linkAllowed) {
        this(runRepository, evidenceRepository, sealRepository, pullRequests, evidence, transactionManager, frontendUrl,
            linkAllowed, RETRIES);
    }

    MissionWitness(DeliveryRunRepository runRepository, DeliveryRunEvidenceRepository evidenceRepository,
                   MissionDossierSealRepository sealRepository, GitHubPullRequests pullRequests, MissionEvidenceService evidence,
                   PlatformTransactionManager transactionManager, String frontendUrl, boolean linkAllowed, List<Duration> retries) {
        this.runRepository = runRepository;
        this.evidenceRepository = evidenceRepository;
        this.sealRepository = sealRepository;
        this.pullRequests = pullRequests;
        this.evidence = evidence;
        this.tx = new TransactionTemplate(transactionManager);
        this.frontendUrl = frontendUrl.endsWith("/") ? frontendUrl.substring(0, frontendUrl.length() - 1) : frontendUrl;
        this.linkAllowed = linkAllowed;
        this.retries = List.copyOf(retries);
    }

    /**
     * Ce qu'il faut pour écrire le témoin d'une mission : sa pull request, l'espace dont le jeton la commente, et quand la
     * mission a fini, qui borne les silences de GitHub (e-b).
     */
    record Target(Long workspaceId, String repo, int number, String pullRequest, LocalDateTime endedAt) {
    }

    @Async
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onSealed(MissionSealed sealed) {
        write(sealed);
    }

    /**
     * Le passage régulier (R159, L7 ; troisième tour, c-d), lancé sur le fil du témoin (quatrième tour, D1) : le planificateur
     * du serveur rend la main tout de suite, et ses autres tâches ne l'attendent jamais, même quand GitHub ne répond plus.
     */
    @Scheduled(fixedDelayString = "${delivery.evidence.witness-sweep-ms:900000}",
        initialDelayString = "${delivery.evidence.witness-sweep-initial-ms:120000}")
    public void sweep() {
        start();
    }

    /** Lance un passage sur le fil du témoin, sauf s'il en tourne déjà un ; rend sa fin, ou rien. */
    synchronized Optional<Future<?>> start() {
        if (evidenceRepository == null || sealRepository == null || !sweeping.compareAndSet(false, true)) {
            return Optional.empty();
        }
        try {
            if (sweeper == null) {
                sweeper = Executors.newSingleThreadExecutor(work -> {
                    Thread thread = new Thread(work, "mission-witness");
                    thread.setDaemon(true);
                    return thread;
                });
            }
            return Optional.of(sweeper.submit(() -> {
                try {
                    pass();
                } catch (RuntimeException e) {
                    log.warn("Le passage du témoin s'est arrêté : {}", LogSafe.of(e.getMessage()));
                } finally {
                    sweeping.set(false);
                }
            }));
        } catch (RejectedExecutionException e) {
            // Le serveur s'arrête : le passage suivant, à son redémarrage, reprendra.
            sweeping.set(false);
            return Optional.empty();
        }
    }

    @PreDestroy
    synchronized void stop() {
        stopping = true;
        if (sweeper != null) sweeper.shutdownNow();
    }

    /**
     * Le serveur s'arrête, ou ce fil a été interrompu : l'appel en cours a pu échouer pour cela seul, GitHub répondait
     * peut-être. Rien de ce qu'il en dirait n'entre au dossier (R159 de #555, e-a).
     */
    private boolean stopped() {
        return stopping || Thread.currentThread().isInterrupted();
    }

    /**
     * Un passage. Il reprend le témoin des missions scellées des sept derniers jours qui n'en ont pas : le serveur a
     * redémarré avant de l'écrire, ou GitHub l'a empêché ; il cherche toujours d'abord. Ses sept jours passés, il cherche une
     * dernière fois, puis le dossier dit qu'il abandonne, quand GitHub a répondu ; sur un silence, seulement dix jours après
     * la fin de la mission (R159 de #555, e-b). Un seul essai par mission, sans pause ; le premier appel que GitHub
     * laisse sans réponse (un délai passé, une erreur de son côté) arrête le passage : GitHub ne répond pas, le passage
     * suivant reprendra, au lieu d'attendre GitHub mission après mission (D1). Le silence d'une mission en retard n'arrête
     * qu'elle : son essai noté, elle passe derrière les autres, et le passage continue ; sinon, une pull request muette
     * retiendrait tous les témoins de l'instance jusqu'à ses dix jours (R159 de #555, second tour, M1).
     */
    void pass() {
        if (evidenceRepository == null || sealRepository == null) {
            return;
        }
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime since = now.minus(SWEEP_WINDOW);
        List<Long> overdue = tx.execute(status -> evidenceRepository.findWitnessOverdue(since));
        for (Long runId : overdue == null ? List.<Long>of() : overdue) {
            Optional<MissionSealed> sealed = lastSeal(runId);
            if (sealed.isPresent()) write(sealed.get(), true, false);
            // Le serveur s'arrête : le passage suivant, à son redémarrage, reprendra (e-a).
            if (stopped()) return;
        }
        List<Long> runs = tx.execute(status -> evidenceRepository.findUnwitnessed(since, now.minus(SWEEP_GRACE)));
        for (Long runId : runs == null ? List.<Long>of() : runs) {
            Optional<MissionSealed> sealed = lastSeal(runId);
            if (sealed.isPresent() && !write(sealed.get(), false, false)) return;
        }
    }

    private Optional<MissionSealed> lastSeal(Long runId) {
        return sealRepository.findTopByRunIdOrderBySeqDesc(runId)
            .map(seal -> new MissionSealed(runId, seal.getRoot(), seal.getSeq(), seal.getKeyId()));
    }

    /** Pourquoi le témoin manque, quand GitHub n'a pas dit s'il a écrit le commentaire. */
    static final String UNANSWERED = "GitHub did not say whether it wrote the comment (no answer in time, or an error on its "
        + "side): TaskForce looks for it before trying again";
    /** Pourquoi le témoin manque, ses sept jours passés. */
    static final String GAVE_UP = "TaskForce could not write it in the pull request within the seven days after the mission "
        + "ended, and stopped trying";
    /** Pourquoi le témoin manque, quand GitHub n'a plus répondu à ses recherches jusqu'à la borne (e-b). */
    static final String GAVE_UP_SILENT = "GitHub did not answer TaskForce's searches for it in the pull request, and TaskForce "
        + "stopped trying ten days after the mission ended";

    /** Le témoin à la fin de la mission : ses essais et leurs pauses. */
    void write(MissionSealed sealed) {
        write(sealed, false, true);
    }

    /**
     * Écrit la tête du dossier dans la pull request de la mission, puis le dit au dossier (R159, second et troisième tours,
     * M-a et c-d). Avant de poster, et avant chaque nouvel essai, il cherche parmi les commentaires du compte de son jeton
     * une tête scellée de ce dossier, et n'en modifie jamais un. Une liste qu'il ne lit pas en entier est un échec : il ne
     * poste pas sur un doute. Quand GitHub ne dit pas s'il a écrit (un délai passé, une erreur de son côté), il ne reposte
     * pas : le passage régulier cherchera d'abord, plus tard, quand la liste de GitHub le montrera. Un témoin que GitHub
     * empêche se reprend ainsi pendant sept jours ; le dossier en garde au plus deux notes : le premier échec, puis l'issue,
     * écrit ou abandonné. {@code last} : les sept jours sont passés, il ne fait plus que chercher. {@code retry} : à la fin
     * de la mission, il réessaie après une pause ; au passage régulier, un seul essai (D1). Rend faux quand GitHub a laissé
     * un appel sans réponse.
     */
    boolean write(MissionSealed sealed, boolean last, boolean retry) {
        Optional<Optional<Target>> found = tx.execute(status -> runRepository.findById(sealed.runId()).map(MissionWitness::target));
        if (found == null || found.isEmpty()) {
            return true;
        }
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("kind", "witness");
        Target target = found.get().orElse(null);
        if (target == null) {
            // Sans pull request, la tête ne s'écrit nulle part : la note le dit, le vérificateur n'a rien à deviner (L7).
            data.put("written", false);
            data.put("reason", "This mission has no pull request.");
            keep(sealed.runId(), data);
            return true;
        }
        data.put("where", "github-pull-request");
        data.put("pullRequest", target.pullRequest());
        head(data, sealed);
        String leftOut = linkLeftOut(target);
        data.put("pageLinked", leftOut == null);
        if (leftOut != null) data.put("pageLeftOut", leftOut);
        List<MissionSealed> heads = heads(sealed);
        List<String> roots = heads.stream().map(MissionSealed::root).toList();
        String reason = null;
        String login = null;
        // GitHub a-t-il laissé le dernier appel sans réponse ? Le passage régulier s'arrête alors (D1).
        boolean unanswered = false;
        // Ses sept jours passés, GitHub n'a pas répondu à la dernière recherche : ni note, ni fin (e-b).
        boolean silent = false;
        int pauses = retry ? retries.size() : 0;
        for (int attempt = 0; attempt <= pauses; attempt++) {
            try {
                // Le compte du jeton, lu une fois : seuls ses commentaires comptent.
                if (login == null) login = pullRequests.login(target.workspaceId());
                Optional<GitHubPullRequests.Found> existing = pullRequests.findComment(target.workspaceId(), target.repo(),
                    target.number(), roots, login);
                unanswered = false;
                if (existing.isPresent()) {
                    // La tête que montre ce commentaire, pas celle de ce passage : un envoi resté sans réponse l'a écrit sur la
                    // tête d'alors, et un geste a pu sceller le dossier depuis (R159 de #552, relecture du neuvième tour, C).
                    String shown = existing.get().text();
                    head(data, heads.stream().filter(h -> h.root().equals(shown)).findFirst().orElse(sealed));
                    data.put("written", true);
                    data.put("comment", existing.get().url());
                    reason = null;
                    log.info("Run {} : témoin déjà écrit sur {}", sealed.runId(), target.pullRequest());
                    break;
                }
                if (last) {
                    reason = GAVE_UP;
                    break;
                }
            } catch (BusinessException | IllegalStateException e) {
                unanswered = e instanceof GitHubPullRequests.Unanswered;
                if (last && unanswered && !silentTooLong(target)) {
                    // Ses sept jours passés, GitHub ne répond pas : rien ne s'abandonne sur un silence, le commentaire a pu
                    // s'écrire à un essai d'avant. Le passage suivant cherchera encore (R159 de #555, e-b).
                    silent = true;
                    break;
                }
                reason = !last ? e.getMessage() : unanswered ? GAVE_UP_SILENT : GAVE_UP + ": " + e.getMessage();
                if (attempt < pauses && !pause(retries.get(attempt))) break;
                continue;
            }
            try {
                String link = leftOut == null ? tx.execute(status -> evidence.linkId(sealed.runId())) : null;
                String url = pullRequests.comment(target.workspaceId(), target.repo(), target.number(), body(sealed, link)).orElse(null);
                data.put("written", true);
                data.put("comment", url);
                reason = null;
                log.info("Run {} : témoin écrit sur {}", sealed.runId(), target.pullRequest());
                break;
            } catch (GitHubPullRequests.Unanswered e) {
                // Le commentaire a pu s'écrire : rien de plus maintenant, le passage régulier le cherchera d'abord.
                reason = UNANSWERED;
                unanswered = true;
                break;
            } catch (BusinessException | IllegalStateException e) {
                reason = e.getMessage();
                if (attempt < pauses && !pause(retries.get(attempt))) break;
            }
        }
        // Le serveur s'arrête pendant un appel, qui a pu échouer pour cela seul : rien n'entre au dossier, ni un premier
        // échec faux, ni une issue ; le passage suivant, au redémarrage, cherchera d'abord (R159 de #555, e-a).
        if (stopped()) {
            log.info("Run {} : le serveur s'arrête, le témoin reprendra au passage suivant", sealed.runId());
            return false;
        }
        if (silent) {
            log.info("Run {} : GitHub ne répond pas à la dernière recherche du témoin, le passage suivant cherchera encore",
                sealed.runId());
            // Son essai noté, elle passe derrière les autres missions en retard au passage suivant (M1).
            tried(sealed.runId());
            return false;
        }
        if (reason == null) {
            keep(sealed.runId(), data);
            return true;
        }
        data.put("written", false);
        data.put("reason", reason);
        log.warn("Run {} : témoin non écrit sur {} : {}", sealed.runId(), target.pullRequest(), LogSafe.of(reason));
        if (last) {
            data.put("abandoned", true);
            keep(sealed.runId(), data);
        } else {
            data.put("retrying", true);
            tryLater(sealed.runId(), data);
        }
        return !unanswered;
    }

    /**
     * Les têtes scellées de ce dossier, dans l'ordre, et celle-ci : un commentaire qui porte l'une d'elles est son témoin,
     * écrit à un essai d'avant, et sa note nomme cette tête-là (R159 de #552, relecture du neuvième tour, C).
     */
    private List<MissionSealed> heads(MissionSealed sealed) {
        List<MissionSealed> heads = new ArrayList<>();
        List<MissionDossierSeal> seals = sealRepository == null ? null
            : tx.execute(status -> sealRepository.findByRunIdOrderBySeqAsc(sealed.runId()));
        if (seals != null) {
            for (MissionDossierSeal seal : seals) heads.add(new MissionSealed(sealed.runId(), seal.getRoot(), seal.getSeq(), seal.getKeyId()));
        }
        if (heads.stream().noneMatch(h -> h.root().equals(sealed.root()))) heads.add(sealed);
        return heads;
    }

    /**
     * La tête que nomme la note : son empreinte, son rang, et la clé qui l'a scellée, écrite aussi dans le commentaire,
     * publique et datée par GitHub (R159, second tour, N6).
     */
    private static void head(Map<String, Object> data, MissionSealed head) {
        data.put("root", head.root());
        data.put("seq", head.seq());
        if (head.keyId() != null) data.put("key", head.keyId());
        else data.remove("key");
    }

    /**
     * GitHub a empêché le témoin : le passage régulier le reprendra. Le premier échec entre au dossier, les suivants non
     * (au plus deux notes, le premier échec puis l'issue). Une note qui ne s'écrit pas met fin aux essais (N2).
     */
    private void tryLater(Long runId, Map<String, Object> data) {
        Boolean noted;
        try {
            noted = tx.execute(status -> evidence.witnessNoted(runId));
        } catch (RuntimeException e) {
            // On ne sait pas s'il a déjà sa note : rien de plus maintenant, le passage régulier reprendra.
            log.warn("Run {} : les notes du témoin ne se lisent pas : {}", runId, LogSafe.of(e.getMessage()));
            return;
        }
        if (!Boolean.TRUE.equals(noted)) {
            Optional<String> kept;
            try {
                kept = tx.execute(status -> evidence.appendWitness(runId, data));
            } catch (RuntimeException e) {
                log.warn("Run {} : le témoin n'a pas pu entrer au dossier : {}", runId, LogSafe.of(e.getMessage()));
                kept = Optional.empty();
            }
            if (kept == null || kept.isEmpty()) {
                log.warn("Run {} : le témoin n'est pas entré au dossier : il ne sera pas relancé", runId);
                finish(runId);
                return;
            }
        }
        tried(runId);
    }

    /** L'essai du témoin se note : le passage régulier prend d'abord les missions pas encore essayées (c-d, M1). */
    private void tried(Long runId) {
        try {
            tx.executeWithoutResult(status -> evidence.witnessTried(runId));
        } catch (RuntimeException e) {
            log.warn("Run {} : l'essai du témoin n'a pas pu se noter : {}", runId, LogSafe.of(e.getMessage()));
        }
    }

    /**
     * Le témoin entre au dossier, puis il a fini : une note qui ne s'écrit pas met fin aux essais au lieu de les relancer
     * (R159, second tour, N2). Sans la fin posée, le passage régulier la retrouverait, et la reposterait sept jours durant.
     * Sous le verrou du dossier, rien après une note écrite : la tâche de fin retardée au-delà du passage régulier ne double
     * plus la note qu'il a écrite (R159 de #552, relecture du neuvième tour, B).
     */
    private void keep(Long runId, Map<String, Object> data) {
        try {
            Optional<String> kept = tx.execute(status -> evidence.appendWitness(runId, data));
            if (kept == null || kept.isEmpty()) log.warn("Run {} : le témoin n'est pas entré au dossier : il ne sera pas relancé", runId);
        } catch (RuntimeException e) {
            log.warn("Run {} : le témoin n'a pas pu entrer au dossier : {}", runId, LogSafe.of(e.getMessage()));
        }
        finish(runId);
    }

    /** Le témoin a fini d'essayer : le passage régulier ne le relance plus. */
    private void finish(Long runId) {
        try {
            tx.executeWithoutResult(status -> evidence.witnessed(runId));
        } catch (RuntimeException e) {
            log.warn("Run {} : la fin du témoin n'a pas pu se noter : {}", runId, LogSafe.of(e.getMessage()));
        }
    }

    /** La mission a fini il y a plus de {@link #SILENCE_LIMIT} : un silence de GitHub met aussi fin aux essais (e-b). */
    private static boolean silentTooLong(Target target) {
        return target.endedAt() != null && target.endedAt().isBefore(LocalDateTime.now().minus(SILENCE_LIMIT));
    }

    private static boolean pause(Duration wait) {
        try {
            Thread.sleep(wait.toMillis());
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /** La pull request de la mission, si elle en a une. */
    private static Optional<Target> target(DeliveryRun run) {
        Matcher pr = DeliveryRunner.PULL_REQUEST.matcher(run.getResultUrl() == null ? "" : run.getResultUrl());
        if (!pr.matches()) return Optional.empty();
        var workspace = run.getIssue().getProject().getWorkspace();
        return Optional.of(new Target(workspace.getId(), pr.group(1), Integer.parseInt(pr.group(2)),
            "https://github.com/" + pr.group(1) + "/pull/" + pr.group(2), run.getEndedAt()));
    }

    /**
     * Pourquoi le commentaire ne porte pas de lien, ou null s'il peut en porter un : l'app de bureau (sa page n'existe que
     * sur la machine), l'exploitant qui l'a coupé ({@code witness-link: false}, R159, second tour, M-b), une adresse de la
     * machine elle-même, un dépôt que GitHub ne dit pas privé, ou dont on ne sait rien.
     */
    String linkLeftOut(Target target) {
        if (!linkAllowed) return local(frontendUrl) ? "desktop-app" : "turned-off";
        if (local(frontendUrl)) return "local-address";
        String visibility = pullRequests.visibility(target.workspaceId(), target.repo()).orElse(null);
        if (visibility == null) return "visibility-unknown";
        return "private".equals(visibility) ? null : visibility + "-repository";
    }

    /** Une adresse qui ne mène qu'à la machine qui l'écrit. */
    static boolean local(String url) {
        String host;
        try {
            host = URI.create(url).getHost();
        } catch (IllegalArgumentException e) {
            return true;
        }
        if (host == null || host.isBlank()) return true;
        host = host.toLowerCase(Locale.ROOT);
        return host.equals("localhost") || host.endsWith(".localhost") || host.startsWith("127.") || host.equals("0.0.0.0")
            || host.equals("[::1]") || host.equals("::1");
    }

    /**
     * Le commentaire : l'empreinte de tête scellée et la clé qui l'a scellée, puis le lien de la page quand il est permis ;
     * rien d'autre (R212). Ni l'espace, ni le numéro de la mission, ni une personne (R159, second tour, M-b et N6).
     */
    String body(MissionSealed sealed, String linkId) {
        String head = "TaskForce evidence of this pull request: `" + sealed.root() + "` (event " + sealed.seq() + " of its record)"
            + (sealed.keyId() == null ? "." : ", sealed with the key `" + sealed.keyId() + "`.");
        return linkId == null ? head : head + "\nVerification page: " + pageUrl(linkId);
    }

    /**
     * La page de vérification, sur l'adresse publique de l'instance : un identifiant du dossier, opaque, et rien qui dise
     * l'espace ou la mission. La page demande de se connecter, et garde ses contrôles d'accès.
     */
    String pageUrl(String linkId) {
        return frontendUrl + "/verify/" + linkId;
    }
}
