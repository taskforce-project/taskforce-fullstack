package com.taskforce.tf_api.modules.licensing.domain;

import java.time.LocalDateTime;
import java.util.UUID;

import com.taskforce.tf_api.core.model.User;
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
 * Une organisation du service en ligne : ce que paie un abonnement, par personne et par mois (le CEO, 06/12/2026). Elle
 * porte ce que la licence de ses membres dit : son offre, ses sièges, et la fin de la période couverte. L'interface
 * l'appelle une équipe ; le code ne le peut pas, {@code Team} étant l'équipe d'un espace de travail.
 */
@Entity
@Table(name = "organizations")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Organization extends AuditableEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** L'identifiant que la licence montre : jamais celui de la base. */
    @Column(nullable = false, unique = true, updatable = false)
    private UUID uuid;

    @Column(nullable = false, length = 120)
    private String name;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "owner_id", nullable = false)
    private User owner;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private OrganizationPlan plan;

    @Column(nullable = false)
    private int seats;

    /** Fin de la période couverte (UTC) : l'organisation est active avant. */
    @Column(name = "paid_until", nullable = false)
    private LocalDateTime paidUntil;

    /** L'organisation est active à cet instant (UTC). */
    public boolean activeAt(LocalDateTime now) {
        return now.isBefore(paidUntil);
    }
}
