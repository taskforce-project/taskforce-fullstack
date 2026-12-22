package com.taskforce.tf_api.core.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.test.util.ReflectionTestUtils;
import org.thymeleaf.TemplateEngine;
import org.thymeleaf.context.Context;
import org.thymeleaf.spring6.SpringTemplateEngine;
import org.thymeleaf.templateresolver.ClassLoaderTemplateResolver;

import jakarta.mail.MessagingException;
import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("EmailService Tests")
class EmailServiceTest {

    @Mock
    private JavaMailSender mailSender;

    @Mock
    private TemplateEngine templateEngine;

    @InjectMocks
    private EmailService emailService;

    @Captor
    private ArgumentCaptor<MimeMessage> messageCaptor;

    private MimeMessage mimeMessage;

    @BeforeEach
    void setup() {
        ReflectionTestUtils.setField(emailService, "fromEmail", "noreply@taskforce.com");
        ReflectionTestUtils.setField(emailService, "fromName", "TaskForce");
        ReflectionTestUtils.setField(emailService, "appUrl", "http://localhost:3000");
        
        // Créer un vrai MimeMessage pour les tests (lenient pour éviter les unnecessary stubbing)
        mimeMessage = new MimeMessage((Session) null);
        lenient().when(mailSender.createMimeMessage()).thenReturn(mimeMessage);
    }

    /** Le vrai message d'un modèle, écrit avec ces valeurs. */
    private static String written(String template, Context context) {
        ClassLoaderTemplateResolver templates = new ClassLoaderTemplateResolver();
        templates.setPrefix("templates/");
        templates.setSuffix(".html");
        SpringTemplateEngine engine = new SpringTemplateEngine();
        engine.setTemplateResolver(templates);
        return engine.process(template, context);
    }

    @Nested
    @DisplayName("Send OTP Email Tests")
    class SendOtpEmailTests {

        @ParameterizedTest(name = "prénom : {0}")
        @CsvSource({"Ada, Ada", ", there"})
        @DisplayName("un code renvoyé sans prénom salue quand même la personne")
        void otpTemplate_greetsWithOrWithoutAName(String firstName, String greeting) {
            Context context = new Context();
            context.setVariable("firstName", firstName);
            context.setVariable("otpCode", "123456");

            assertThat(written("email/otp-email", context)).contains("Hi <span>" + greeting + "</span>,", "123456");
        }

        @Test
        @DisplayName("devrait envoyer email OTP avec succès")
        void sendOtpEmail_withValidData_shouldSendEmail() {
            // Given
            String toEmail = "test@example.com";
            String otpCode = "123456";
            String firstName = "John";
            String htmlContent = "<html><body>Your OTP: 123456</body></html>";

            when(templateEngine.process(eq("email/otp-email"), any(Context.class)))
                    .thenReturn(htmlContent);
            doNothing().when(mailSender).send(any(MimeMessage.class));

            // When
            emailService.sendOtpEmail(toEmail, otpCode, firstName);

            // Then
            verify(mailSender).send(any(MimeMessage.class));
            verify(templateEngine).process(eq("email/otp-email"), any(Context.class));
        }

        @Test
        @DisplayName("devrait utiliser le bon template Thymeleaf")
        void sendOtpEmail_shouldUseCorrectTemplate() {
            // Given
            String toEmail = "test@example.com";
            String otpCode = "987654";
            String firstName = "Jane";
            
            when(templateEngine.process(anyString(), any(Context.class)))
                    .thenReturn("<html>Template content</html>");

            // When
            emailService.sendOtpEmail(toEmail, otpCode, firstName);

            // Then
            verify(templateEngine).process(eq("email/otp-email"), any(Context.class));
        }

        @Test
        @DisplayName("devrait lancer exception si erreur Thymeleaf")
        void sendOtpEmail_withTemplateError_shouldThrowException() {
            // Given
            String toEmail = "test@example.com";
            when(templateEngine.process(anyString(), any(Context.class)))
                    .thenThrow(new RuntimeException("Template not found"));

            // When/Then
            assertThatThrownBy(() -> emailService.sendOtpEmail(toEmail, "123456", "John"))
                    .isInstanceOf(RuntimeException.class)
                    .hasMessageContaining("Error sending the email");
        }
    }

    @Nested
    @DisplayName("Send Welcome Email Tests")
    class SendWelcomeEmailTests {

        @Test
        @DisplayName("devrait envoyer email de bienvenue avec succès")
        void sendWelcomeEmail_withValidData_shouldSendEmail() {
            // Given
            String toEmail = "test@example.com";
            String firstName = "Alice";
            String htmlContent = "<html><body>Welcome Alice!</body></html>";

            when(templateEngine.process(eq("email/welcome-email"), any(Context.class)))
                    .thenReturn(htmlContent);
            doNothing().when(mailSender).send(any(MimeMessage.class));

            // When
            emailService.sendWelcomeEmail(toEmail, firstName);

            // Then
            verify(mailSender).send(any(MimeMessage.class));
            verify(templateEngine).process(eq("email/welcome-email"), any(Context.class));
        }

        @Test
        @DisplayName("devrait utiliser le bon template Thymeleaf")
        void sendWelcomeEmail_shouldUseCorrectTemplate() {
            // Given
            when(templateEngine.process(anyString(), any(Context.class)))
                    .thenReturn("<html>Welcome template</html>");

            // When
            emailService.sendWelcomeEmail("test@example.com", "Bob");

            // Then
            verify(templateEngine).process(eq("email/welcome-email"), any(Context.class));
        }

