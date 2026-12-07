package com.taskforce.tf_api.core.model;

import java.time.LocalDateTime;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Une source de l'espace (ADR-032, V136) : une adresse du web qu'un propriétaire ou un administrateur donne aux agents. Une
 * page dont l'adresse en est une, ou qui est sous elle quand elle finit par « / », est « fournie » : l'agent la lit sans
 * demander. Chaque mission en emporte la liste, que son dossier garde.
 */
@Entity
@Table(
    name = "workspace_sources",
    uniqueConstraints = @UniqueConstraint(name = "uq_workspace_sources_url", columnNames = {"workspace_id", "url"})
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WorkspaceSource {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "workspace_id", nullable = false)
    private Long workspaceId;

    /** L'adresse, telle qu'elle a été donnée, sans les espaces autour : {@code http} ou {@code https}, jamais locale. */
    @Column(nullable = false, length = 2048)
    private String url;

    /** Pourquoi elle y est, en quelques mots ; null sans note. */
    @Column(length = 300)
    private String note;

    /** Qui l'a donnée ; null quand cette personne n'existe plus. */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "added_by")
    private User addedBy;

    @Column(name = "added_at", nullable = false)
    private LocalDateTime addedAt;
}
