<#--
  La page de connexion du thème de base de Keycloak. Keycloak ne la montre que pour relier GitHub ou Google à un compte
  (IdpUsernamePasswordForm, qui ferme l'inscription) : elle demande alors le mot de passe de ce compte, et parle de
  relier.
  - Un titre à elle, et une ligne fixe, hors des messages de Keycloak : elle reste après une erreur. L'encadré
    d'information de Keycloak, qui dirait la même chose, n'est pas montré ; une erreur le serait.
  - L'adresse du compte se lit sans se changer, et le curseur va au mot de passe.
  - Un mauvais mot de passe se dit sous le mot de passe, avec la phrase de TaskForce.
  - Ni GitHub, ni Google, ni « Remember me » : la seule suite est le mot de passe, ou « Forgot password? ».
  Le realm n'offre pas son propre « Forgot password? » (TaskForce change les mots de passe) : la page mène à celui de
  TaskForce, à côté de la connexion de l'app (l'adresse de base du client). Essayé par ops/check-first-login.sh.
-->
<#import "template.ftl" as layout>
<#import "passkeys.ftl" as passkeys>
<#assign tfApp = client?? && client.baseUrl?has_content && client.baseUrl?ends_with("/auth/login")>
<#assign tfLink = tfApp && registrationDisabled?? && !usernameHidden??>
<#assign fieldError = messagesPerField.existsError('username','password')>
<#assign tfQuiet = tfLink && message?? && message.type == "info">
<#-- L'erreur du nom ou du mot de passe ; pendant une liaison, « Invalid username or password. » dit lequel. -->
<#macro fieldErrorText>
    <span id="input-error" class="${properties.kcInputErrorMessageClass!}" aria-live="polite">
        <#local error = messagesPerField.getFirstError('username','password')>
        <#if tfLink && error == msg("invalidUserMessage")>${msg("tfLinkWrongPassword")}<#else>${kcSanitize(error)?no_esc}</#if>
    </span>