        @Test
        @DisplayName("le message de bienvenue mène à l'application, où l'équipe travaille")
        void welcomeTemplate_leadsToTheApp() {
            assertThat(welcome(""))
                .contains("Welcome, <span>Ada</span>", "<a href=\"http://localhost:3000\" class=\"button\">Open TaskForce</a>",
                    "Invite your team")
                .doesNotContain("desktop");
        }

        @Test
        @DisplayName("au service en ligne, le message de bienvenue mène à l'app desktop, où le travail se fait")
        void welcomeTemplate_online_leadsToTheDesktopApp() {
            assertThat(welcome("https://example.com/download"))
                .contains("Welcome, <span>Ada</span>",
                    "<a href=\"https://example.com/download\" class=\"button\">Get the desktop app</a>",
                    "<a href=\"http://localhost:3000/account\"", "Your projects stay on your computer")
                .doesNotContain("Open TaskForce", "Invite your team");
        }

        /** Le message que reçoit une personne qui vient de créer son compte. */
        private String welcome(String downloadUrl) {
            ReflectionTestUtils.setField(emailService, "downloadUrl", downloadUrl);
            when(templateEngine.process(eq("email/welcome-email"), any(Context.class)))
                .thenAnswer(call -> written(call.getArgument(0), call.getArgument(1)));
            emailService.sendWelcomeEmail("ada@example.com", "Ada");

            ArgumentCaptor<Context> values = ArgumentCaptor.forClass(Context.class);
            verify(templateEngine).process(eq("email/welcome-email"), values.capture());
            return written("email/welcome-email", values.getValue());
        }
    }

    @Nested
    @DisplayName("Send Reset Password Email Tests")
    class SendResetPasswordEmailTests {

        @Test
        @DisplayName("devrait envoyer email reset password avec succès")
        void sendResetPasswordEmail_withValidData_shouldSendEmail() {
            // Given
            String toEmail = "test@example.com";
            String resetCode = "654321";
            String firstName = "Charlie";
            String htmlContent = "<html><body>Reset code: 654321</body></html>";

            when(templateEngine.process(eq("email/reset-password-email"), any(Context.class)))
                    .thenReturn(htmlContent);
            doNothing().when(mailSender).send(any(MimeMessage.class));

            // When
            emailService.sendResetPasswordEmail(toEmail, resetCode, firstName);

            // Then
            verify(mailSender).send(any(MimeMessage.class));
            verify(templateEngine).process(eq("email/reset-password-email"), any(Context.class));
        }

        @Test
        @DisplayName("devrait utiliser le bon template Thymeleaf")
        void sendResetPasswordEmail_shouldUseCorrectTemplate() {
            // Given
            when(templateEngine.process(anyString(), any(Context.class)))
                    .thenReturn("<html>Reset template</html>");

            // When
            emailService.sendResetPasswordEmail("test@example.com", "111111", "David");

            // Then
            verify(templateEngine).process(eq("email/reset-password-email"), any(Context.class));
        }

        @Test
        @DisplayName("devrait lancer exception si erreur d'envoi")
        void sendResetPasswordEmail_withMailError_shouldThrowException() {
            // Given
            String toEmail = "test@example.com";
            when(templateEngine.process(anyString(), any(Context.class)))
                    .thenReturn("<html>Content</html>");
            doThrow(new RuntimeException("Mail server error"))
                    .when(mailSender).send(any(MimeMessage.class));

            // When/Then
            assertThatThrownBy(() -> emailService.sendResetPasswordEmail(toEmail, "123", "Eve"))
                    .isInstanceOf(RuntimeException.class)
                    .hasMessageContaining("Error sending the email");
        }
    }

    @Nested
    @DisplayName("Send Welcome Email — best-effort")
    class SendWelcomeEmailBestEffortTests {

        @Test
        @DisplayName("devrait avaler l'exception d'envoi sans la propager")
        void sendWelcomeEmail_withMailError_shouldNotThrow() {
            // Given
            when(templateEngine.process(anyString(), any(Context.class)))
                    .thenReturn("<html>Welcome</html>");
            doThrow(new RuntimeException("SMTP down"))
                    .when(mailSender).send(any(MimeMessage.class));

            // When/Then : best-effort → aucune exception propagée
            emailService.sendWelcomeEmail("test@example.com", "Frank");

            verify(mailSender).send(any(MimeMessage.class));
        }
    }

    @Nested
    @DisplayName("Send Workspace Invitation Email")
    class SendWorkspaceInvitationEmailTests {

        @Test
        @DisplayName("devrait envoyer email d'invitation workspace avec succès")
        void sendWorkspaceInvitationEmail_withValidData_shouldSendEmail() {
            // Given
            when(templateEngine.process(eq("email/workspace-invitation-email"), any(Context.class)))
                    .thenReturn("<html><body>Invitation</body></html>");
            doNothing().when(mailSender).send(any(MimeMessage.class));

            // When
            emailService.sendWorkspaceInvitationEmail(
                    "test@example.com", "Judy", "Acme", "http://localhost:3000/invite/abc");

            // Then
            verify(mailSender).send(any(MimeMessage.class));
        }

        @Test
        @DisplayName("devrait avaler l'exception d'envoi sans la propager (best-effort)")
        void sendWorkspaceInvitationEmail_withMailError_shouldNotThrow() {
            // Given
            when(templateEngine.process(eq("email/workspace-invitation-email"), any(Context.class)))
                    .thenReturn("<html><body>Invitation</body></html>");
            doThrow(new RuntimeException("SMTP down"))
                    .when(mailSender).send(any(MimeMessage.class));

            // When/Then : best-effort → aucune exception propagée
            emailService.sendWorkspaceInvitationEmail(
                    "test@example.com", "Ken", "Acme", "http://localhost:3000/invite/abc");

            verify(mailSender).send(any(MimeMessage.class));
        }
    }
}
