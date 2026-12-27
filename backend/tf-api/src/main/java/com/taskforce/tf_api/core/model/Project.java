package com.taskforce.tf_api.core.model;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UpdateTimestamp;
import org.hibernate.type.SqlTypes;

import com.taskforce.tf_api.core.enums.ProjectStatus;

import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.OneToMany;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Projet appartenant à un workspace.
 * Un projet regroupe des issues, membres et labels.
 * L'identifiant (ex: "WEB") est unique par workspace et sert de préfixe aux issues.
 */
@Entity
@Table(
    name = "projects",
    indexes = {
        @Index(name = "idx_projects_workspace_id", columnList = "workspace_id"),
        @Index(name = "idx_projects_status",       columnList = "status"),
        @Index(name = "idx_projects_created_by",   columnList = "created_by")
    },
    uniqueConstraints = {
        @UniqueConstraint(name = "uq_project_identifier", columnNames = {"workspace_id", "identifier"})
    }
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Project {

    /**
     * La forme d'une clé de projet, le préfixe de ses issues (« WEB », « API-V2 »), quel que soit le chemin qui la crée :
     * l'API, un agent par le MCP, l'import d'un outil ou d'un fichier (R159 de #598). Une clé d'issue la redit telle quelle,
     * jusque dans la carte de Cortex : elle n'y porte ainsi que des capitales, des chiffres et des tirets.
     */
    public static final String KEY_PATTERN = "^[A-Z0-9][A-Z0-9-]*$";
    public static final int KEY_MIN = 2;
    public static final int KEY_MAX = 10;
    /** Ce que dit un refus, pour que celui qui l'a écrite, une personne ou un agent, la corrige. */
    public static final String KEY_FORM = "A project key has 2 to 10 capital letters, digits or hyphens, and starts with a "
        + "letter or a digit, like WEB or API-V2.";
    private static final java.util.regex.Pattern KEY = java.util.regex.Pattern.compile(KEY_PATTERN);

    /** Une clé de cette forme ; null n'en est pas une. */
    public static boolean isKey(String key) {
        return key != null && key.length() >= KEY_MIN && key.length() <= KEY_MAX && KEY.matcher(key).matches();
    }

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Workspace auquel ce projet appartient */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "workspace_id", nullable = false)
    private Workspace workspace;

    @Column(nullable = false, length = 150)
    private String name;

    /** Identifiant court unique au sein du workspace (ex: "WEB", "API") */
    @Column(nullable = false, length = 10)
    private String identifier;

    @Column(length = 1000)
    private String description;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Column(name = "status", nullable = false)
    @Builder.Default
    private ProjectStatus status = ProjectStatus.ACTIVE;

    @Column(name = "is_public", nullable = false)
    @Builder.Default
    private boolean isPublic = false;

    /** URL de l'icône/logo du projet (image uploadée, emoji unicode ou lucide:IconName) */
    @Column(name = "icon_url", columnDefinition = "TEXT")
    private String iconUrl;

    /** Couleur d'accent (classe Tailwind, ex: "bg-shape-blue"). Défaut neutre. */
    @Column(nullable = false, length = 50)
    @Builder.Default
    private String color = "bg-primary";

    /** Mode « montée en compétence » : autorise le bonus stretch du Smart Assign (PROD-1.8 Phase 3). */
    @Column(name = "growth_mode", nullable = false)
    @Builder.Default
    private boolean growthMode = false;

    /** Fournisseur du dépôt de code lié ("github", ...). NULL = aucun dépôt (TF-AGENT-DELIVERY). */
    @Column(name = "repo_provider", length = 30)
    private String repoProvider;

    /** Dépôt de code lié au format "owner/name" chez le provider. Sert de défaut au coding agent. */
    @Column(name = "repo_full_name", length = 255)
    private String repoFullName;

    /**
     * Commande de test du projet (« npm test »), lancée par le runner après le travail de l'agent (S1, R32). NULL :
     * aucun test lancé.
     */
    @Column(name = "test_command", length = 500)
    private String testCommand;

    /**
     * D'où viennent le nom et la description du projet (V142) : un agent les a écrits par TaskForce, et une mission qui les
     * lit lit un contenu du dehors (ADR-032). Le niveau ne descend jamais : une personne qui les change garde la marque.
     * Seul le serveur le pose, par {@link #written}.
     */
    @Enumerated(EnumType.STRING)
    @Column(name = "origin", nullable = false, length = 10)
    @Builder.Default
    @Setter(AccessLevel.NONE)
    private TextOrigin origin = TextOrigin.PEOPLE;

    /** Son nom ou sa description vient d'être écrit, au niveau {@code level} : le pire des deux reste. */
    public void written(TextOrigin level) {
        origin = origin.worst(level);
    }

    /** Utilisateur ayant créé le projet */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "created_by", nullable = false)
    private User createdBy;

    @OneToMany(mappedBy = "project", cascade = CascadeType.ALL, orphanRemoval = true)
    @Builder.Default
    private List<ProjectMember> members = new ArrayList<>();

    @OneToMany(mappedBy = "project", cascade = CascadeType.ALL, orphanRemoval = true)
    @Builder.Default
    private List<ProjectLabel> labels = new ArrayList<>();

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;
}