</#macro>
<@layout.registrationLayout displayMessage=!fieldError && !tfQuiet displayInfo=realm.password && realm.registrationAllowed && !registrationDisabled??; section>
    <#if section = "header">
        <#if tfLink>${msg("tfLinkTitle")}<#else>${msg("loginAccountTitle")}</#if>
    <#elseif section = "form">
        <div id="kc-form">
          <div id="kc-form-wrapper">
            <#if tfLink>
                <p id="tfLinkHint" class="tf-link-hint">${msg("tfLinkHint")}</p>
            </#if>
            <#if realm.password>
                <form id="kc-form-login" onsubmit="login.disabled = true; return true;" action="${url.loginAction}" method="post">
                    <#if !usernameHidden??>
                        <div class="${properties.kcFormGroupClass!}">
                            <label for="username" class="${properties.kcLabelClass!}"><#if !realm.loginWithEmailAllowed>${msg("username")}<#elseif !realm.registrationEmailAsUsername>${msg("usernameOrEmail")}<#else>${msg("email")}</#if></label>

                            <#if tfLink>
                                <input id="username" class="${properties.kcInputClass!}" name="username" value="${(login.username!'')}" type="text"
                                       readonly autocomplete="username" dir="ltr"
                                />
                            <#else>
                                <input id="username" class="${properties.kcInputClass!}" name="username" value="${(login.username!'')}"  type="text"
                                       autofocus autocomplete="${(enableWebAuthnConditionalUI?has_content)?then('username webauthn', 'username')}"
                                       aria-invalid="<#if fieldError>true</#if>"
                                       dir="ltr"
                                />

                                <#if fieldError><@fieldErrorText /></#if>
                            </#if>

                        </div>
                    </#if>

                    <div class="${properties.kcFormGroupClass!}">
                        <label for="password" class="${properties.kcLabelClass!}">${msg("password")}</label>

                        <div class="${properties.kcInputGroup!}" dir="ltr">
                            <input id="password" class="${properties.kcInputClass!}" name="password" type="password" autocomplete="current-password"
                                   <#if tfLink>autofocus</#if>
                                   aria-invalid="<#if fieldError>true</#if>"
                                   <#if fieldError && (tfLink || usernameHidden??)>aria-describedby="input-error"</#if>
                            />
                            <button class="${properties.kcFormPasswordVisibilityButtonClass!}" type="button" aria-label="${msg("showPassword")}"
                                    aria-controls="password" data-password-toggle
                                    data-icon-show="${properties.kcFormPasswordVisibilityIconShow!}" data-icon-hide="${properties.kcFormPasswordVisibilityIconHide!}"
                                    data-label-show="${msg('showPassword')}" data-label-hide="${msg('hidePassword')}">
                                <i class="${properties.kcFormPasswordVisibilityIconShow!}" aria-hidden="true"></i>
                            </button>
                        </div>

                        <#if fieldError && (tfLink || usernameHidden??)><@fieldErrorText /></#if>

                    </div>

                    <div class="${properties.kcFormGroupClass!} ${properties.kcFormSettingClass!}">
                        <div id="kc-form-options">
                            <#if realm.rememberMe && !usernameHidden?? && !tfLink>
                                <div class="checkbox">
                                    <label>
                                        <#if login.rememberMe??>
                                            <input id="rememberMe" name="rememberMe" type="checkbox" checked> ${msg("rememberMe")}
                                        <#else>
                                            <input id="rememberMe" name="rememberMe" type="checkbox"> ${msg("rememberMe")}
                                        </#if>
                                    </label>
                                </div>
                            </#if>
                            </div>
                            <div class="${properties.kcFormOptionsWrapperClass!}">
                                <#if realm.resetPasswordAllowed>
                                    <span><a href="${url.loginResetCredentialsUrl}">${msg("doForgotPassword")}</a></span>
                                <#elseif tfApp>
                                    <#-- Le mot de passe se change dans TaskForce : son « Forgot password? », à côté de sa connexion. -->
                                    <span><a id="tfForgotPassword" href="${client.baseUrl?remove_ending("/auth/login")}/auth/forgot-password">${msg("doForgotPassword")}</a></span>
                                </#if>
                            </div>

                      </div>

                      <div id="kc-form-buttons" class="${properties.kcFormGroupClass!}">
                          <input type="hidden" id="id-hidden-input" name="credentialId" <#if auth.selectedCredential?has_content>value="${auth.selectedCredential}"</#if>/>
                          <input class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!} ${properties.kcButtonLargeClass!}" name="login" id="kc-login" type="submit" value="<#if tfLink>${msg("tfLinkButton")}<#else>${msg("doLogIn")}</#if>"/>
                      </div>
                </form>
            </#if>
            </div>
        </div>
        <@passkeys.conditionalUIData />
        <script type="module" src="${url.resourcesPath}/js/passwordVisibility.js"></script>
    <#elseif section = "info" >
        <#if realm.password && realm.registrationAllowed && !registrationDisabled??>
            <div id="kc-registration-container">
                <div id="kc-registration">
                    <span>${msg("noAccount")} <a href="${url.registrationUrl}">${msg("doRegister")}</a></span>
                </div>
            </div>
        </#if>
    <#elseif section = "socialProviders" >
        <#-- Pendant une liaison, un autre fournisseur mènerait à une impasse : la page n'offre que le mot de passe. -->
        <#if !tfLink && realm.password && social?? && social.providers?has_content>
            <div id="kc-social-providers" class="${properties.kcFormSocialAccountSectionClass!}">
                <hr/>
                <h2>${msg("identity-provider-login-label")}</h2>

                <ul class="${properties.kcFormSocialAccountListClass!} <#if social.providers?size gt 3>${properties.kcFormSocialAccountListGridClass!}</#if>">
                    <#list social.providers as p>
                        <li>
                            <a data-once-link data-disabled-class="${properties.kcFormSocialAccountListButtonDisabledClass!}" id="social-${p.alias}"
                                    class="${properties.kcFormSocialAccountListButtonClass!} <#if social.providers?size gt 3>${properties.kcFormSocialAccountGridItem!}</#if>"
                                    type="button" href="${p.loginUrl}">
                                <#if p.iconClasses?has_content>
                                    <i class="${properties.kcCommonLogoIdP!} ${p.iconClasses!}" aria-hidden="true"></i>
                                    <span class="${properties.kcFormSocialAccountNameClass!} kc-social-icon-text">${p.displayName!}</span>
                                <#else>
                                    <span class="${properties.kcFormSocialAccountNameClass!}">${p.displayName!}</span>
                                </#if>
                            </a>
                        </li>
                    </#list>
                </ul>
            </div>
        </#if>
    </#if>

</@layout.registrationLayout>
