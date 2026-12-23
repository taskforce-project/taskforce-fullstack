package com.taskforce.tf_api.core.harness.rules;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.taskforce.tf_api.core.enums.RuleScope;
import com.taskforce.tf_api.core.model.HarnessRuleSet;
import com.taskforce.tf_api.core.model.MissionPerson;
import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.model.Workspace;
import com.taskforce.tf_api.core.repository.HarnessRuleSetRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.service.PersonIds;

/**
 * Le paquet de règles d'un travail (spécification de la v2, §6.4 ; R157) : la table de TaskForce, dont chaque règle a
 * pour propriétaire celui de l'espace (invariant 8), et au-dessus, la version en vigueur de chaque couche de
 * l'entreprise qui s'applique au travail : celle de la personne, de son rôle, du processus, du projet, puis de
 * l'organisation. Une couche ne porte dans le paquet que ce qui durcit (demander, refuser) : même un moteur d'avant les
 * couches n'en tire rien de plus permissif. Son empreinte ({@link RulesDigest}) se recalcule chez le runner, qui refuse
 * un paquet qui ne s'y accorde pas.
 *
 * <p>Le propriétaire d'une règle est une personne nommée (R2, invariant 8 ; la séance n°5 a fait remplacer le
 * {@code workspace-owner} générique par une personne, R32) : le paquet la nomme par son identifiant opaque dans
 * l'espace ({@link PersonIds}), comme le dossier, jamais par son courriel. Le dossier garde donc le paquet tel que le
 * runner l'a reçu, avec la même empreinte, et la purge d'un compte n'y laisse aucun courriel (R159, M6).</p>
 */
@Service
public class HarnessRulesService {

    static final String DEFAULT_RESOURCE = "harness/default.rules.json";
    /** Le repère de default.rules.json, que le paquet remplace par l'identifiant du propriétaire de l'espace. */
    public static final String OWNER_PLACEHOLDER = "workspace-owner";
    /** Les rôles de l'espace qu'une couche de rôle vise : celle d'ADMIN vaut aussi pour OWNER. */
    static final String OWNER_ROLE = "OWNER";
    static final String ADMIN_ROLE = "ADMIN";

    /** L'ordre des couches dans le paquet : à effet égal, la plus précise l'emporte et sa raison se lit. */
    static final List<RuleScope> ORDER = List.of(RuleScope.PERSON, RuleScope.ROLE, RuleScope.PROCESS, RuleScope.PROJECT,
        RuleScope.WORKSPACE);

    /** Ce qu'une règle d'une couche porte dans le paquet ; ses cas restent avec la couche. */
    private static final List<String> ENGINE_FIELDS = List.of("id", "when", "class", "effect", "inverse", "owner",
        "reason", "review", "text", "require");
    private static final Set<String> CONDITIONS = Set.of("action", "tool", "command", "path", "branch",
        "repoVisibility", "server", "sensitivity", "actor", "over", "host", "source");
    private static final Set<String> REQUIRE = Set.of("approvers", "signatures", "separate");

    private static final ObjectMapper JSON = new ObjectMapper();

    private final HarnessRuleSetRepository repository;
    private final WorkspaceMemberRepository members;
    private final PersonIds personIds;
    private final ArrayNode defaultRules;

    /**
     * Le travail que les règles jugent : son projet, son processus (TF-J2-2 ; aucun pour l'instant), et la personne pour
     * qui il se fait, la personne qui a délégué ou qui demande. Ce qu'on ne connaît pas reste nul : sa couche ne
     * s'applique pas.
     */
    public record Work(Long projectId, String process, Long personId) {
        public static final Work NONE = new Work(null, null, null);
    }

    /** Une couche de l'espace : sa portée, et ce qu'elle vise (le projet, le processus, le rôle, la personne). */
    public record LayerKey(RuleScope scope, String ref) {

        public static final LayerKey WORKSPACE = new LayerKey(RuleScope.WORKSPACE, null);

        public static LayerKey of(HarnessRuleSet set) {
            return switch (set.getScope()) {
                case WORKSPACE -> WORKSPACE;
                case PROJECT -> new LayerKey(RuleScope.PROJECT, String.valueOf(set.getProject().getId()));
                case PROCESS -> new LayerKey(RuleScope.PROCESS, set.getProcessKey());
                case ROLE -> new LayerKey(RuleScope.ROLE, set.getRole());
                case PERSON -> new LayerKey(RuleScope.PERSON, String.valueOf(set.getPerson().getId()));
            };
        }
    }

