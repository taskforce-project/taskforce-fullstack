package com.taskforce.tf_api.core.model;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import com.taskforce.tf_api.core.enums.DeliveryApprovalStatus;
import com.taskforce.tf_api.core.harness.rules.RulesEngine;
import com.taskforce.tf_api.shared.audit.AuditableEntity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Demande de validation d'une action de l'agent (OSS-5.4) : l'outil, ce qu'il ferait, et la décision de la personne
 * qui a délégué. Le runner la lit jusqu'à décision ou expiration ; tout ce qui n'est pas {@code ALLOWED} est un refus.
 */
@Entity
@Table(name = "delivery_run_approvals")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DeliveryRunApproval extends AuditableEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "run_id", nullable = false)
    private DeliveryRun run;

    @Column(nullable = false, length = 120)
    private String tool;

    /** Ce que l'action ferait (commande, fichier, adresse), en entier, tel que la personne l'accorde (V136). */
    @Column(nullable = false, length = 4000)
    private String summary;

    /** Qui demande : {@code agent} (une action de l'agent) ou {@code runner} (TaskForce lui-même : sortie, tests, départ). */
    @Column(name = "asked_by", nullable = false, length = 16)
    @Builder.Default
    private String askedBy = "agent";

    /** L'action jugée par les règles ({@code web.search}, {@code shell}, {@code git.push}...), vide si le runner ne l'a pas dite. */
    @Column(length = 40)
    private String action;

    /** La règle qui demande, et sa raison telle qu'elle s'écrit pour la personne (R78) ; vides quand aucune ne couvre l'action. */
    @Column(name = "rule_id", length = 120)
    private String ruleId;

    @Column(name = "rule_reason", length = 500)
    private String ruleReason;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    @Builder.Default
    private DeliveryApprovalStatus status = DeliveryApprovalStatus.PENDING;

    /** Portée d'un accord : {@code ONCE}, ou {@code MISSION} pour le reste de la mission (R46) ; vide tant qu'on n'a pas répondu. */
    @Column(length = 16)
    private String scope;

    @Column(name = "expires_at", nullable = false)
    private LocalDateTime expiresAt;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "decided_by")
    private User decidedBy;

    @Column(name = "decided_at")
    private LocalDateTime decidedAt;

    /**
     * Ce qu'une règle de l'entreprise demande à cet accord (R98, V125) : les listes de personnes désignées
     * ({@code person:<id>}, {@code role:admin}...), une personne de chaque liste ; nul pour un accord ordinaire, que la
     * personne qui a délégué donne seule.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "approvers", columnDefinition = "jsonb")
    private List<List<String>> approvers;

    /** Le nombre de personnes distinctes qui accordent. */
    @Column(name = "signatures", nullable = false)
    @Builder.Default
    private int signatures = 1;

    /** La personne qui a délégué ne signe pas (la séparation de qui prépare et de qui signe). */
    @Column(name = "separate_roles", nullable = false)
    @Builder.Default
    private boolean separateRoles = false;

    /**
     * La décision lie (V129) : une couche de l'entreprise, une règle qui porte des obligations (qui accorde, combien de
     * signatures, un seuil) ou le socle. Un accord y vaut pour cet appel seulement, jamais pour le reste de la mission.
     */
    @Column(nullable = false)
    @Builder.Default
    private boolean binding = false;

    /** Ce que la poussée couvre aussi quand la personne le choisit : {@code pr.open} (V143, B2) ; nul pour une autre demande. */
    @Column(length = 32)
    private String covers;

    /** Ce que la personne a choisi pour une demande qui couvre : {@link #PUSH_AND_OPEN} ou {@link #PUSH_ONLY} (V143). */
    @Column(length = 16)
    private String choice;

    /** La pull request que la demande montre, en entier, telle que le runner la déclare, et son empreinte (V143). */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(columnDefinition = "jsonb")
    private Delivery delivery;

    /** L'accord de la poussée qui a couvert cette demande de pull request : elle est passée sans carte (V143). */
    @Column(name = "covered_by")
    private Long coveredBy;

    /** L'accord a couvert sa pull request : il ne sert qu'une fois (V143). */
    @Column(name = "used_at")
    private LocalDateTime usedAt;

    /**
     * Pourquoi cette pull request se demande alors que la personne l'avait accordée avec sa poussée, la raison de
     * {@code DeliveryAgreements} ({@code late}, {@code changed}...) ; et cet accord ({@code notCoveredBy}). Nuls sinon (V145).
     */
    @Column(name = "not_covered", length = 16)
    private String notCovered;

    @Column(name = "not_covered_by")
    private Long notCoveredBy;

    /**
     * Une poussée qu'une pull request suivra, dont les commits ne tiennent pas sur la carte : combien partent. La poussée se
     * demande seule, et la pull request après elle (V145).
     */
    @Column(name = "unshown_commits")
    private Integer unshownCommits;

    public static final String PR_OPEN = "pr.open";
    public static final String PUSH_AND_OPEN = "PUSH_AND_OPEN";
    public static final String PUSH_ONLY = "PUSH_ONLY";

    /**
     * Une pull request telle qu'elle partira : son titre et son corps, que le runner a rendus inertes et que la personne lit
     * en entier, puis ce que le runner déclare (le commit, la base, le dépôt et sa visibilité, combien de fichiers elle
     * change), et ses commits, chacun avec son message entier ; nuls pour un runner qui ne les dit pas ; {@code facts} : les faits
     * de la poussée qui la couvre, que la demande de la pull request doit reprendre ; {@code digest} : l'empreinte que le
     * serveur calcule sur ce qu'il garde ({@code DeliveryAgreements.digest}).
     */
    public record Delivery(String title, String body, String head, String base, String repo, List<Commit> commits,
                           String visibility, Map<String, String> facts, String digest, Integer files, Boolean filesUnknown) {

        /** Une pull request dont le runner a compté les fichiers, ou ne dit pas qu'il n'a pas pu. */
        public Delivery(String title, String body, String head, String base, String repo, List<Commit> commits,
                        String visibility, Map<String, String> facts, String digest, Integer files) {
            this(title, body, head, base, repo, commits, visibility, facts, digest, files, null);
        }

        /** Une pull request sans le nombre de ses fichiers, comme la gardait le serveur avant V145. */
        public Delivery(String title, String body, String head, String base, String repo, List<Commit> commits,
                        String visibility, Map<String, String> facts, String digest) {
            this(title, body, head, base, repo, commits, visibility, facts, digest, null, null);
        }
    }

    /** Un commit de la pull request : son SHA et son message, tels que la personne les lit sur la carte. */
    public record Commit(String sha, String message) {
    }

    /** Une poussée qui couvre la pull request, quand la personne choisit « Push and open the pull request ». */
    public boolean coversPullRequest() {
        return PR_OPEN.equals(covers);
    }

    /** Les obligations de l'accord, telles que le moteur les a rendues ; nulles pour un accord ordinaire. */
    public RulesEngine.Obligations obligations() {
        if ((approvers == null || approvers.isEmpty()) && signatures <= 1 && !separateRoles) {
            return null;
        }
        return new RulesEngine.Obligations(approvers == null ? List.of() : approvers, Math.max(1, signatures), separateRoles);
    }
}
