package com.taskforce.tf_api.core.api;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import com.taskforce.tf_api.core.dto.request.RunnerApprovalRequest;
import com.taskforce.tf_api.core.dto.request.RunnerChangesRequest;
import com.taskforce.tf_api.core.dto.request.RunnerEventsRequest;
import com.taskforce.tf_api.core.dto.request.RunnerResultRequest;
import com.taskforce.tf_api.core.dto.request.RunnerReadinessRequest;
import com.taskforce.tf_api.core.config.DeliverySessionFilterConfig;
import com.taskforce.tf_api.core.dto.response.RunnerApprovalResponse;
import com.taskforce.tf_api.core.dto.response.RunnerClaimResponse;
import com.taskforce.tf_api.core.dto.response.RunnerCommandResponse;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.core.repository.WorkspaceMemberRepository;
import com.taskforce.tf_api.core.repository.WorkspaceRepository;
import com.taskforce.tf_api.core.security.DeliverySessionFilter;
import com.taskforce.tf_api.core.service.delivery.LocalRunnerService;
import com.taskforce.tf_api.core.service.delivery.LocalRunnerSettings;
import com.taskforce.tf_api.core.service.delivery.MissionChangesService;
import com.taskforce.tf_api.core.service.delivery.RunnerIdentity;
import com.taskforce.tf_api.core.service.delivery.RunnerIdentityResolver;
import com.taskforce.tf_api.shared.security.SecurityConfig;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Tranche web des endpoints machine du runner local (ADR-013), filtre de session déléguée branché comme
 * en production. Contrat HTTP + règle d'accès : un jeton de runner, jamais un jeton d'utilisateur.
 */
@WebMvcTest(DeliveryRunnerController.class)
@Import({SecurityConfig.class, LocalRunnerSettings.class, RunnerIdentityResolver.class,
    DeliverySessionFilter.class, DeliverySessionFilterConfig.class})
@TestPropertySource(properties = "delivery.local-runner.enabled=true")
@ActiveProfiles("test")
@DisplayName("DeliveryRunnerController (@WebMvcTest)")
class DeliveryRunnerControllerWebMvcTest {

    @Autowired private MockMvc mockMvc;

    @MockitoBean private LocalRunnerService localRunnerService;
    @MockitoBean private MissionChangesService missionChanges;
    @MockitoBean private UserRepository userRepository;                       // WorkspaceAccessInterceptor
    @MockitoBean private WorkspaceRepository workspaceRepository;             // WorkspaceAccessInterceptor
    @MockitoBean private WorkspaceMemberRepository workspaceMemberRepository; // WorkspaceAccessInterceptor

    private static RequestPostProcessor runner() {
        return jwt().jwt(b -> b
            .claim("azp", "tf-runner-pierre")
            .claim("preferred_username", "service-account-tf-runner-pierre")
            .claim("realm_access", Map.of("roles", List.of("delivery-runner")))
            .claim("tf_runner_owner", "pierre@taskforce.dev"));
    }

    private static RequestPostProcessor user() {
        return jwt().jwt(b -> b.claim("azp", "taskforce-api").claim("email", "dev@it.dev"));
    }