    /**
     * Une version de couche telle que le paquet la lit : ses règles, son numéro, son empreinte, et sa date, qui borne qui
     * un courriel d'avant la 1.18 peut encore nommer (R159 de #551, quatrième tour, d-c).
     */
    public record LayerVersion(LayerKey key, int version, String digest, List<Map<String, Object>> rules, LocalDateTime createdAt) {
    }

    public HarnessRulesService(HarnessRuleSetRepository repository, WorkspaceMemberRepository members,
                               PersonIds personIds) {
        this.repository = repository;
        this.members = members;
        this.personIds = personIds;
        this.defaultRules = loadDefaultRules();
    }

    /** Le paquet de l'espace sans projet ni personne : la table et la couche de l'organisation. */
    @Transactional(readOnly = true)
    public RulesBundle bundleFor(Workspace workspace) {
        return bundleFor(workspace, Work.NONE);
    }

    /** Le paquet d'un travail : la table, puis chaque couche de l'entreprise qui s'y applique, dans sa version en vigueur. */
    @Transactional(readOnly = true)
    public RulesBundle bundleFor(Workspace workspace, Work work) {
        return build(workspace, work, roleOf(workspace, work.personId()), currentLayers(workspace.getId()));
    }

    /** La version en vigueur de chaque couche de l'espace. */
    @Transactional(readOnly = true)
    public Map<LayerKey, LayerVersion> currentLayers(Long workspaceId) {
        Map<LayerKey, LayerVersion> current = new LinkedHashMap<>();
        for (HarnessRuleSet set : repository.findByWorkspaceIdOrderByVersionDesc(workspaceId)) {
            LayerKey key = LayerKey.of(set);
            current.putIfAbsent(key, new LayerVersion(key, set.getVersion(), set.getDigest(), set.getRules(), set.getCreatedAt()));
        }
        return current;
    }

    /** Le rôle de la personne dans l'espace ({@code OWNER}, {@code ADMIN}, {@code MEMBER}), ou null. */
    public String roleOf(Workspace workspace, Long personId) {
        if (personId == null) {
            return null;
        }
        return members.findByWorkspaceIdAndUserId(workspace.getId(), personId)
            .map(m -> m.getRole().name()).orElse(null);
    }

    /**
     * Le paquet de ces couches pour ce travail : celui qu'on remettrait si l'espace en était là. Sert au paquet en
     * vigueur comme à l'essai d'une règle avant qu'elle entre (ses cas, R98).
     */
    public RulesBundle build(Workspace workspace, Work work, String role, Map<LayerKey, LayerVersion> layers) {
        Owners owners = new Owners(workspace);
        ObjectNode bundle = JSON.createObjectNode();
        bundle.put("format", RulesBundle.FORMAT);
        bundle.put("workspace", workspace.getSlug());
        if (work.projectId() == null) {
            bundle.putNull("project");
        } else {
            bundle.put("project", work.projectId());
        }
        bundle.put("version", 1);
        ArrayNode rules = bundle.putArray("rules");
        ArrayNode applied = JSON.createArrayNode();
        int version = 1;
        for (LayerVersion layer : applicable(work, role, layers)) {
            version = Math.max(version, layer.version());
            List<Map<String, Object>> named = owners.name(layer.rules(), layer.createdAt());
            ObjectNode descriptor = applied.addObject();
            descriptor.put("scope", layer.key().scope().layer());
            if (layer.key().ref() != null) {
                descriptor.put("ref", layer.key().ref());
            }
            descriptor.put("version", layer.version());
            // L'empreinte de la couche est celle de ses règles telles que le paquet les nomme : celle que la version
            // garde, sauf pour une version d'avant la 1.18, qui nommait son auteur par son courriel et ne doit pas le
            // confirmer.
            descriptor.put("digest", named == layer.rules() && layer.digest() != null
                ? layer.digest() : digestOf(named));
            for (Map<String, Object> rule : named) {
                ObjectNode engine = engineRule(rule, layer.key().scope());
                if (engine != null) {
                    rules.add(engine);
                }
            }
        }
        rules.addAll(ownedBy(owners.ofWorkspace()));
        bundle.put("version", version);
        if (work.process() != null) {
            bundle.put("process", work.process());
        }
        if (!applied.isEmpty()) {
            bundle.set("layers", applied);
        }
        // Le socle pour lequel le paquet est émis : le runner et le vérificateur jugent avec celui-là (ADR-032).
        bundle.put("floor", RulesFloor.VERSION);
        RulesBundle unsigned = JSON.convertValue(bundle, RulesBundle.class);
        String digest = RulesDigest.of(JSON.valueToTree(unsigned));
        return new RulesBundle(unsigned.format(), unsigned.workspace(), unsigned.project(), unsigned.version(), digest,
            unsigned.issuedAt(), unsigned.rules(), unsigned.process(), unsigned.layers(), unsigned.floor());
    }

