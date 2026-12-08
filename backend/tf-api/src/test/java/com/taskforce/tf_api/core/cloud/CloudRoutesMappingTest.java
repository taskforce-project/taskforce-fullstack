package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.support.StaticApplicationContext;
import org.springframework.core.MethodIntrospector;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.core.type.AnnotationMetadata;
import org.springframework.core.type.classreading.CachingMetadataReaderFactory;
import org.springframework.core.type.classreading.MetadataReaderFactory;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.stereotype.Controller;
import org.springframework.util.ClassUtils;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * Ce que le service en ligne sert vraiment : chaque route que déclare un contrôleur du backend, lue par Spring MVC lui-même
 * ({@link RequestMappingHandlerMapping}, comme au démarrage du serveur), passe par le filtre du profil {@code cloud}.
 * Seules les routes de {@link CloudRoutes#OPEN} doivent passer, chacune par sa méthode ; une route ajoutée plus tard,
 * même à côté d'une route du compte, fait échouer ce test tant qu'on ne l'a pas ouverte exprès (R159 sur #569, M1).
 *
 * <p>Sans contexte Spring : le contexte complet ne démarre pas dans les essais (Keycloak, SMTP), et ce test doit voir
 * tous les contrôleurs, ceux qu'un profil coupe compris : fermés en ligne, ils le restent s'ils reviennent.</p>
 */
@DisplayName("CloudRoutes — chaque route des contrôleurs, ouverte en ligne seulement si la liste la nomme")
class CloudRoutesMappingTest {

    /** Une route d'un contrôleur : sa méthode HTTP et son motif, tels que Spring MVC les enregistre. */
    record Mapping(String method, String pattern, String controller) {

        String key() {
            return method + " " + pattern;
        }
    }

    /** Les méthodes qu'accepte une route qui n'en déclare aucune. */
    private static final List<String> ANY_METHOD = List.of("GET", "POST", "PUT", "PATCH", "DELETE");

    /** Les sondes des conteneurs, servies par Actuator et non par un contrôleur. */
    private static final Set<String> SERVED_BY_ACTUATOR = Set.of("GET /livez", "GET /readyz");

    /** Une variable de chemin ({@code {id}}, {@code {id:\d+}}, {@code {*rest}}) : un exemple de valeur la remplace. */
    private static final Pattern VARIABLE = Pattern.compile("\\{[^}]+}");

    private static List<Mapping> mappings;

    /**
     * Les classes du code principal, lues sans les charger : un balayage de composants de Spring écarterait celles qu'un
     * profil ou une propriété coupe ({@code @Profile("desktop")}, {@code @ConditionalOnProperty}), et l'essai doit toutes
     * les voir. Les classes d'essai n'y sont pas : la racine est celle du code principal.
     */
    @BeforeAll
    static void readTheControllers() throws Exception {
        MappingReader reader = new MappingReader();
        PathMatchingResourcePatternResolver resolver = new PathMatchingResourcePatternResolver();
        MetadataReaderFactory metadata = new CachingMetadataReaderFactory(resolver);
        String mainClasses = CloudRoutes.class.getProtectionDomain().getCodeSource().getLocation().toString();
        List<Mapping> found = new ArrayList<>();
        for (Resource resource : resolver.getResources(mainClasses + "com/taskforce/tf_api/**/*.class")) {
            AnnotationMetadata annotations = metadata.getMetadataReader(resource).getAnnotationMetadata();
            if (!annotations.isConcrete() || !annotations.isAnnotated(Controller.class.getName())) {
                continue;
            }
            Class<?> type = ClassUtils.resolveClassName(annotations.getClassName(), CloudRoutesMappingTest.class.getClassLoader());
            Map<Method, RequestMappingInfo> methods = MethodIntrospector.selectMethods(type,
                (MethodIntrospector.MetadataLookup<RequestMappingInfo>) method -> reader.read(method, type));
            methods.values().forEach(info -> {
                Set<RequestMethod> declared = info.getMethodsCondition().getMethods();
                List<String> verbs = declared.isEmpty() ? ANY_METHOD : declared.stream().map(RequestMethod::name).toList();
                for (String pattern : info.getPatternValues()) {
                    verbs.forEach(verb -> found.add(new Mapping(verb, pattern, type.getSimpleName())));
                }
            });
        }
        mappings = List.copyOf(found);
    }

    @Test
    @DisplayName("les contrôleurs sont tous lus, et ils déclarent bien plus de routes que le service n'en sert")
    void reads_every_controller() {
        Set<String> keys = mappings.stream().map(Mapping::key).collect(Collectors.toSet());
        assertThat(mappings).hasSizeGreaterThan(CloudRoutes.OPEN.size() * 5);
        // Une route de chaque famille : le compte, la copie fermée, les jetons, un runner, le travail.
        assertThat(keys).contains("POST /api/auth/login", "POST /api/auth/desktop/transfer/workspace-import",
            "GET /api/users/me/tokens", "POST /api/auth/runner/token", "POST /api/users/me/avatar");
        assertThat(keys).anyMatch(key -> key.startsWith("GET /api/workspaces/"));
        // Des contrôleurs qu'un profil ou une propriété coupe : fermés en ligne, l'essai les voit quand même.
        assertThat(mappings).extracting(Mapping::controller)
            .contains("RunnerAuthController", "DesktopAiController", "DesktopObjectController");
    }

    @Test
    @DisplayName("seules les routes de la liste passent le filtre en ligne, chacune par sa méthode")
    void only_the_listed_routes_pass_the_filter() throws Exception {
        Set<String> listed = listed();
        Set<String> wrong = new TreeSet<>();
        for (Mapping mapping : mappings) {
            boolean shouldPass = listed.contains(mapping.key());
            if (passesTheFilter(mapping.method(), example(mapping.pattern())) != shouldPass) {
                wrong.add((shouldPass ? "closed but listed: " : "open but not listed: ") + mapping.key()
                    + " (" + mapping.controller() + ")");
            }
        }
        assertThat(wrong).isEmpty();
    }

    @Test
    @DisplayName("chaque route de la liste existe chez un contrôleur, avec cette méthode")
    void every_listed_route_exists() {
        Set<String> declared = mappings.stream().map(Mapping::key).collect(Collectors.toSet());
        Set<String> missing = new TreeSet<>(listed());
        missing.removeAll(declared);
        missing.removeAll(SERVED_BY_ACTUATOR);
        assertThat(missing).isEmpty();
    }

    private static Set<String> listed() {
        return CloudRoutes.OPEN.stream().map(route -> route.method().name() + " " + route.pattern())
            .collect(Collectors.toCollection(TreeSet::new));
    }

    /** Un chemin que le motif accepte : chaque variable prend la valeur {@code 1}, chaque joker un segment. */
    private static String example(String pattern) {
        String path = VARIABLE.matcher(pattern).replaceAll("1").replace("**", "x").replace("*", "x");
        return path.isEmpty() ? "/" : path;
    }

    private static boolean passesTheFilter(String method, String path) throws Exception {
        MockFilterChain chain = new MockFilterChain();
        new CloudRouteFilter().doFilter(new MockHttpServletRequest(method, path), new MockHttpServletResponse(), chain);
        return chain.getRequest() != null;
    }

    /** Le lecteur de routes de Spring MVC, sans contexte d'application : il construit ce que le serveur enregistrerait. */
    private static final class MappingReader extends RequestMappingHandlerMapping {

        MappingReader() {
            StaticApplicationContext context = new StaticApplicationContext();
            context.refresh();
            setApplicationContext(context);
            afterPropertiesSet();
        }

        RequestMappingInfo read(Method method, Class<?> type) {
            return getMappingForMethod(method, type);
        }
    }
}