    @Test
    @DisplayName("POST /claim : un runner reçoit le brief du run réclamé")
    void claim_returns_brief() throws Exception {
        when(localRunnerService.claim(eq(new RunnerIdentity("tf-runner-pierre", "pierre@taskforce.dev")), any()))
            .thenReturn(Optional.of(new RunnerClaimResponse(100L, 55L, "WEB-4", "Fix the footer", "Details",
                12L, "Website", "acme", "acme/website", "claude-sonnet-5", LocalDateTime.now().plusHours(2), null, "npm test")));

        mockMvc.perform(post("/api/delivery/runner/claim").with(runner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.runId").value(100))
            .andExpect(jsonPath("$.data.issueKey").value("WEB-4"))
            .andExpect(jsonPath("$.data.workspaceSlug").value("acme"))
            .andExpect(jsonPath("$.data.repoFullName").value("acme/website"))
            .andExpect(jsonPath("$.data.testCommand").value("npm test"))
            // Ce serveur garde le résultat d'une commande sortie de la copie : le runner le lui envoie.
            .andExpect(jsonPath("$.data.keepsCommandOutputs").value(true))
            // Et l'arbre du travail : un runner n'envoie les sous-agents qu'à un serveur qui le dit.
            .andExpect(jsonPath("$.data.keepsWorkTree").value(true));
    }

    @Test
    @DisplayName("POST /claim : file vide -> 200 avec data null")
    void claim_empty() throws Exception {
        when(localRunnerService.claim(any(), any())).thenReturn(Optional.empty());

        mockMvc.perform(post("/api/delivery/runner/claim").with(runner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data").doesNotExist());
    }

    @Test
    @DisplayName("POST /claim : le runner dit que l'agent ne peut pas partir ; le service le reçoit (R37)")
    void claim_passes_the_readiness() throws Exception {
        when(localRunnerService.claim(any(), any())).thenReturn(Optional.empty());

        mockMvc.perform(post("/api/delivery/runner/claim").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"agentReady\":false,\"agentProblem\":\"claude-signed-out\"}"))
            .andExpect(status().isOk());

        verify(localRunnerService).claim(any(), eq(new RunnerReadinessRequest(false, "claude-signed-out")));
    }

    @ParameterizedTest(name = "jeton d'utilisateur refusé (403) : POST {0}")
    @ValueSource(strings = {
        "/api/delivery/runner/claim",
        "/api/delivery/runner/runs/100/heartbeat",
    })
    void user_token_is_forbidden(String path) throws Exception {
        mockMvc.perform(post(path).with(user()))
            .andExpect(status().isForbidden());

        verify(localRunnerService, never()).claim(any(), any());
        verify(localRunnerService, never()).heartbeat(any(), any());
    }

    @Test
    @DisplayName("sans jeton : 401")
    void anonymous_is_unauthorized() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/claim"))
            .andExpect(status().isUnauthorized());
    }

    @Test
    @DisplayName("POST /result : résultat DONE transmis au service")
    void result_done() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/result").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"DONE\",\"summary\":\"PR opened\",\"resultUrl\":\"https://github.com/acme/website/pull/9\"}"))
            .andExpect(status().isOk());

