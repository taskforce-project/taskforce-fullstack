<#--
  La page d'erreur du thème de base de Keycloak, à une différence près : son message est échappé, et non seulement
  assaini. Le message « aucun compte » nomme l'adresse que GitHub ou Google donne (messages/messages_*.properties) :
  elle s'affiche telle qu'elle est écrite, et rien d'elle ne devient un élément de la page. Aucun message de cette page
  n'a de balise à garder. Essayé par ops/check-first-login.sh.
-->
<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        ${kcSanitize(msg("errorTitle"))?no_esc}
    <#elseif section = "form">
        <div id="kc-error-message">
            <p class="instruction">${message.summary}</p>
            <#if skipLink??>
            <#else>
                <#if client?? && client.baseUrl?has_content>
                    <p><a id="backToApplication" href="${client.baseUrl}">${msg("backToApplication")}</a></p>
                </#if>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
