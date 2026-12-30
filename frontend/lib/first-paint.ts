/** La clé des préférences dans le stockage du navigateur (`preferences-store`). */
export const PREFERENCES_KEY = "taskforce-preferences"

/**
 * Le mouvement réduit, posé avant le premier affichage : la page arrive du serveur sans connaître ce réglage, et ce qui y
 * tourne ou y glisse bougerait jusqu'au chargement de l'app. Ce script passe donc en tête du `<body>`, avant tout le reste ;
 * `preferences-store` tient ensuite la même classe à jour. Un stockage illisible ou absent laisse le réglage du système décider.
 */
export const REDUCED_MOTION_SCRIPT =
  `try{if(JSON.parse(localStorage.getItem("${PREFERENCES_KEY}")).state.reducedMotion===true)document.documentElement.classList.add("reduce-motion")}catch(e){}`
