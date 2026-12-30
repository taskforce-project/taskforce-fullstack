package com.taskforce.tf_api.core.service.delivery;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.dto.request.RunnerApprovalRequest;
import com.taskforce.tf_api.core.enums.DeliveryApprovalStatus;
import com.taskforce.tf_api.core.enums.DeliveryRunStatus;
import com.taskforce.tf_api.core.harness.evidence.CanonicalJson;
import com.taskforce.tf_api.core.harness.evidence.EvidenceChain;
import com.taskforce.tf_api.core.harness.evidence.EvidenceIntake;
import com.taskforce.tf_api.core.harness.rules.RulesBundle;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.core.model.DeliveryRun;
import com.taskforce.tf_api.core.model.DeliveryRunApproval;
import com.taskforce.tf_api.core.service.rules.RuleApprovers;

/**
 * Une livraison, un accord (B2, ADR-032). Quand la poussée d'une mission se demande et qu'une pull request la suivra, la
 * personne accorde en une fois la poussée et la pull request telle qu'elle partira : la carte montre son titre et son
 * corps en entier, et ce que le runner déclare (le commit, la base, le dépôt et sa visibilité). Ensuite, la demande de la
 * pull request cite cet accord ({@code coveredBy}), et le serveur la passe sans carte si tout ce que la personne a accordé
 * tient ; sinon elle s'ouvre comme une autre demande.
 */
final class DeliveryAgreements {

    static final String PUSH = "git.push";

    /**
     * Le temps qu'un accord couvre sa pull request après que la personne l'a donné : la poussée, la tête relue, puis
     * l'ouverture. Au-delà, ce qu'elle a accordé a vieilli : la pull request se demande à part, avec sa carte.
     */
    static final Duration WINDOW = Duration.ofMinutes(15);

    /** Les messages des commits que la carte montre, en tout : au-delà, la poussée se demande seule, comme le corps. */
    static final int MAX_COMMIT_TEXT = 60_000;

    /**
     * Pourquoi la carte d'une pull request se redemande quand la personne l'avait accordée avec sa poussée : la carte le dit
     * en une phrase, jamais par ce code. {@code LATE} : plus de {@link #WINDOW} après l'accord ; {@code CHANGED} : une autre
     * pull request, son texte ou ses commits ; {@code VISIBILITY} : le dépôt n'a plus la visibilité que la personne a vue ;
     * {@code RULES} : les règles demandent plus que la personne qui a délégué ; {@code USED} : l'accord a déjà couvert une
     * pull request ; {@code OTHER} : le reste.
     */
    static final String LATE = "late";
    static final String CHANGED = "changed";
    static final String VISIBILITY = "visibility";
    static final String RULES = "rules";
    static final String USED = "used";
    static final String OTHER = "other";

    /**
     * Pourquoi l'accord ne couvre pas une pull request : la phrase du dossier ({@code why}), et la raison que la carte dit
     * ({@code reason}), nulle quand la personne n'a pas accordé la pull request avec la poussée : rien à lui redire.
     */
    record Refusal(String reason, String why) {
    }

    private DeliveryAgreements() {
    }

    /**
     * L'empreinte d'une pull request, que le serveur calcule sur ce qu'il garde : le SHA-256 du JSON canonique de son titre,
     * de son corps, de sa tête, de sa base, de son dépôt, de ses commits, chacun son SHA et son message, et du nombre de ses
     * fichiers, que la carte dit en tête, ou de ce qu'elle dit quand le runner n'a pas pu les compter : rien de ce que la
     * personne lit en haut de la carte ne change sans que l'accord cesse de couvrir. Elle reste sur la demande, jamais dans la chaîne, qui ne porte des textes que leur empreinte salée.
     */
    static String digest(String title, String body, String head, String base, String repo, List<DeliveryRunApproval.Commit> commits,
                         Integer files) {
        return digest(title, body, head, base, repo, commits, files, null);
    }

    /** L'empreinte d'une pull request, et ce que la carte dit quand le runner n'a pas pu compter ses fichiers (seulement vrai). */
    static String digest(String title, String body, String head, String base, String repo, List<DeliveryRunApproval.Commit> commits,
                         Integer files, Boolean filesUnknown) {
        ObjectNode node = JsonNodeFactory.instance.objectNode();
        node.put("base", base);
        node.put("body", body);
        if (commits != null) {
            ArrayNode listed = node.putArray("commits");
            commits.forEach(c -> listed.addObject().put("message", c.message()).put("sha", c.sha()));
        }
        if (files != null) node.put("files", files);
        if (Boolean.TRUE.equals(filesUnknown)) node.put("filesUnknown", true);
        node.put("head", head);
        node.put("repo", repo);
        node.put("title", title);
        return EvidenceChain.sha256(CanonicalJson.of(node));
    }