    /** L'empreinte des règles d'une version de couche : {@code sha256:} et le SHA-256 de leur JSON canonique. */
    public static String digestOf(List<Map<String, Object>> rules) {
        return RulesDigest.of(JSON.valueToTree(rules));
    }

    /**
     * Les couches qui s'appliquent à ce travail, de la plus précise à la plus large. La couche du rôle ADMIN vaut aussi
     * pour un propriétaire, comme {@code role:admin} parmi ceux qui accordent ; celle de son propre rôle passe d'abord.
     */
    static List<LayerVersion> applicable(Work work, String role, Map<LayerKey, LayerVersion> layers) {
        List<LayerVersion> out = new ArrayList<>();
        for (LayerVersion layer : layers.values()) {
            String ref = layer.key().ref();
            boolean applies = switch (layer.key().scope()) {
                case WORKSPACE -> true;
                case PROJECT -> work.projectId() != null && String.valueOf(work.projectId()).equals(ref);
                case PROCESS -> work.process() != null && work.process().equals(ref);
                case ROLE -> role != null && (role.equals(ref) || (OWNER_ROLE.equals(role) && ADMIN_ROLE.equals(ref)));
                case PERSON -> work.personId() != null && String.valueOf(work.personId()).equals(ref);
            };
            if (applies && !layer.rules().isEmpty()) {
                out.add(layer);
            }
        }
        out.sort(Comparator.comparingInt((LayerVersion l) -> ORDER.indexOf(l.key().scope()))
            .thenComparingInt(l -> l.key().scope() == RuleScope.ROLE && !Objects.equals(l.key().ref(), role) ? 1 : 0));
        return out;
    }

    /**
     * Une règle d'une couche telle que le moteur la lit : ses champs du contrat, sa couche, et rien de ce qui n'y est pas.
     * Une règle qui autorise ne durcit rien : elle n'entre pas dans le paquet (le moteur l'ignorerait de toute façon).
     * Une condition inconnue tombe : la règle couvre alors plus d'actions, ce qui ne fait que durcir.
     */
    static ObjectNode engineRule(Map<String, Object> stored, RuleScope scope) {
        Object effect = stored.get("effect");
        if (!RulesEngine.ASK.equals(effect) && !RulesEngine.DENY.equals(effect)) {
            return null;
        }
        JsonNode tree = JSON.valueToTree(stored);
        ObjectNode out = JSON.createObjectNode();
        for (String field : ENGINE_FIELDS) {
            JsonNode value = tree.get(field);
            if (value == null || value.isNull()) {
                continue;
            }
            if ("when".equals(field) && value.isObject()) {
                out.set("when", only(value, CONDITIONS));
            } else if ("require".equals(field)) {
                if (RulesEngine.ASK.equals(effect) && value.isObject()) {
                    out.set("require", only(value, REQUIRE));
                }
            } else {
                out.set(field, value);
            }
        }
        out.put("layer", scope.layer());
        return out;
    }

    private static ObjectNode only(JsonNode value, Set<String> keys) {
        ObjectNode out = JSON.createObjectNode();
        value.fields().forEachRemaining(f -> {
            if (keys.contains(f.getKey()) && !f.getValue().isNull()) {
                out.set(f.getKey(), f.getValue());
            }
        });
        return out;
    }

    /**
     * Qui répond de chaque règle, nommé comme le paquet nomme les personnes : par son identifiant opaque dans l'espace
     * (un par paquet construit, qui ne cherche chaque personne qu'une fois). Une règle d'une couche le garde ainsi
     * depuis la 1.18 ; une version d'avant nomme son auteur par son courriel, que le paquet remplace par son
     * identifiant. Ce que TaskForce ne retrouve pas (un compte purgé, un nom tapé) devient {@link PersonIds#UNKNOWN} :
     * le paquet ne nomme jamais une personne autrement. La copie du dossier lit les propriétaires de la même façon
     * ({@code MissionEvidenceService.recordCopy}).
     */
    private final class Owners {