        verify(localRunnerService).complete(eq(100L), any(RunnerIdentity.class), any());
    }

    @Test
    @DisplayName("POST /result : les faits de la carte de résultat (R78) arrivent au service")
    void result_with_the_facts_of_the_result_card() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/result").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"DONE\",\"summary\":\"Fixed 3 links\",\"resultUrl\":\"https://github.com/acme/website/pull/212\","
                    + "\"branch\":\"tf/web-28\",\"commits\":2,"
                    + "\"tests\":{\"command\":\"npm test\",\"ran\":true,\"passed\":true,\"passedCount\":12,\"total\":12}}"))
            .andExpect(status().isOk());

        ArgumentCaptor<RunnerResultRequest> sent = ArgumentCaptor.forClass(RunnerResultRequest.class);
        verify(localRunnerService).complete(eq(100L), any(RunnerIdentity.class), sent.capture());
        assertThat(sent.getValue().branch()).isEqualTo("tf/web-28");
        assertThat(sent.getValue().tests().passedCount()).isEqualTo(12);
    }

    @ParameterizedTest(name = "POST /result : corps invalide refusé (400) : {0}")
    @ValueSource(strings = {
        "{\"status\":\"MERGED\",\"summary\":\"x\"}",
        "{\"summary\":\"x\"}",
        "{\"status\":\"DONE\",\"summary\":\"x\",\"resultUrl\":\"javascript:alert(1)\"}",
        "{\"status\":\"DONE\",\"summary\":\"x\",\"resultUrl\":\"ftp://host/file\"}",
        "{\"status\":\"DONE\",\"summary\":\"x\",\"commits\":-1}",
        "{\"status\":\"DONE\",\"summary\":\"x\",\"tests\":{\"command\":\"\",\"ran\":true,\"passed\":true}}",
        "{\"status\":\"DONE\",\"summary\":\"x\",\"usage\":{\"turns\":-1}}",
        "{\"status\":\"DONE\",\"summary\":\"x\",\"usage\":{\"models\":[{\"model\":\"m\",\"input\":1}]}}",
    })
    void result_rejects_invalid_body(String body) throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/result").with(runner())
                .contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isBadRequest());

        verify(localRunnerService, never()).complete(any(), any(), any());
    }

    @Test
    @DisplayName("un runner hors de ses endpoints et sans session : 403 (jamais traité comme un utilisateur)")
    void runner_outside_its_api_is_forbidden() throws Exception {
        mockMvc.perform(post("/api/workspaces/acme/projects/12/issues").with(runner())
                .contentType(MediaType.APPLICATION_JSON).content("{\"title\":\"x\"}"))
            .andExpect(status().isForbidden());
    }

    @Test
    @DisplayName("POST /events : la chronologie du run est transmise au service")
    void events_are_saved() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"events\":[{\"kind\":\"tool\",\"tool\":\"Bash\",\"text\":\"npm test\"}]}"))
            .andExpect(status().isOk());

        verify(localRunnerService).appendEvents(eq(100L), any(RunnerIdentity.class), any());
    }

    @Test
    @DisplayName("POST /events : un sous-agent, son lancement et sa fin arrivent au service tels que le runner les dit")
    void events_carry_the_work_tree() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                    {"events":[
                      {"kind":"agent-started","text":"","body":"Read the tests","work":{"call":2,"agent":1,"started":{"name":"Read","unseen":true}}},
                      {"kind":"done","tool":"Read","text":"","work":{"call":3,"agent":1,"durationMs":14}},
                      {"kind":"agent-ended","text":"","work":{"agent":1,"ended":{"status":"completed",
                        "tokens":{"input":5,"cacheRead":0,"cacheWrite":2},"tokensFrom":"stream"}}}]}"""))
            .andExpect(status().isOk());

        ArgumentCaptor<RunnerEventsRequest> sent = ArgumentCaptor.captor();
        verify(localRunnerService).appendEvents(eq(100L), any(RunnerIdentity.class), sent.capture());
        assertThat(sent.getValue().events().get(0).work().started().unseen()).isTrue();
        assertThat(sent.getValue().events().get(1).work()).isEqualTo(new RunnerEventsRequest.Work(3, 1, 14L, null, null));
        // Un compte que le runner ne connaît pas arrive absent, jamais à zéro.
        assertThat(sent.getValue().events().get(2).work().ended().tokens().output()).isNull();
    }

    @ParameterizedTest(name = "POST /events : une place hors de ses bornes ne fait refuser ni l'événement, ni son lot : {0}")
    @ValueSource(strings = {
        "{\"call\":0}",
        "{\"agent\":-1}",
        "{\"call\":1,\"durationMs\":-5}",
        "{\"agent\":1,\"ended\":{\"status\":\"perfect\"}}",
        "{\"agent\":1,\"ended\":{}}",
        "{\"agent\":1,\"ended\":{\"status\":\"completed\",\"tokens\":{\"output\":4}}}",
        "{\"agent\":1,\"ended\":{\"status\":\"completed\",\"tokensFrom\":\"a guess\"}}",
    })
    void an_invalid_place_never_loses_the_batch(String work) throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"events\":[{\"kind\":\"agent-ended\",\"text\":\"\",\"work\":" + work + "}]}"))
            .andExpect(status().isOk());

        // Le service laisse tomber la place et le dit au dossier (MissionWorkTreeTest).
        verify(localRunnerService).appendEvents(eq(100L), any(RunnerIdentity.class), any());
    }

    @Test
    @DisplayName("POST /events : au plafond du dossier, la réponse porte la consigne d'arrêt (R159 de #551, troisième tour, c-c)")
    void the_batch_that_reaches_the_cap_says_stop() throws Exception {
        org.mockito.Mockito.when(localRunnerService.appendEvents(eq(100L), any(RunnerIdentity.class), any()))
            .thenReturn(new com.taskforce.tf_api.core.dto.response.RunnerEventsResponse(true));

        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"events\":[{\"kind\":\"tool\",\"tool\":\"Bash\",\"text\":\"npm test\"}]}"))
            .andExpect(status().isOk())
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.data.stop").value(true));
    }

    @ParameterizedTest(name = "POST /events : corps invalide refusé (400) : {0}")
    @ValueSource(strings = {
        "{\"events\":[]}",
        "{\"events\":[{\"kind\":\"shell\",\"text\":\"x\"}]}",
        "{\"events\":[{\"kind\":\"text\"}]}",
    })
    void events_reject_invalid_body(String body) throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isBadRequest());

        verify(localRunnerService, never()).appendEvents(any(), any(), any());
    }

    @Test
    @DisplayName("POST /events : des tests sous un oui gardé, tels que le runner les envoie, arrivent avec leur origine")
    void the_tests_say_under_which_yes_they_ran() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"events\":[{\"kind\":\"test\",\"tool\":\"npm test\",\"text\":\"Tests passed\",\"test\":{\"command\":\"npm test\","
                    + "\"ran\":true,\"passed\":true,\"configured\":true,\"allowedEarlier\":{\"run\":7,\"issue\":\"WEB-12\","
                    + "\"at\":\"2026-12-20T09:30:00.000Z\"}}},{\"kind\":\"test\",\"tool\":\"npm test\",\"text\":\"Tests passed\","
                    + "\"test\":{\"command\":\"npm test\",\"ran\":true,\"passed\":true,\"kept\":false}}]}"))
            .andExpect(status().isOk());

        ArgumentCaptor<RunnerEventsRequest> sent = ArgumentCaptor.forClass(RunnerEventsRequest.class);
        verify(localRunnerService).appendEvents(eq(100L), any(RunnerIdentity.class), sent.capture());
        RunnerEventsRequest.Test earlier = sent.getValue().events().get(0).test();
        assertThat(earlier.allowedEarlier()).isEqualTo(new RunnerEventsRequest.AllowedEarlier(7L, "WEB-12", "2026-12-20T09:30:00.000Z"));
        assertThat(earlier.kept()).isNull();
        assertThat(sent.getValue().events().get(1).test().kept()).isFalse();
    }

    @ParameterizedTest(name = "POST /events : une origine de oui qui n'est pas une clé, une mission et une date est refusée (400) : {0}")
    @ValueSource(strings = {
        "{\"issue\":\"The secret plan\"}",
        "{\"at\":\"yesterday\"}",
        "{\"run\":0}",
    })
    void the_origin_of_a_yes_carries_only_a_key_a_mission_and_a_date(String origin) throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/events").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"events\":[{\"kind\":\"test\",\"tool\":\"npm test\",\"text\":\"Tests passed\",\"test\":{\"command\":\"npm test\","
                    + "\"ran\":true,\"passed\":true,\"allowedEarlier\":" + origin + "}}]}"))
            .andExpect(status().isBadRequest());

        verify(localRunnerService, never()).appendEvents(any(), any(), any());
    }

    @Test
    @DisplayName("validations : une pull request dont le runner n'a pas pu compter les fichiers le dit, dans le format qu'il envoie")
    void a_delivery_says_its_files_were_not_counted() throws Exception {
        when(localRunnerService.requestApproval(eq(100L), any(RunnerIdentity.class), any()))
            .thenReturn(new RunnerApprovalResponse(9L, "PENDING", LocalDateTime.now().plusMinutes(10), null));
        String head = "a".repeat(40);
        mockMvc.perform(post("/api/delivery/runner/runs/100/approvals").with(runner())
                .contentType(MediaType.APPLICATION_JSON).content("{\"tool\":\"git push\",\"summary\":\"Push the branch\",\"askedBy\":\"runner\","
                    + "\"action\":\"git.push\",\"covers\":[\"pr.open\"],\"delivery\":{\"title\":\"WEB-12: Fix\",\"body\":\"Done.\","
                    + "\"head\":\"" + head + "\",\"base\":\"main\",\"repo\":\"acme/web\",\"commits\":[{\"sha\":\"" + head + "\","
                    + "\"message\":\"WEB-12: Fix\"}],\"filesUnknown\":true}}"))
            .andExpect(status().isOk());

        ArgumentCaptor<RunnerApprovalRequest> sent = ArgumentCaptor.forClass(RunnerApprovalRequest.class);
        verify(localRunnerService).requestApproval(eq(100L), any(RunnerIdentity.class), sent.capture());
        assertThat(sent.getValue().delivery().filesUnknown()).isTrue();
        assertThat(sent.getValue().delivery().files()).isNull();
    }

    @Test
    @DisplayName("validations : le runner ouvre une demande puis lit la décision")
    void approvals_round_trip() throws Exception {
        LocalDateTime expires = LocalDateTime.now().plusMinutes(10);
        when(localRunnerService.requestApproval(eq(100L), any(RunnerIdentity.class), any()))
            .thenReturn(new RunnerApprovalResponse(9L, "PENDING", expires, null));
        when(localRunnerService.approvalStatus(eq(100L), eq(9L), any(RunnerIdentity.class)))
            .thenReturn(new RunnerApprovalResponse(9L, "ALLOWED", expires, "MISSION"));

        mockMvc.perform(post("/api/delivery/runner/runs/100/approvals").with(runner())
                .contentType(MediaType.APPLICATION_JSON).content("{\"tool\":\"WebSearch\",\"summary\":\"electron-updater progress\","
                    + "\"action\":\"web.search\",\"rule\":\"search-web\",\"reason\":\"A web search leaves the machine.\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.approvalId").value(9))
            .andExpect(jsonPath("$.data.status").value("PENDING"));
        mockMvc.perform(get("/api/delivery/runner/runs/100/approvals/9").with(runner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.status").value("ALLOWED"))
            .andExpect(jsonPath("$.data.scope").value("MISSION"));
        ArgumentCaptor<RunnerApprovalRequest> sent = ArgumentCaptor.forClass(RunnerApprovalRequest.class);
        verify(localRunnerService).requestApproval(eq(100L), any(RunnerIdentity.class), sent.capture());
        assertThat(sent.getValue().action()).isEqualTo("web.search");
        assertThat(sent.getValue().rule()).isEqualTo("search-web");
    }

    @Test
    @DisplayName("validations : une action qui n'a pas la forme d'une action est refusée (400)")
    void approvals_refuse_an_odd_action() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/approvals").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"tool\":\"Bash\",\"summary\":\"x\",\"action\":\"<script>\"}"))
            .andExpect(status().isBadRequest());

        verify(localRunnerService, never()).requestApproval(any(), any(), any());
    }

    @Test
    @DisplayName("validations : un utilisateur ne peut pas jouer le runner (403)")
    void approvals_refuse_a_user_token() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/approvals").with(user())
                .contentType(MediaType.APPLICATION_JSON).content("{\"tool\":\"Bash\",\"summary\":\"x\"}"))
            .andExpect(status().isForbidden());

        verify(localRunnerService, never()).requestApproval(any(), any(), any());
    }

    private static final RunnerIdentity IDENTITY = new RunnerIdentity("tf-runner-pierre", "pierre@taskforce.dev");
    private static final String FILE = "{\"path\":\"a.txt\",\"status\":\"modified\",\"added\":2,\"removed\":1,\"binary\":false,\"truncated\":false,\"withheld\":false,\"revision\":\"r1\",\"body\":\"@@\"}";

    @Test
    @DisplayName("POST /runs/{id}/changes : le relevé du runner, et son drapeau « final »")
    void changes_are_saved() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/changes").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"repo\",\"base\":\"" + "a".repeat(40) + "\",\"files\":[" + FILE + "],\"more\":0,\"added\":2,\"removed\":1,\"final\":true}"))
            .andExpect(status().isOk());

        ArgumentCaptor<RunnerChangesRequest> request = ArgumentCaptor.forClass(RunnerChangesRequest.class);
        verify(missionChanges).saveChanges(eq(100L), eq(IDENTITY), request.capture());
        assertThat(request.getValue().final_()).isTrue();
        assertThat(request.getValue().files()).hasSize(1);
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
        "mode inconnu | {\"mode\":\"cloud\",\"files\":[],\"more\":0,\"added\":0,\"removed\":0,\"final\":false}",
        "base qui n'est pas un commit | {\"mode\":\"repo\",\"base\":\"HEAD; rm\",\"files\":[],\"more\":0,\"added\":0,\"removed\":0,\"final\":false}",
        "sans liste | {\"mode\":\"repo\",\"more\":0,\"added\":0,\"removed\":0,\"final\":false}",
        "statut inconnu | {\"mode\":\"repo\",\"files\":[{\"path\":\"a\",\"status\":\"moved\",\"revision\":\"r\"}],\"more\":0,\"added\":0,\"removed\":0,\"final\":false}",
        "sans empreinte | {\"mode\":\"repo\",\"files\":[{\"path\":\"a\",\"status\":\"added\"}],\"more\":0,\"added\":0,\"removed\":0,\"final\":false}",
    })
    @DisplayName("un relevé mal formé est refusé (400)")
    void changes_are_validated(String label, String body) throws Exception {
        mockMvc.perform(post("/api/delivery/runner/runs/100/changes").with(runner()).contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isBadRequest());
        verify(missionChanges, never()).saveChanges(any(), any(), any());
    }

    @Test
    @DisplayName("POST /commands : les ordres de ce runner")
    void commands_are_handed_out() throws Exception {
        when(missionChanges.takeCommands(IDENTITY)).thenReturn(List.of(new RunnerCommandResponse(9L, 100L, "REVERT_FILE", "a.txt",
            "tf/web-1-r100", "a".repeat(40), 100L, "acme/website", null, null)));

        mockMvc.perform(post("/api/delivery/runner/commands").with(runner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data[0].commandId").value(9))
            .andExpect(jsonPath("$.data[0].path").value("a.txt"))
            .andExpect(jsonPath("$.data[0].branch").value("tf/web-1-r100"));
    }

    @Test
    @DisplayName("POST /commands/{id}/result : ce que le runner a fait")
    void command_result_is_saved() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/commands/9/result").with(runner())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ok\":true,\"message\":\"Put a.txt back.\",\"commit\":\"" + "b".repeat(40) + "\",\"commits\":2,\"pushed\":true,\"trace\":[{\"action\":\"git.push\",\"effect\":\"allow\",\"rule\":\"x\"}]}"))
            .andExpect(status().isOk());

        verify(missionChanges).finishCommand(eq(9L), eq(IDENTITY), any());
    }

    @Test
    @DisplayName("POST /commands/{id}/result : sans message, refusé (la personne doit pouvoir lire ce qui s'est passé)")
    void command_result_needs_a_message() throws Exception {
        mockMvc.perform(post("/api/delivery/runner/commands/9/result").with(runner()).contentType(MediaType.APPLICATION_JSON).content("{\"ok\":false}"))
            .andExpect(status().isBadRequest());
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
        "/api/delivery/runner/commands | {}",
        "/api/delivery/runner/commands/9/result | {\"ok\":true,\"message\":\"done\"}",
        "/api/delivery/runner/runs/100/changes | {\"mode\":\"repo\",\"files\":[],\"more\":0,\"added\":0,\"removed\":0,\"final\":false}",
    })
    @DisplayName("un utilisateur ne peut pas jouer le runner (403)")
    void new_routes_refuse_a_user_token(String path, String body) throws Exception {
        mockMvc.perform(post(path).with(user()).contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isForbidden());
        verify(missionChanges, never()).takeCommands(any());
        verify(missionChanges, never()).saveChanges(any(), any(), any());
        verify(missionChanges, never()).finishCommand(any(), any(), any());
    }
}