    /** Les commits que le runner déclare, chaque message comme le serveur garde un texte ; nuls quand il ne les dit pas. */
    static List<DeliveryRunApproval.Commit> commits(RunnerApprovalRequest.Delivery delivery) {
        return delivery.commits() == null ? null : delivery.commits().stream()
            .map(c -> new DeliveryRunApproval.Commit(c.sha(), EvidenceIntake.text(c.message()))).toList();
    }

    /** Les commits tiennent sur la carte : dits, et leurs messages dans la borne. */
    static boolean shown(List<DeliveryRunApproval.Commit> commits) {
        return commits != null && !commits.isEmpty()
            && commits.stream().mapToLong(c -> c.message().codePointCount(0, c.message().length())).sum() <= MAX_COMMIT_TEXT;
    }

    /**
     * Les commits tels que le dossier les garde, un seul texte à côté de la chaîne : chacun son SHA puis son message, comme
     * {@code git log} les montre. Un seul texte, pour que deux commits au même message gardent chacun le leur.
     */
    static String commitsText(List<DeliveryRunApproval.Commit> commits) {
        StringBuilder text = new StringBuilder();
        for (DeliveryRunApproval.Commit commit : commits) {
            if (!text.isEmpty()) text.append("\n\n");
            text.append("commit ").append(commit.sha()).append("\n\n").append(commit.message());
        }
        return text.toString();
    }

    /**
     * Une visibilité que la carte montre et que le serveur compare : privée ou publique. Inconnue, interne ou autre : pas
     * d'accord unique, la pull request se demande à part.
     */
    static boolean knownVisibility(String visibility) {
        return "private".equals(visibility) || "public".equals(visibility);
    }

    /**
     * La poussée peut couvrir sa pull request : jugée sur un fait, une visibilité connue, la pull request sur le dépôt du
     * projet, ses commits dits et dans la borne, et des règles qui ne refusent pas de l'ouvrir sur les faits de la poussée, ni ne la demandent à d'autres
     * personnes ou à plus d'une signature : {@link #refused} la renverrait sinon à une seconde demande. Le runner fait le même calcul avant
     * de composer la pull request : la carte ne propose « Push and open » que là où l'accord la couvrira.
     */
    static boolean canCover(RulesBundle bundle, List<Map<String, String>> facts, RunnerApprovalRequest.Delivery delivery,
                            DeliveryRun run) {
        if (facts == null || facts.size() != 1 || delivery == null || !knownVisibility(facts.getFirst().get("repoVisibility"))
            || !ofProject(delivery.repo(), run) || !shown(commits(delivery))) {
            return false;
        }
        Map<String, String> opening = new LinkedHashMap<>(facts.getFirst());
        opening.put("action", DeliveryRunApproval.PR_OPEN);
        RulesEngine.Decision opened = RulesEngine.decideAll(bundle, List.of(opening));
        return !RulesEngine.DENY.equals(opened.effect())
            && (!RulesEngine.ASK.equals(opened.effect()) || RuleApprovers.ordinary(opened.require()));
    }

    /** Le dépôt de la pull request est celui du projet de la mission. */
    static boolean ofProject(String repo, DeliveryRun run) {
        String own = run.getIssue() == null || run.getIssue().getProject() == null ? null : run.getIssue().getProject().getRepoFullName();
        return repo != null && own != null && repo.equalsIgnoreCase(own);
    }

    /** La pull request que la demande montre, telle que le serveur la garde, avec les faits de la poussée qui la porte. */
    static DeliveryRunApproval.Delivery of(RunnerApprovalRequest.Delivery delivery, List<Map<String, String>> facts) {
        String title = EvidenceIntake.text(delivery.title());
        String body = EvidenceIntake.text(delivery.body());
        Map<String, String> pushed = facts != null && facts.size() == 1 ? facts.getFirst() : null;
        List<DeliveryRunApproval.Commit> commits = commits(delivery);
        Boolean unknown = unknown(delivery);
        return new DeliveryRunApproval.Delivery(title, body, delivery.head(), delivery.base(), delivery.repo(), commits,
            pushed == null ? null : pushed.get("repoVisibility"), pushed,
            digest(title, body, delivery.head(), delivery.base(), delivery.repo(), commits, delivery.files(), unknown),
            delivery.files(), unknown);
    }

