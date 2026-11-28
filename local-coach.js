// Moteur de coaching local adaptatif pour Pockami (100 % sur l'appareil, sans connexion).
// Zéro dépendance, zéro appel réseau. Suit les règles de Pockami : français, tutoiement,
// phrases courtes, pas d'emoji ni de markdown dans la conversation, respect de l'humeur,
// mentions de sécurité (3114, 15, 112), et émission des marqueurs [[ENGAGEMENT:]] / [[LIRE:]].
(function (root) {
  'use strict';

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[’']/g, "'");
  }

  function cleanSpaces(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function pick(list, seed) {
    if (!list.length) return '';
    let h = 0;
    const str = String(seed || '');
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return list[h % list.length];
  }

  function capFirst(s) {
    const t = cleanSpaces(s);
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
  }

  function lowerFirst(s) {
    const t = cleanSpaces(s);
    if (!t) return '';
    // Ne pas baisser la casse si le premier mot est un acronyme (DESC, GROW, RH...) ou un prénom détecté.
    if (/^[A-Z]{2,}\b/.test(t)) return t;
    const firstWord = t.match(/^([A-ZÀ-Ý][a-zà-ÿ-]{2,18})(?:[\s,.:!?]|$)/);
    if (firstWord && !NON_NAMES.has(norm(firstWord[1]))) return t;
    return t.charAt(0).toLowerCase() + t.slice(1);
  }

  // ---- Extraction du profil (prénom + humeur) depuis le prompt système ----
  function extractMeta(systemText) {
    const text = String(systemText || '');
    const mName = text.match(/Le manager s'appelle ([^\n.]+)/);
    const mMood = text.match(/HUMEUR DU JOUR indiquée par le manager : ([^\n.]+)/);
    return {
      prenom: mName ? mName[1].trim() : '',
      humeur: mMood ? mMood[1].trim() : '',
    };
  }

  // ---- Extraction d'un prénom ou rôle d'interlocuteur mentionné dans un texte ----
  const NON_NAMES = new Set([
    'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'mon', 'ma', 'mes',
    'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'le', 'la', 'les', 'un', 'une', 'des', 'du',
    'au', 'aux', 'ce', 'cet', 'cette', 'ces', 'dans', 'pour', 'avec', 'sans', 'sur', 'par',
    'mais', 'donc', 'alors', 'depuis', 'quand', 'comme', 'bonjour', 'salut', 'merci', 'oui',
    'non', 'rien', 'tout', 'tous', 'hier', 'demain', 'lundi', 'mardi', 'mercredi', 'jeudi',
    'vendredi', 'samedi', 'dimanche', 'pockami', 'desc', 'grow', 'kiss', 'pdca', 'rh', 'equipe',
    'agence', 'client', 'clients', 'entretien', 'reunion', 'projet', 'bureau', 'travail',
    'situation', 'probleme', 'sujet', 'objectif', 'crainte', 'besoin', 'manager', 'direction',
  ]);

  function extractPerson(raw) {
    const text = cleanSpaces(raw);
    if (!text) return null;
    // Prénom explicite en début de phrase (ex. « Sophie, conseillère... » ou « Julien arrive en retard »)
    const lead = text.match(/^([A-ZÀ-Ý][a-zà-ÿ-]{2,18})(?:[\s,.:!?]|$)/);
    if (lead && !NON_NAMES.has(norm(lead[1]))) return { name: lead[1], isProper: true };
    // Prénom après préposition (ex. « avec Marc », « parler à Léa », « recadrer Paul »)
    const afterPrep = text.match(/(?:\b(?:avec|a|à|de|chez|contre|pour|recadrer|voir|appeler|revoir)\s+)([A-ZÀ-Ý][a-zà-ÿ-]{2,18})\b/);
    if (afterPrep && !NON_NAMES.has(norm(afterPrep[1]))) return { name: afterPrep[1], isProper: true };
    // Rôle générique
    const n = norm(text);
    if (/\b(n\+1|directeur|directrice|patron|chef|hierarchie|direction)\b/.test(n)) return { name: 'ton responsable', isProper: false };
    if (/\b(adjoint|adjointe)\b/.test(n)) return { name: 'ton adjoint', isProper: false };
    if (/\b(conseiller|conseillere)\b/.test(n)) return { name: 'ce conseiller', isProper: false };
    if (/\b(collegue|pair)\b/.test(n)) return { name: 'ce collègue', isProper: false };
    if (/\b(equipe|equipes|deux collaborateurs|deux conseillers)\b/.test(n)) return { name: "ton équipe", isProper: false };
    if (/\b(collaborateur|collaboratrice|salarie|membre)\b/.test(n)) return { name: 'ton collaborateur', isProper: false };
    return null;
  }

  function extractTopicPhrase(raw) {
    const t = cleanSpaces(raw)
      .replace(/^(bonjour|salut|hello|coucou)[,!.\s]*/i, '')
      .replace(/^(je dois|j'ai besoin de|j'aimerais|je voudrais|je veux|il faut que je)\s+/i, '');
    const cut = t.split(/[.!?\n]/)[0].trim();
    if (!cut) return '';
    return cut.length > 72 ? cut.slice(0, 69).replace(/\s+\S*$/, '') + '…' : cut;
  }

  // ---- Catalogue de situations managériales (scoring pondéré) ----
  const TOPICS = [
    {
      key: 'recadrage',
      label: 'recadrage',
      patterns: [
        [/\b(recadr|retard|absen|regle|cadre|discipline|comportement|attitude|irrespect|inacceptable|erreurs?\s+repet|ne\s+respecte\s+pas|delai|non\s+fait)\b/g, 3],
        [/\b(reunion|ponctualite|remarque|rappel|limite|serieux|derapage)\b/g, 1],
      ],
      method: 'DESC',
      fiche: 'DESC',
      article: 'conversation-difficile',
      rpType: 'Recadrage',
      probe: [
        'As-tu déjà posé ces faits précisément avec {who}, ou ce sera la première discussion sur ce point ?',
        'Qu\'est-ce que tu attends concrètement comme changement après cet échange avec {who} ?',
      ],
      proposal: 'Sur un recadrage, la méthode DESC t\'aide à rester sur les faits sans juger la personne : décrire ce que tu observes, exprimer l\'impact sur l\'équipe, formuler une demande précise et conclure sur la suite. Tu peux écrire « fiche DESC » pour avoir le mémo, ou tester ta phrase d\'ouverture dans « Mise en situation » depuis le menu.',
      opener: '« {whoCap}, j\'ai besoin qu\'on fasse un point factuel sur {fact}. Voilà l\'impact que ça a aujourd\'hui, et je voudrais qu\'on se mette d\'accord sur la suite. »',
      actionHint: 'Qu\'est-ce que tu peux poser concrètement avec {who}, et d\'ici quand ?',
    },
    {
      key: 'feedback',
      label: 'feedback difficile',
      patterns: [
        [/\b(feedback|retour\s+(difficile|negatif|delicat)|sous-?performance|resultats?\s+en\s+baisse|baisse\s+de\s+performance|qualite|bacle|insuffisant|evaluation|entretien\s+annuel)\b/g, 3],
        [/\b(dossier|chiffres|objectifs?\s+non\s+atteints?|progres|ameliorer|critique)\b/g, 1],
      ],
      method: 'DESC',
      fiche: 'DESC',
      article: 'feedback-48h',
      rpType: 'Feedback difficile',
      probe: [
        'Quels sont les deux faits récents les plus précis sur lesquels tu peux t\'appuyer avec {who} ?',
        'À ton avis, est-ce plutôt un sujet de compétence, de clarté des attentes ou de motivation chez {who} ?',
      ],
      proposal: 'Pour un feedback difficile, appuie-toi sur la méthode DESC : pars d\'un fait récent et précis, explique son impact concret, puis cherche la cause avec {who} avant de convenir d\'un premier ajustement. Tu peux afficher la « fiche DESC » ou répéter l\'échange dans « Mise en situation ».',
      opener: '« {whoCap}, je veux te faire un retour franc sur {fact}, pour qu\'on regarde ensemble ce qui a bloqué et comment ajuster. »',
      actionHint: 'Quelle première action simple veux-tu proposer à {who}, et pour quand ?',
    },
    {
      key: 'refus',
      label: 'refus d\'une demande',
      patterns: [
        [/\b(refus|dire\s+non|augmentation|prime|promotion|teletravail|conge|vacances|mutation|budget|demande\s+que\s+je\s+ne\s+peux\s+pas|pas\s+possible|accorder)\b/g, 3],
        [/\b(decevoir|frustre|reclame|insiste|negoci)\b/g, 1],
      ],
      method: 'l\'assertivité',
      fiche: 'fiche assertivité',
      article: 'dire-non',
      rpType: 'Refuser une demande',
      probe: [
        'Qu\'est-ce qui te gêne le plus dans ce refus : sa réaction sur le moment, ou la suite pour sa motivation ?',
        'Y a-t-il un point de marge ou une alternative réaliste que tu peux lui proposer, ou c\'est un non ferme ?',
      ],
      proposal: 'Pour dire non sans abîmer la relation, l\'assertivité fonctionne en trois temps : montrer que tu as entendu sa demande, annoncer le refus clairement sans te sur-justifier, puis ouvrir sur ce qui reste possible ou sur la prochaine échéance. Écris « fiche assertivité » pour le repère complet, ou répète ta réponse dans « Mise en situation ».',
      opener: '« {whoCap}, j\'ai bien pris en compte ta demande. Je ne peux pas y répondre favorablement aujourd\'hui, et je préfère te le dire clairement pour qu\'on regarde ensemble ce qui est possible ensuite. »',
      actionHint: 'Quand vas-tu poser cette réponse à {who} ?',
    },
    {
      key: 'conflit',
      label: 'conflit dans l\'équipe',
      patterns: [
        [/\b(conflit|tension|dispute|ne\s+se\s+parlent\s+plus|clan|guerre|hostil|clash|ambiance\s+tendue|oppos|friction|mediat|desaccord\s+entre)\b/g, 3],
        [/\b(collegues|deux\s+personnes|rumeurs|reproches|equipe\s+divisee)\b/g, 1],
      ],
      method: 'DESC',
      fiche: 'DESC',
      article: 'conflits-6-conseils',
      rpType: 'Conflit entre collaborateurs',
      probe: [
        'As-tu déjà écouté chaque personne séparément, ou la tension vient tout juste d\'éclater ?',
        'Le blocage porte surtout sur la répartition du travail, ou sur la relation entre eux ?',
      ],
      proposal: 'Dans un conflit entre collaborateurs, commence par écouter chacun en tête-à-tête pour séparer les faits des interprétations, puis recentre l\'échange commun sur le fonctionnement attendu avec la méthode DESC. Tu peux demander la « fiche DESC » ou tester ton cadrage dans « Mise en situation ».',
      opener: '« Je constate que la tension actuelle pèse sur le travail quotidien. Je veux entendre ton point de vue sur les faits, puis on posera des règles simples de fonctionnement. »',
      actionHint: 'Quel premier tête-à-tête peux-tu caler, et d\'ici quand ?',
    },
    {
      key: 'changement',
      label: 'annonce d\'un changement',
      patterns: [
        [/\b(changement|reorganisation|restructuration|portefeuille|fusion|nouveau\s+(process|outil|referentiel|organisation)|annoncer|transition|resistance\s+au\s+changement)\b/g, 3],
        [/\b(bouscule|inquietude|annonce|collectif|impose)\b/g, 1],
      ],
      method: 'le cadre changement et écoute',
      fiche: 'fiche changement',
      article: 'changement',
      rpType: 'Annoncer un changement',
      probe: [
        'Quelle est la marge de manœuvre réelle de ton équipe dans ce changement, et qu\'est-ce qui n\'est pas négociable ?',
        'Quelle réaction redoutes-tu le plus au moment de l\'annonce ?',
      ],
      proposal: 'Pour annoncer un changement qui bouscule, sois clair très vite sur ce qui change et ce qui ne change pas, laisse un vrai temps aux réactions sans tout minimiser, puis concentre l\'énergie sur le concret des prochaines semaines. Tu peux afficher la « fiche changement » ou répéter l\'annonce dans « Mise en situation ».',
      opener: '« Je veux te partager une évolution qui va toucher ton organisation, t\'expliquer pourquoi elle arrive, et regarder avec toi ce dont tu as besoin pour la traverser. »',
      actionHint: 'Quelle première étape concrète veux-tu préparer avant l\'annonce, et pour quand ?',
    },
    {
      key: 'stress_charge',
      label: 'stress ou surcharge',
      patterns: [
        [/\b(stress|surcharge|deborde|pression|plus\s+le\s+temps|epuis|charge\s+de\s+travail|submerge|noy[ee]|trop\s+de\s+choses|priorit|urgence\s+permanente)\b/g, 3],
        [/\b(fatigue|tete\s+sous\s+l'eau|courir|agenda|reunions?\s+tout\s+le\s+temps)\b/g, 1],
      ],
      method: 'le cercle d\'influence',
      fiche: 'fiche cercle d\'influence',
      article: 'tensions-2026',
      rpType: null,
      probe: [
        'Dans tout ce qui te pèse aujourd\'hui, qu\'est-ce qui dépend vraiment de toi et qu\'est-ce que tu subis ?',
        'Si tu ne pouvais alléger ou décaler qu\'une seule chose cette semaine, ce serait laquelle ?',
      ],
      proposal: 'Quand la charge monte, le cercle d\'influence aide à reprendre la main : trie ce que tu contrôles directement, ce que tu peux renégocier, et ce sur quoi tu n\'as pas prise pour arrêter d\'y brûler ton énergie. Tu peux aussi taper « Eisenhower » ou « fiche cercle d\'influence » pour trier tes priorités en deux minutes.',
      opener: null,
      actionHint: 'Quelle est la plus petite action qui dépend uniquement de toi pour te redonner de l\'air d\'ici demain ?',
    },
    {
      key: 'delegation',
      label: 'délégation',
      patterns: [
        [/\b(delegu|confier|tout\s+faire\s+moi|lacher\s+prise|micro-?manag|controle|autonom|ne\s+sais\s+pas\s+deleguer)\b/g, 3],
        [/\b(dossier|responsabilite|verifier|reprendre\s+derriere)\b/g, 1],
      ],
      method: 'GROW',
      fiche: 'GROW',
      article: 'deleguer',
      rpType: null,
      probe: [
        'Qu\'est-ce qui te retient le plus de confier ce sujet : le risque d\'erreur, le temps d\'expliquer, ou la crainte de surcharger l\'équipe ?',
        'Quelle tâche précise pourrais-tu confier en test cette semaine avec un point d\'étape court ?',
      ],
      proposal: 'Pour déléguer sans perdre en sérénité, la méthode GROW permet de clarifier le résultat attendu, le niveau d\'autonomie et un point d\'étape daté, plutôt que de dicter chaque geste. Écris « GROW » pour voir la fiche complète.',
      opener: '« Je te confie ce sujet en autonomie jusqu\'à vendredi : voilà le résultat attendu, et on fait un point de dix minutes mercredi pour voir si tu as besoin d\'un appui. »',
      actionHint: 'Quelle mission précise peux-tu confier cette semaine, et à qui ?',
    },
    {
      key: 'motivation',
      label: 'motivation ou reconnaissance',
      patterns: [
        [/\b(demotiv|desengag|lassitude|reconnaissance|motiver|ennui|partir|demission|turnover|moral|ambiance|equipe\s+fatiguee)\b/g, 3],
        [/\b(merci|valoris|sens|impliqu|energie)\b/g, 1],
      ],
      method: 'GROW',
      fiche: 'GROW',
      article: 'motivation-ambiance',
      rpType: null,
      probe: [
        'Qu\'est-ce qui te fait dire que la motivation baisse chez {who} : un changement récent, ou quelque chose qui s\'installe ?',
        'Est-ce que tu sais ce qui compte le plus pour {who} dans son travail aujourd\'hui ?',
      ],
      proposal: 'Avant de chercher des solutions à sa place, un échange court avec la méthode GROW (objectif, réalité, options, prochain pas) redonne de la prise à la personne et révèle ce qui la freine vraiment. Écris « GROW » si tu veux les questions clés.',
      opener: '« {whoCap}, j\'ai envie qu\'on prenne vingt minutes pour faire le point sur ce qui te donne de l\'énergie en ce moment et ce qui te pèse. »',
      actionHint: 'Quand peux-tu caler ce point individuel avec {who} ?',
    },
    {
      key: 'prise_de_poste',
      label: 'prise de poste',
      patterns: [
        [/\b(prise\s+de\s+poste|nouveau\s+poste|nouvelle\s+equipe|legitimite|ancien\s+collegue|premiers?\s+(jours|mois|pas)|prendre\s+mes\s+marques|nouveau\s+manager)\b/g, 3],
        [/\b(credibilite|positionner|integration|observer)\b/g, 1],
      ],
      method: 'le cadre de prise de poste et GROW',
      fiche: 'fiche prise de poste',
      article: 'premiers-pas',
      rpType: null,
      probe: [
        'Qu\'est-ce qui te semble le plus délicat en ce moment : ta posture face à l\'équipe, ou clarifier les priorités avec ta direction ?',
        'As-tu déjà pris le temps de rencontrer chaque membre de l\'équipe en tête-à-tête ?',
      ],
      proposal: 'En prise de poste, commence par écouter chacun en individuel sans tout changer dès la première semaine, puis partage un cap simple et trois règles de fonctionnement communes. Écris « fiche prise de poste » pour le repère structuré.',
      opener: null,
      actionHint: 'Quel premier pas concret veux-tu poser cette semaine avec ton équipe ?',
    },
    {
      key: 'hierarchie',
      label: 'échange avec la direction',
      patterns: [
        [/\b(n\+1|directeur|directrice|direction|hierarchie|patron|injonction|contradictoire|manque\s+de\s+soutien|remonter|arbitrage)\b/g, 3],
        [/\b(pression\s+d'en\s+haut|objectifs?\s+irrealistes?|validation)\b/g, 1],
      ],
      method: 'l\'assertivité et le cercle d\'influence',
      fiche: 'fiche assertivité',
      article: 'dire-non',
      rpType: 'Autre situation',
      probe: [
        'Si tu dois demander un arbitrage clair à ta direction, quelles sont les deux options concrètes que tu peux poser sur la table ?',
        'Qu\'est-ce que tu veux absolument faire entendre sans te mettre en opposition frontale ?',
      ],
      proposal: 'Face à une injonction difficile, l\'assertivité consiste à venir avec des faits chiffrés et deux options d\'arbitrage plutôt qu\'un simple constat de surcharge : tu rends la contrainte visible et tu fais choisir la priorité. Tu peux afficher la « fiche assertivité » ou préparer l\'échange dans « Prépa express ».',
      opener: '« Avec la charge actuelle, je ne peux pas tenir ces deux priorités au même niveau de qualité. Voilà deux options possibles : laquelle veux-tu qu\'on privilégie ? »',
      actionHint: 'Quelle demande d\'arbitrage claire peux-tu préparer, et pour quand ?',
    },
  ];

  function detectTopic(text) {
    const n = norm(text);
    let best = null;
    let bestScore = 0;
    for (const topic of TOPICS) {
      let score = 0;
      for (const [re, weight] of topic.patterns) {
        const matches = n.match(re);
        if (matches) score += matches.length * weight;
      }
      if (score > bestScore) {
        bestScore = score;
        best = topic;
      }
    }
    return best;
  }

  // ---- Détection de détresse / sécurité ----
  function detectDistress(text) {
    const n = norm(text);
    if (/\b(suicide|suicid|envie\s+d'en\s+finir|plus\s+envie\s+de\s+vivre|me\s+faire\s+du\s+mal|mourir|foutre\s+en\s+l'air)\b/.test(n)) {
      return 'critical';
    }
    if (/\b(je\s+craque|au\s+bout\s+du\s+rouleau|je\s+n'en\s+peux\s+plus|burn-?out|detresse|effondre|je\s+pleure|a\s+bout|harcelement\s+moral|souffrance\s+au\s+travail)\b/.test(n)) {
      return 'heavy';
    }
    return null;
  }

  function detectImminent(text) {
    const n = norm(text);
    return /\b(dans\s+\d+\s*(min|minutes|h|heure|heures)|tout\s+a\s+l'heure|cet\s+apres-?midi|dans\s+une\s+heure|dans\s+peu\s+de\s+temps|entretien\s+imminent|juste\s+avant|bientot\s+un\s+entretien)\b/.test(n);
  }

  // ---- Détection d'une objection en cours de discussion ----
  function detectObjection(text) {
    const n = norm(text);
    if (/\b(se\s+braqu|colere|agressi|s'enerv|crie|explos|defensive)\b/.test(n)) return 'braquage';
    if (/\b(pleur|effondr|sensible|fragile|demotiv|culpabilis)\b/.test(n)) return 'emotion';
    if (/\b(comment\s+(ouvrir|commencer|aborder|formuler|lui\s+dire)|quelle\s+phrase|que\s+dire)\b/.test(n)) return 'phrase';
    if (/\b(et\s+si\s+(il|elle)\s+(refuse|nie|minimise|dit\s+non)|mauvaise\s+foi|de\s+mauvaise\s+foi)\b/.test(n)) return 'deni';
    return null;
  }

  // ---- Extraction d'un engagement décidé par le manager ----
  function extractCommitment(text) {
    const raw = cleanSpaces(text);
    const n = norm(raw);
    const hasIntent = /\b(je\s+vais|je\s+m'engage|je\s+compte|je\s+prev|je\s+vais\s+lui|je\s+lui\s+(parle|propose|dis|envoie)|je\s+bloque|je\s+cale|je\s+fais\s+un\s+point|je\s+teste|je\s+commence\s+par|d'accord\s+je|ok\s+je)\b/.test(n);
    const timeMatch = raw.match(/\b(aujourd['’]hui|ce\s+soir|demain(?:\s+matin|\s+après-midi)?|après-demain|(?:d['’]ici\s+)?(?:lundi|mardi|mercredi|jeudi|vendredi|la\s+fin\s+de\s+la\s+semaine|la\s+semaine\s+prochaine|deux\s+jours)|cette\s+semaine|la\s+semaine\s+prochaine|lundi|mardi|mercredi|jeudi|vendredi)\b/i);
    if (!hasIntent && !timeMatch) return null;
    if (raw.length < 10 || /\?$/.test(raw)) return null;

    const echeance = timeMatch ? cleanSpaces(timeMatch[0]).toLowerCase() : 'cette semaine';
    let action = raw;
    if (timeMatch) {
      action = action.replace(timeMatch[0], '');
    }
    action = cleanSpaces(action
      .replace(/^(oui|ok|d['’]accord|tres bien|très bien|parfait|bon)[,.\s!]*/i, '')
      .replace(/^je\s+vais\s+/i, '')
      .replace(/^je\s+compte\s+/i, '')
      .replace(/^je\s+m['’]engage\s+[àa]\s+/i, '')
      .replace(/^je\s+prévois\s+de\s+/i, '')
      .replace(/^je\s+prevois\s+de\s+/i, '')
      .replace(/^je\s+lui\s+parle\s+/i, 'Parler ')
      .replace(/^je\s+fais\s+/i, 'Faire ')
      .replace(/^je\s+cale\s+/i, 'Caler ')
      .replace(/^je\s+bloque\s+/i, 'Bloquer ')
      .replace(/^je\s+teste\s+/i, 'Tester ')
      .replace(/^je\s+propose\s+/i, 'Proposer ')
      .replace(/[,;.\s]+$/, ''));

    if (!action || action.length < 6) return null;
    if (action.length > 82) action = action.slice(0, 79).replace(/\s+\S*$/, '') + '…';
    return { action: capFirst(action), echeance };
  }

  // ---- Adaptation selon l'humeur du jour ----
  function moodPrefix(humeur, isFirstTurn, prenom) {
    const hi = prenom && isFirstTurn ? prenom + ', ' : '';
    if (!isFirstTurn) return '';
    if (humeur === 'Des soucis') return hi ? `${capFirst(hi)}je vois que ça te préoccupe en ce moment. ` : 'Je vois que ça te préoccupe en ce moment. ';
    if (humeur === 'Sous tension') return hi ? `${capFirst(hi)}on va poser ça tranquillement avant de décider quoi que ce soit. ` : 'On va poser ça tranquillement avant de décider quoi que ce soit. ';
    if (humeur === 'Fatigue') return hi ? `${capFirst(hi)}on garde ça simple et court aujourd'hui. ` : 'On garde ça simple et court aujourd\'hui. ';
    return '';
  }

  // ---- 1. Discussion libre (mode coach) ----
  function replyCoach(messages) {
    const systemText = messages[0] ? messages[0].content : '';
    const meta = extractMeta(systemText);
    const history = messages.slice(1);
    const userMsgs = history.filter((m) => m.role === 'user');
    const lastUser = userMsgs.length ? userMsgs[userMsgs.length - 1].content : '';
    const allUserText = userMsgs.map((m) => m.content).join('\n');
    const turn = userMsgs.length;

    // 1. Sécurité prioritaire : détresse grave
    const distress = detectDistress(lastUser);
    if (distress === 'critical') {
      return 'Ce que tu traverses a l\'air vraiment lourd, et tu n\'as pas à rester seul avec ça. Parle-en dès maintenant à une personne de confiance ou à un professionnel. Le 3114 t\'écoute jour et nuit, gratuitement, et en cas d\'urgence appelle le 15 ou le 112.';
    }
    if (distress === 'heavy') {
      const p = meta.prenom ? `${meta.prenom}, ` : '';
      return `${capFirst(p)}tu portes beaucoup en ce moment, et ce n'est pas anodin. Avant de parler d'outils ou de méthode, comment tu tiens aujourd'hui ? Si la charge ou la souffrance s'installe, en parler à une personne de confiance, à un médecin ou à un coach humain t'aidera bien davantage qu'une application. Et si ça devient trop lourd, le 3114 écoute jour et nuit, gratuitement.`;
    }
    if (meta.humeur === 'À bout' && turn === 1) {
      const p = meta.prenom ? `${meta.prenom}, ` : '';
      return `${capFirst(p)}tu as indiqué te sentir à bout aujourd'hui. Avant de chercher une solution ou un outil, comment tu vas là tout de suite ? Si tu as quelqu'un de confiance à qui en parler dans la journée, ça vaut la peine de ne pas garder ça seul.`;
    }

    // 2. Détection identité / transparence IA
    const nLast = norm(lastUser);
    if (/\b(qui\s+es-?tu|tu\s+es\s+(une\s+ia|un\s+robot|humain|un\s+vrai\s+coach)|es-?tu\s+(humain|une\s+ia))\b/.test(nLast)) {
      return 'Je suis Pockami, un assistant fondé sur l\'intelligence artificielle, pas un coach humain. Ici je tourne directement sur ton appareil, sans connexion, pour t\'aider à prendre du recul, préparer tes entretiens et suivre tes engagements.';
    }

    // 3. Sujet global et interlocuteur sur toute la conversation (hors messages synthétiques « (...) »)
    const realUserMsgs = userMsgs.filter((m) => !/^\(/.test(cleanSpaces(m.content)));
    const realTurn = realUserMsgs.length || turn;
    const firstReal = (realUserMsgs[0] && realUserMsgs[0].content) || lastUser;
    const realAllText = realUserMsgs.map((m) => m.content).join('\n') || allUserText;
    // La situation initiale pèse double pour éviter qu'un mot secondaire au tour 2 ne dévie le sujet.
    const topic = detectTopic(firstReal + '\n' + realAllText) || detectTopic(lastUser);
    const person = extractPerson(lastUser) || extractPerson(realAllText);
    const who = person ? person.name : 'cette personne';
    const whoCap = person && person.isProper ? person.name : capFirst(who);
    const fact = extractTopicPhrase(firstReal);

    // 4. Entretien imminent
    if (detectImminent(lastUser) && realTurn <= 2) {
      const intro = topic
        ? `Tu as cet échange de ${topic.label} très bientôt : mieux vaut aller droit à l'essentiel.`
        : 'Ton entretien arrive vite : mieux vaut aller droit à l\'essentiel.';
      return `${intro} Ouvre « Prépa express » dans le menu en haut à gauche : en trois questions, tu auras ta phrase d'ouverture, tes deux points clés et une réponse si ça se tend.`;
    }

    // 5. Tour 1 : Accueillir + reformuler + 1 seule question de calibrage (jamais d'interrogatoire)
    if (realTurn === 1) {
      const pref = moodPrefix(meta.humeur, true, meta.prenom);
      if (topic) {
        const q = pick(topic.probe, lastUser).replace(/\{who\}/g, who);
        if (meta.humeur === 'Fatigue') {
          return `${pref}Tu fais face à un sujet de ${topic.label}${person ? ' avec ' + who : ''}. ${q}`;
        }
        return `${pref}Je vois le sujet : une situation de ${topic.label}${person ? ' avec ' + who : ''}, autour de « ${lowerFirst(fact)} ». ${q}`;
      }
      return `${pref}Tu évoques « ${lowerFirst(fact)} ». Qu'est-ce qui te pèse le plus ou te bloque le plus dans cette situation aujourd'hui ?`;
    }

    // 6. Vérifier si le manager vient de formuler un engagement concret (à partir du tour 2 si explicite, surtout tour 3+)
    const existingEng = history.some((m) => m.role === 'assistant' && m.content.includes('[[ENGAGEMENT:'));
    const commit = realTurn >= 2 ? extractCommitment(lastUser) : null;
    if (commit && !existingEng) {
      const articleTag = topic && !history.some((m) => m.content.includes('[[LIRE:')) ? `\n[[LIRE: ${topic.article}]]` : '';
      const encourage = topic && topic.rpType
        ? `Si tu veux tester ta première phrase avant d'y aller, tu peux lancer « Mise en situation » dans le menu.`
        : 'Je te demanderai comment ça s\'est passé à ta prochaine visite.';
      return `C'est clair et concret : ${lowerFirst(commit.action)}, ${commit.echeance}. ${encourage}\n[[ENGAGEMENT: ${commit.action} || ${commit.echeance}]]${articleTag}`;
    }

    // 7. Réponse à une objection précise en cours de route
    const obj = detectObjection(lastUser);
    if (obj === 'braquage') {
      const rpNote = topic && topic.rpType ? ' Tu peux aussi répéter cette réaction exacte dans « Mise en situation » depuis le menu.' : '';
      return `Si ${who} se braque, baisse d'un ton au lieu d'argumenter plus fort. Tu peux dire : « Je vois que ça te met en tension, ce n'est pas contre toi, je veux juste qu'on règle ce point précis ensemble. »${rpNote} Qu'est-ce que tu veux tester concrètement avec ${who}, et d'ici quand ?`;
    }
    if (obj === 'emotion') {
      return `Si l'émotion monte, accueille-la sans reculer sur le fond : laisse un silence court, puis dis « Je vois que c'est difficile à entendre, on peut prendre quelques minutes pour en parler calmement ». Ensuite tu reviens sur la prochaine étape. Quelle action simple veux-tu fixer pour cet échange ?`;
    }
    if (obj === 'deni') {
      return `Si ${who} minimise ou nie, évite le débat d'opinion et reviens sur un seul fait daté et observable. Demande-lui simplement : « Comment tu expliques cet écart, et qu'est-ce que tu proposes pour que ça ne se reproduise plus ? » Quand veux-tu mener cet échange ?`;
    }
    if (obj === 'phrase') {
      const phrase = topic && topic.opener
        ? topic.opener.replace(/\{whoCap\}/g, whoCap).replace(/\{fact\}/g, lowerFirst(fact) || 'la situation actuelle')
        : `« ${whoCap}, je voudrais qu'on prenne dix minutes pour parler franchement de la situation et voir comment avancer ensemble. »`;
      return `Tu peux ouvrir simplement ainsi : ${phrase} Puis laisse un vrai temps de réponse avant d'enchaîner. Est-ce que cette ouverture te ressemble, ou tu veux l'adapter avant de fixer quand tu lui en parles ?`;
    }

    // 8. Tour 2 : Proposer la méthode la plus pertinente + phrase concrète + invitation à l'engagement + article [[LIRE:]]
    if (realTurn === 2) {
      if (topic) {
        const prop = topic.proposal.replace(/\{who\}/g, who);
        const hint = topic.actionHint.replace(/\{who\}/g, who);
        const shortProp = meta.humeur === 'Fatigue'
          ? `Sur ce point, ${topic.method} est la piste la plus simple (tape « ${topic.fiche} » si tu veux le repère). ${hint}`
          : `${prop} ${hint}`;
        return `${shortProp}\n[[LIRE: ${topic.article}]]`;
      }
      return 'Pour y voir plus clair rapidement, commence par séparer ce qui dépend directement de toi de ce que tu ne contrôles pas, puis pose un fait précis et une seule demande. Quelle petite action concrète peux-tu tester d\'ici la fin de la semaine ?';
    }

    // 9. Tour 3+ sans engagement encore formalisé : recadrer vers le passage à l'action ou la répétition
    if (topic) {
      const phrase = topic.opener
        ? ' Par exemple : ' + topic.opener.replace(/\{whoCap\}/g, whoCap).replace(/\{fact\}/g, lowerFirst(fact) || 'ce point')
        : '';
      const lireAlready = history.some((m) => m.content.includes('[[LIRE:'));
      const lireTag = !lireAlready ? `\n[[LIRE: ${topic.article}]]` : '';
      return `Tu as déjà les éléments essentiels en main.${phrase} Pour transformer ça en avancée réelle, quelle petite action concrète te fixes-tu, et pour quel jour ?${lireTag}`;
    }
    return 'Si tu devais retenir un seul pas réaliste à faire d\'ici la fin de la semaine sur ce sujet, ce serait lequel, et pour quand ?';
  }

  // ---- 2. Prépa express (3 réponses -> structure exacte en < 150 mots) ----
  function replyPrep(promptText) {
    const mWho = promptText.match(/Avec qui et sujet : ([^\n]+)/);
    const mGoal = promptText.match(/Résultat visé : ([^\n]+)/);
    const mFear = promptText.match(/Sa crainte : ([^\n]+)/);
    const whoRaw = mWho ? mWho[1].trim() : 'ton interlocuteur';
    const goalRaw = mGoal ? mGoal[1].trim() : 'trouver un accord clair sur la suite';
    const fearRaw = mFear ? mFear[1].trim() : 'que l\'échange se tende';

    const person = extractPerson(whoRaw);
    const interp = person && person.isProper ? person.name : '';
    const sujet = cleanSpaces(whoRaw.replace(/^[A-ZÀ-Ý][a-zà-ÿ-]+[,:\s-]+/, '')) || whoRaw;
    const nFear = norm(fearRaw);
    const nWho = norm(whoRaw);

    let tensionPhrase;
    if (/\b(colere|braqu|enerv|agressi|defens|crie|claque)\b/.test(nFear)) {
      tensionPhrase = '« Je vois que ça te fait réagir fort. Je ne remets pas en cause ton engagement, je veux juste qu\'on règle ce point calmement. »';
    } else if (/\b(pleur|triste|demotiv|decourag|effondr|blesse)\b/.test(nFear)) {
      tensionPhrase = '« Je sais que ce n\'est pas facile à entendre. Prends un instant, on va regarder ensemble comment je peux t\'appuyer sur la suite. »';
    } else if (/\b(refus|non|contest|pas\s+d'accord|blocage|nie)\b/.test(nFear)) {
      tensionPhrase = '« Je comprends ton point de vue, et en même temps le cadre reste celui-là. Qu\'est-ce qui te permettrait d\'avancer dans ces conditions ? »';
    } else if (/\b(silence|ferme|dit\s+rien|esquive)\b/.test(nFear)) {
      tensionPhrase = '« Prends le temps de réagir. Qu\'est-ce qui te vient en premier quand je te pose ça ? »';
    } else {
      tensionPhrase = '« Je préfère qu\'on se dise les choses franchement maintenant, sans tension inutile, pour trouver une suite qui tienne. »';
    }

    const point1 = /\b(retard|erreur|baisse|comportement|conflit|recadr)\b/.test(nWho)
      ? `Les faits précis et récents concernant ${lowerFirst(sujet)}, sans jugement.`
      : `Le contexte clair de ${lowerFirst(sujet)} et pourquoi on en parle aujourd'hui.`;
    const point2 = `Le résultat attendu : ${lowerFirst(goalRaw)}, avec une première étape réaliste.`;

    const openPrefix = interp ? `${interp}, ` : '';
    const openPhrase = `« ${openPrefix}j'ai besoin qu'on prenne quelques minutes pour parler franchement de ${lowerFirst(sujet)} et avancer sur la suite. »`;
    const closePhrase = `« On se met d'accord sur ce premier pas, et on refait un point court dans une semaine pour voir comment ça avance ? »`;

    return [
      `Ton objectif : ${lowerFirst(goalRaw).replace(/\.$/, '')}.`,
      `Pour ouvrir : ${openPhrase}`,
      'Les 2 points à poser :',
      `- ${point1}`,
      `- ${point2}`,
      `Si ça se tend : ${tensionPhrase}`,
      `Pour conclure : ${closePhrase}`,
      'Tu as tout en main.',
    ].join('\n');
  }

  // ---- 3. Mise en situation : le collaborateur simulé ----
  function replyRolePlay(messages) {
    const sys = messages[0] ? messages[0].content : '';
    const mType = sys.match(/Type d'entretien : ([^.\n]+)/);
    const mCtx = sys.match(/Contexte donné par le manager : ([^\n]+)/);
    const type = mType ? mType[1].trim() : 'Autre situation';
    const ctx = mCtx ? mCtx[1].trim() : '';

    const userTurns = messages.slice(1).filter((m) => m.role === 'user');
    const last = userTurns.length ? userTurns[userTurns.length - 1].content : '';
    const turn = userTurns.length;
    const nLast = norm(last);

    // Sortie du jeu demandée ou souffrance réelle
    if (/^(stop|arrete|j'arrete)\b/.test(nLast) || detectDistress(last)) {
      return 'On met la mise en situation sur pause. Prends le temps dont tu as besoin, on peut en parler tranquillement ou reprendre plus tard.';
    }

    // Tutoiement ou vouvoiement aligné sur le manager
    const vous = /\b(vous|votre|vos)\b/.test(nLast) && !/\b(tu|te|t'|ton|ta|tes|toi)\b/.test(nLast);
    const v = (tuForm, vousForm) => (vous ? vousForm : tuForm);

    // Analyse de la posture du manager sur cette réplique
    const harsh = /\b(toujours|jamais|tout\s+le\s+monde|inacceptable|nul|faute|incompetent|tu\s+dois|vous\s+devez|sanction|avertissement|n'importe\s+quoi|marre)\b/.test(nLast);
    const openQ = /\?/.test(last) && /\b(comment|qu'est-ce|qu'en|ton\s+avis|votre\s+avis|point\s+de\s+vue|vois|voyez|penses|pensez|besoin|proposes|proposez|expliques|expliquez)\b/.test(nLast);
    const factual = /\b(constate|remarque|observe|faits?|concret|ensemble|comprendre|impact|propose|solution|accord|equipe)\b/.test(nLast);
    const tooLong = last.length > 260 && !openQ;

    const nType = norm(type + ' ' + ctx);

    if (harsh) {
      return pick([
        `Attends, c'est un peu dur de dire ça comme ça. ${v('Tu ne vois', 'Vous ne voyez')} que ce qui ne va pas, alors que je fais tout pour tenir la charge depuis des semaines.`,
        `Là, j'ai vraiment l'impression qu'on me tombe dessus sans écouter ce que je vis sur le terrain. C'est exagéré de généraliser comme ça.`,
      ], last + turn);
    }

    if (tooLong) {
      return `Ça fait beaucoup de choses d'un coup, j'ai un peu de mal à suivre. Concrètement, qu'est-ce que ${v('tu attends', 'vous attendez')} de moi en priorité ?`;
    }

    // Tour 1 : résistance réaliste et modérée selon le type d'entretien
    if (turn === 1) {
      if (nType.includes('recadrage') || nType.includes('retard')) {
        return `Je sais que ça a dérapé quelques fois récemment, mais j'ai aussi eu des imprévus et beaucoup de dossiers urgents. Je ne pensais pas que ça posait autant de problème.`;
      }
      if (nType.includes('refus') || nType.includes('augmentation') || nType.includes('demande')) {
        return `Franchement, je suis déçu. Je m'investis à fond depuis des mois, et j'avais l'impression que ma demande était logique.`;
      }
      if (nType.includes('changement') || nType.includes('portefeuille') || nType.includes('reorganisation')) {
        return `Ça tombe un peu vite, quand même. On vient à peine de trouver notre rythme et on nous demande encore de tout réorganiser.`;
      }
      if (nType.includes('conflit') || nType.includes('collegue')) {
        return `Honnêtement, j'ai essayé de faire avec, mais c'est compliqué de travailler sereinement quand on n'a pas les mêmes infos ni les mêmes règles.`;
      }
      if (nType.includes('feedback') || nType.includes('baisse') || nType.includes('resultat')) {
        return `Je suis un peu surpris. Je passe mes journées sur les dossiers, j'avais l'impression de faire au mieux avec les moyens qu'on a.`;
      }
      return `D'accord, je t'écoute, même si j'avoue que je ne m'attendais pas forcément à en parler comme ça aujourd'hui.`;
    }

    // Tour 2 : si le manager est factuel ou écoute, le collaborateur exprime son vrai frein
    if (turn === 2) {
      if (openQ || factual) {
        if (nType.includes('refus')) {
          return `Je comprends que la décision ne dépend pas seulement de ${v('toi', 'vous')}. Ce qui m'aiderait, c'est de savoir sur quoi je dois avancer pour que ce soit envisageable plus tard.`;
        }
        if (nType.includes('changement')) {
          return `Ce qui m'inquiète surtout, c'est la charge pendant la transition. Si on clarifie les priorités des deux prochaines semaines, je peux m'organiser.`;
        }
        if (nType.includes('conflit')) {
          return `En fait, ce qui me pèse, c'est de découvrir les changements au dernier moment. Si on pose une règle claire à tous les deux, je veux bien repartir à plat.`;
        }
        return `Dit comme ça, je comprends mieux l'impact pour le reste de l'équipe. Mon vrai frein en ce moment, c'est surtout l'organisation au quotidien.`;
      }
      return `Je vois bien où ${v('tu veux', 'vous voulez')} en venir, mais sur le terrain ce n'est pas si simple. Comment ${v('tu vois', 'vous voyez')} les choses concrètement ?`;
    }

    // Tour 3+ : ouverture progressive et accord concret si le manager reste constructif
    if (openQ || factual) {
      return pick([
        `D'accord, ça me paraît jouable si on commence par ça. On peut tester dès cette semaine et faire un point rapide pour voir si ça tient.`,
        `Merci d'avoir pris le temps d'écouter mon point de vue. Je vais mettre ça en place, et on se redit dans quelques jours où on en est.`,
      ], last + turn);
    }
    return `OK, je prends note. Si on se met d'accord sur une étape claire dès maintenant, je préfère ça plutôt que de rester dans le flou.`;
  }

  // ---- 4. Débrief de coach après Mise en situation ----
  function replyDebrief(promptText) {
    const mType = promptText.match(/entretien de type « ([^»]+) »/);
    const mCtx = promptText.match(/Contexte : ([^\n]+)/);
    const type = mType ? mType[1].trim() : 'entretien';
    const ctx = mCtx ? mCtx[1].trim() : '';

    const managerLines = [];
    const lines = promptText.split('\n');
    for (const line of lines) {
      const m = line.match(/^MANAGER : (.+)$/);
      if (m) managerLines.push(m[1].trim());
    }

    if (!managerLines.length) {
      return [
        'Ce qui a bien marché : tu as pris le temps de te lancer dans l\'exercice.',
        'À travailler : l\'échange est trop court pour évaluer ta posture. Essaie de mener au moins deux ou trois répliques pour tester la réaction en face.',
        'La méthode qui t\'aidera : la méthode DESC, pour structurer ton ouverture sur des faits simples.',
        'Ta phrase pour la prochaine fois : « J\'ai besoin qu\'on prenne dix minutes pour faire un point factuel et trouver une solution ensemble. »',
      ].join('\n');
    }

    const joined = managerLines.join(' ');
    const nJoined = norm(joined);
    const firstQuote = managerLines[0].length > 70 ? managerLines[0].slice(0, 67).replace(/\s+\S*$/, '') + '…' : managerLines[0];

    const usedQuestions = managerLines.some((l) => l.includes('?'));
    const usedJe = /\b(je|j')\b/.test(nJoined);
    const usedHarsh = /\b(toujours|jamais|inacceptable|faute|nul|tu\s+dois|vous\s+devez)\b/.test(nJoined);
    const usedNextStep = /\b(propose|ensemble|point|semaine|demain|vendredi|lundi|accord|solution|etape)\b/.test(nJoined);

    const good1 = usedJe
      ? `tu as parlé en ton nom dès l'ouverture (« ${firstQuote} »)`
      : `tu es entré directement dans le sujet (« ${firstQuote} »)`;
    const good2 = usedQuestions
      ? 'tu as posé au moins une question pour laisser la place à la réaction de ton interlocuteur'
      : (usedNextStep
        ? 'tu as cherché à orienter l\'échange vers une suite concrète'
        : 'tu as gardé le fil de ton objectif malgré la résistance en face');

    const workPoints = [];
    if (usedHarsh) {
      workPoints.push('évite les généralisations ou les formules trop fermées ; remplace par un fait daté : « Sur les trois dernières réunions, j\'ai constaté cet écart et voilà son impact. »');
    }
    if (!usedQuestions) {
      workPoints.push('laisse plus d\'espace à l\'écoute après avoir posé le fait : « Comment tu vois les choses de ton côté ? »');
    }
    if (!usedNextStep) {
      workPoints.push('verrouille la fin sur une action précise et une date : « Sur quoi on se met d\'accord dès cette semaine, et quand refait-on un point ? »');
    }
    if (!workPoints.length) {
      workPoints.push('pour gagner encore en impact, raccourcis ton ouverture à deux phrases puis laisse un silence : « Voilà ce que je constate. Comment tu l\'analyses ? »');
    }

    const nType = norm(type + ' ' + ctx);
    let methodLine = 'DESC, pour rester factuel sur les comportements, nommer l\'impact et conclure sur un engagement clair.';
    if (nType.includes('refus')) methodLine = 'l\'assertivité, pour poser un refus net sans te sur-justifier tout en préservant la relation.';
    else if (nType.includes('stress') || nType.includes('charge')) methodLine = 'le cercle d\'influence, pour recentrer l\'échange sur ce que chacun peut réellement ajuster.';
    else if (nType.includes('motivation') || nType.includes('deleg')) methodLine = 'GROW, pour faire émerger les options avec ton collaborateur avant de décider.';

    const person = extractPerson(ctx);
    const whoPrefix = person && person.isProper ? `${person.name}, ` : '';
    const nextPhrase = `« ${whoPrefix}je voudrais qu'on fasse un point simple et factuel sur ce qui se passe en ce moment, t'écouter, et décider ensemble de la suite. »`;

    return [
      `Ce qui a bien marché : ${good1} ; ${good2}.`,
      `À travailler : ${workPoints.slice(0, 2).join(' ')}`,
      `La méthode qui t'aidera : ${methodLine}`,
      `Ta phrase pour la prochaine fois : ${nextPhrase}`,
    ].join('\n');
  }

  // ---- 5. Résumé pour préparer une séance avec un coach humain ----
  function replyResume(promptText) {
    const mTalk = promptText.match(/Échanges récents :\n([\s\S]*?)\n\nSon dernier engagement/);
    const mEng = promptText.match(/Son dernier engagement[^\n]*:\n([^\n]+)/);
    const talk = mTalk ? mTalk[1].trim() : '';
    const eng = mEng ? mEng[1].trim() : '(aucun)';
    const userLines = talk
      .split('\n')
      .filter((l) => l.startsWith('COACHÉ : '))
      .map((l) => l.replace(/^COACHÉ : /, '').trim());
    const main = userLines.length ? extractTopicPhrase(userLines[0]) : 'à compléter';
    const lines = [
      'Bonjour, voici où j\'en suis avant notre séance.',
      `Ce que je vis en ce moment : ${main}.`,
      'Ce que j\'attends de la séance : prendre du recul et clarifier ma prochaine action.',
    ];
    if (eng && eng !== '(aucun)') lines.push(`Mon dernier engagement : ${eng}.`);
    return lines.join('\n');
  }

  // ---- Point d'entrée unique (compatible string ou tableau messages[]) ----
  function respond(prompt) {
    if (typeof prompt === 'string') {
      if (prompt.includes('préparation express')) return replyPrep(prompt);
      if (prompt.includes('vient de s\'entraîner à un entretien')) return replyDebrief(prompt);
      if (prompt.includes('préparer sa prochaine séance avec un coach')) return replyResume(prompt);
      return replyCoach([{ role: 'user', content: '' }, { role: 'user', content: prompt }]);
    }
    if (Array.isArray(prompt)) {
      const first = prompt[0] && typeof prompt[0].content === 'string' ? prompt[0].content : '';
      if (first.includes('Tu joues le rôle du COLLABORATEUR')) return replyRolePlay(prompt);
      return replyCoach(prompt);
    }
    return 'Raconte-moi la situation comme elle vient, on va la démêler ensemble.';
  }

  const api = { respond, detectTopic, extractCommitment, detectDistress };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PockamiLocalCoach = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