        private final Workspace workspace;
        private final Map<String, String> byAuthor = new HashMap<>();
        private String ofWorkspace;

        Owners(Workspace workspace) {
            this.workspace = workspace;
        }

        /** Le propriétaire de l'espace, qui répond de la table de TaskForce ; sans lui, le repère du contrat. */
        String ofWorkspace() {
            if (ofWorkspace == null) {
                User owner = workspace.getOwner();
                String id = owner == null ? null : personIds.of(workspace.getId(), owner.getId());
                ofWorkspace = id == null ? OWNER_PLACEHOLDER : id;
            }
            return ofWorkspace;
        }

        /**
         * Le propriétaire qu'écrit une règle d'une version : son identifiant, le repère, ou un courriel d'avant la 1.18, lu
         * d'abord par le compte qui a écrit la règle ({@code addedBy}), le courriel seulement à défaut, pour un compte créé
         * avant la version (R159 de #551, quatrième tour, d-c).
         */
        String of(Map<String, Object> rule, LocalDateTime versionAt) {
            Object stored = rule.get("owner");
            String owner = stored == null ? "" : stored.toString();
            if (owner.startsWith(MissionPerson.PREFIX) || OWNER_PLACEHOLDER.equals(owner)) {
                return owner;
            }
            if (owner.contains("@")) {
                Object addedBy = rule.get("addedBy");
                String key = addedBy != null ? "account:" + addedBy : owner.strip().toLowerCase(Locale.ROOT) + " before " + versionAt;
                return byAuthor.computeIfAbsent(key, k -> Objects.requireNonNullElse(
                    personIds.ofAuthor(workspace.getId(), addedBy, owner, versionAt), PersonIds.UNKNOWN));
            }
            return PersonIds.UNKNOWN;
        }

        /** Les règles d'une version, chacune avec son propriétaire nommé ainsi ; la même liste quand rien ne change. */
        List<Map<String, Object>> name(List<Map<String, Object>> stored, LocalDateTime versionAt) {
            List<Map<String, Object>> out = null;
            for (int i = 0; i < stored.size(); i++) {
                Map<String, Object> rule = stored.get(i);
                String owner = of(rule, versionAt);
                if (!owner.equals(rule.get("owner"))) {
                    if (out == null) {
                        out = new ArrayList<>(stored);
                    }
                    Map<String, Object> named = new LinkedHashMap<>(rule);
                    named.put("owner", owner);
                    out.set(i, named);
                }
            }
            return out == null ? stored : out;
        }
    }

    /**
     * L'empreinte d'une version telle que le paquet la donne (R159 de #551, quatrième tour, d-d) : celle de ses règles
     * nommées par leur identifiant. Une version d'avant la 1.18 garde une empreinte calculée avec le courriel de son auteur :
     * après la purge de son compte, elle confirmerait un courriel deviné, à qui connaît le reste de la version.
     */
    public String digestAsNamed(Workspace workspace, HarnessRuleSet set) {
        List<Map<String, Object>> rules = set.getRules() == null ? List.of() : set.getRules();
        List<Map<String, Object>> named = new Owners(workspace).name(rules, set.getCreatedAt());
        return named == rules && set.getDigest() != null ? set.getDigest() : digestOf(named);
    }

    /** La table de TaskForce, dont la personne propriétaire de l'espace répond : {@code owner} est son identifiant. */
    public ArrayNode ownedBy(String owner) {
        ArrayNode rules = defaultRules.deepCopy();
        for (JsonNode rule : rules) {
            if (OWNER_PLACEHOLDER.equals(rule.path("owner").asText())) {
                ((ObjectNode) rule).put("owner", Objects.requireNonNullElse(owner, OWNER_PLACEHOLDER));
            }
        }
        return rules;
    }

    private static ArrayNode loadDefaultRules() {
        try (InputStream in = new ClassPathResource(DEFAULT_RESOURCE).getInputStream()) {
            return (ArrayNode) JSON.readTree(in).get("rules");
        } catch (IOException e) {
            throw new UncheckedIOException("Default harness rules missing: " + DEFAULT_RESOURCE, e);
        }
    }
}