    /** Vrai seulement quand le runner dit qu'il n'a pas pu compter les fichiers ; null sinon, comme un runner d'avant. */
    static Boolean unknown(RunnerApprovalRequest.Delivery delivery) {
        return Boolean.TRUE.equals(delivery.filesUnknown()) ? Boolean.TRUE : null;
    }

    /**
     * Pourquoi l'accord ne couvre pas cette pull request ; null quand il la couvre. Il la couvre quand il est de ce run, que
     * la mission tourne encore, qu'il accorde une poussée qui couvre la pull request avec « Push and open the pull
     * request », sans obligation de plus, qu'il n'a encore rien couvert, et que la personne l'a donné il y a moins de
     * {@link #WINDOW} ; que la demande ouvre la pull request avec les
     * faits de la poussée, sur le dépôt du projet, dont la visibilité, privée ou publique, est celle que la personne a vue ;
     * que la pull request est celle que la personne a lue, ses commits compris, à l'empreinte près ; et que les règles la
     * demandent à la seule personne qui a délégué.
     */
    static String refused(DeliveryRun run, DeliveryRunApproval agreement, RunnerApprovalRequest ruling,
                          List<Map<String, String>> facts, RulesEngine.Decision judged, LocalDateTime now) {
        Refusal refusal = refusal(run, agreement, ruling, facts, judged, now);
        return refusal == null ? null : refusal.why();
    }

    /** {@link #refused}, avec la raison que la carte dit ; null quand l'accord couvre la pull request. */
    static Refusal refusal(DeliveryRun run, DeliveryRunApproval agreement, RunnerApprovalRequest ruling,
                           List<Map<String, String>> facts, RulesEngine.Decision judged, LocalDateTime now) {
        if (agreement == null) {
            return new Refusal(null, "no such approval in this mission");
        }
        if (run.getStatus() != DeliveryRunStatus.RUNNING) {
            return new Refusal(null, "the mission has ended");
        }
        if (!agreement.coversPullRequest() || !PUSH.equals(agreement.getAction()) || agreement.getDelivery() == null) {
            return new Refusal(null, "the approval is not for a push that covers the pull request");
        }
        if (agreement.getStatus() != DeliveryApprovalStatus.ALLOWED
            || !DeliveryRunApproval.PUSH_AND_OPEN.equals(agreement.getChoice())) {
            return new Refusal(null, "the person did not approve the pull request with the push");
        }
        if (agreement.getUsedAt() != null) {
            return new Refusal(USED, "the approval already covered a pull request");
        }
        if (agreement.getDecidedAt() == null || now.isAfter(agreement.getDecidedAt().plus(WINDOW))) {
            return new Refusal(LATE, "the person approved it more than " + WINDOW.toMinutes() + " minutes ago");
        }
        if (agreement.obligations() != null) {
            return new Refusal(RULES, "the push needed more than the person who delegated");
        }
        if (!DeliveryRunApproval.PR_OPEN.equals(ruling.action()) || ruling.delivery() == null || facts == null
            || facts.size() != 1) {
            return new Refusal(OTHER, "the request does not open the pull request");
        }
        DeliveryRunApproval.Delivery kept = agreement.getDelivery();
        String visibility = facts.getFirst().get("repoVisibility");
        if (!knownVisibility(visibility) || !visibility.equals(kept.visibility())) {
            return new Refusal(VISIBILITY, "the visibility of the repository is not the one the person saw");
        }
        if (!ofProject(ruling.delivery().repo(), run) || !ruling.delivery().repo().equals(kept.repo())) {
            return new Refusal(OTHER, "the pull request is not on the repository of the project");
        }
        Map<String, String> expected = kept.facts() == null ? null : new LinkedHashMap<>(kept.facts());
        if (expected == null) {
            return new Refusal(OTHER, "the approval does not say what the push was judged on");
        }
        expected.put("action", DeliveryRunApproval.PR_OPEN);
        if (!expected.equals(facts.getFirst())) {
            return new Refusal(OTHER, "the pull request is not judged on the facts of the push");
        }
        RunnerApprovalRequest.Delivery sent = ruling.delivery();
        String digest = digest(EvidenceIntake.text(sent.title()), EvidenceIntake.text(sent.body()), sent.head(), sent.base(),
            sent.repo(), commits(sent), sent.files(), unknown(sent));
        if (!digest.equals(kept.digest())) {
            return new Refusal(CHANGED, "the pull request is not the one the person approved");
        }
        if (judged == null || !RulesEngine.ASK.equals(judged.effect()) || !RuleApprovers.ordinary(judged.require())) {
            return new Refusal(RULES, "the rules ask more than the person who delegated for the pull request");
        }
        return null;
    }
}
