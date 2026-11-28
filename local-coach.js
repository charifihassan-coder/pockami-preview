// Moteur de coaching local adaptatif pour Pockami (100 % sur l'appareil, sans connexion).
// Zéro dépendance, zéro appel réseau. Suit les règles de Pockami : français, tutoiement,
// phrases courtes, pas d'emoji ni de markdown dans la conversation, respect de l'humeur,
// mentions de sécurité (3114, 15, 112), anti-répétition et marqueurs [[ENGAGEMENT:]] / [[LIRE:]].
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

  function hashStr(str) {
    let h = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }

  function pick(list, seed) {
    if (!list.length) return '';
    return list[hashStr(seed) % list.length];
  }

  // Choisit une variante qui n'a pas encore été envoyée dans cette conversation.
  function pickFresh(candidates, prevBotTexts, seed) {
    const prevNorm = (prevBotTexts || []).map((t) => norm(t));
    const fresh = candidates.filter((c) => {
      const nc = norm(c).slice(0, 56);
      return !prevNorm.some((p) => p.includes(nc));
    });
    const pool = fresh.length ? fresh : candidates;
    return pick(pool, seed);
  }

  function capFirst(s) {
    const t = cleanSpaces(s);
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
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

  // ---- Extraction d'un prénom ou rôle d'interlocuteur ----
  const NON_NAMES = new Set([
    'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'mon', 'ma', 'mes',
    'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'le', 'la', 'les', 'un', 'une', 'des', 'du',
    'au', 'aux', 'ce', 'cet', 'cette', 'ces', 'dans', 'pour', 'avec', 'sans', 'sur', 'par',
    'mais', 'donc', 'alors', 'depuis', 'quand', 'comme', 'bonjour', 'salut', 'merci', 'oui',
    'non', 'rien', 'tout', 'tous', 'hier', 'demain', 'lundi', 'mardi', 'mercredi', 'jeudi',
    'vendredi', 'samedi', 'dimanche', 'pockami', 'desc', 'grow', 'kiss', 'pdca', 'rh', 'equipe',
    'agence', 'client', 'clients', 'entretien', 'reunion', 'projet', 'bureau', 'travail',
    'situation', 'probleme', 'sujet', 'objectif', 'crainte', 'besoin', 'manager', 'direction',
    'comment', 'pourquoi', 'quand', 'quel', 'quelle', 'quels', 'quelles', 'combien',
    'donne', 'aide', 'peux', 'fais', 'dis', 'explique', 'propose', 'redige', 'montre',
    'trouve', 'ecris', 'parle', 'imagine', 'reflechis', 'essaie', 'change', 'oublie',
    'voila', 'voici', 'juste', 'vraiment', 'encore', 'aussi', 'beaucoup', 'tres', 'peu',
    'pas', 'bien', 'mal', 'trop', 'plus', 'moins', 'deja', 'jamais', 'toujours', 'souvent',
    'avant', 'apres', 'pendant', 'entre', 'chez', 'sous', 'vers', 'contre', 'surtout',
    'qu', 'est', 'c', 'd', 'l', 'n', 's', 'j', 'm', 't', 'aujourd', 'peut', 'faut', 'sinon',
    'autre', 'autres', 'nouveau', 'nouvelle', 'premier', 'premiere', 'deux', 'trois',
  ]);

  function isLikelyProperName(word) {
    if (!word) return false;
    const n = norm(word);
    if (n.length < 2 || NON_NAMES.has(n)) return false;
    // Exclut les formes verbales à trait d'union (« Donne-moi », « Aide-moi », « Peux-tu », « Est-ce »).
    if (/(?:-(?:moi|toi|lui|leur|nous|vous|le|la|les|en|y|ce|il|elle|on|tu))$/.test(n)) return false;
    // Exclut les débuts avec trait d'union non-prénom (« Qu'est-ce », « Peut-être »).
    if (NON_NAMES.has(n.split('-')[0])) return false;
    return true;
  }

  function lowerFirst(s) {
    const t = cleanSpaces(s);
    if (!t) return '';
    if (/^[A-Z]{2,}\b/.test(t)) return t;
    const firstWord = t.match(/^([A-ZÀ-Ý][a-zà-ÿ-]{2,18})(?:[\s,.:!?]|$)/);
    if (firstWord && isLikelyProperName(firstWord[1])) return t;
    return t.charAt(0).toLowerCase() + t.slice(1);
  }

  function extractPerson(raw) {
    const text = cleanSpaces(raw);
    if (!text) return null;
    const afterPrep = text.match(/(?:\b(?:avec|a|à|de|chez|contre|pour|recadrer|voir|appeler|revoir|dire\s+a|dire\s+à|parler\s+a|parler\s+à)\s+)([A-ZÀ-Ý][a-zà-ÿ-]{2,18})\b/);
    if (afterPrep && isLikelyProperName(afterPrep[1])) return { name: afterPrep[1], isProper: true };
    const lead = text.match(/^([A-ZÀ-Ý][a-zà-ÿ-]{2,18})(?:[\s,.:!?]|$)/);
    if (lead && isLikelyProperName(lead[1])) return { name: lead[1], isProper: true };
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
      .replace(/^(bonjour|salut|hello|coucou|bonsoir)[,!.\s]*/i, '')
      .replace(/^(je dois|j['’]ai besoin de|j['’]aimerais|je voudrais|je veux|il faut que je)\s+/i, '');
    const cut = t.split(/[.!?\n]/)[0].trim();
    if (!cut) return '';
    return cut.length > 72 ? cut.slice(0, 69).replace(/\s+\S*$/, '') + '…' : cut;
  }

  // ---- Catalogue de situations managériales ----
  const TOPICS = [
    {
      key: 'recadrage',
      label: 'recadrage',
      patterns: [
        [/\b(recadr|retard|absen|regle|cadre|discipline|comportement|attitude|irrespect|inacceptable|erreurs?\s+repet|ne\s+respecte\s+pas|delai|non\s+fait|ecart)/g, 3],
        [/\b(reunion|ponctualite|remarque|rappel|limite|serieux|derapage)/g, 1],
      ],
      method: 'DESC',
      fiche: 'DESC',
      article: 'conversation-difficile',
      rpType: 'Recadrage',
      probes: [
        'As-tu déjà posé ces faits précisément avec {who}, ou ce sera la première discussion sur ce point ?',
        'Qu\'est-ce que tu attends concrètement comme changement après cet échange avec {who} ?',
        'Quel est l\'impact le plus concret de cette situation sur le reste de ton équipe ?',
      ],
      proposal: 'Sur un recadrage, la méthode DESC t\'aide à rester sur les faits sans attaquer la personne : décrire ce que tu observes, exprimer l\'impact pour l\'équipe, formuler une demande précise et conclure sur la suite. Tu peux taper « fiche DESC » pour le mémo, ou tester ton ouverture dans « Mise en situation ».',
      openers: [
        '« {whoCap}, j\'ai besoin qu\'on fasse un point factuel sur ce qui se passe depuis quelques semaines. Voilà l\'impact concret aujourd\'hui, et je veux qu\'on se mette d\'accord sur la suite. »',
        '« {whoCap}, je préfère qu\'on en parle directement maintenant : j\'ai constaté un écart par rapport au cadre commun. Comment tu analyses la situation de ton côté ? »',
      ],
      steps: 'Trois temps simples pour tenir cet échange avec {who} : 1) pose un seul fait daté et son impact, sans adjectif ; 2) laisse-lui vraiment la parole pour comprendre ce qui bloque ; 3) conclus sur un ajustement précis et une date de point.',
      pitfall: 'Le risque classique dans un recadrage, c\'est de laisser dériver vers des excuses générales (« tout le monde est débordé »). Si ça arrive, reconnais la charge en une phrase puis ramène calmement sur le fait précis et l\'engagement attendu.',
      actionHint: 'Quel créneau peux-tu poser avec {who}, et sur quel premier ajustement précis ?',
    },
    {
      key: 'feedback',
      label: 'feedback difficile',
      patterns: [
        [/\b(feedback|retour\s+(difficile|negatif|delicat)|sous-?performance|resultats?\s+en\s+baisse|baisse\s+de\s+performance|qualite|bacle|insuffisant|evaluation|entretien\s+annuel)/g, 3],
        [/\b(dossier|chiffres|objectifs?\s+non\s+atteints?|progres|ameliorer|critique)/g, 1],
      ],
      method: 'DESC',
      fiche: 'DESC',
      article: 'feedback-48h',
      rpType: 'Feedback difficile',
      probes: [
        'Quels sont les deux faits récents les plus précis sur lesquels tu peux t\'appuyer avec {who} ?',
        'À ton avis, le frein chez {who} vient plutôt d\'une attente floue, d\'une compétence à renforcer ou de la motivation ?',
        'Qu\'est-ce que tu veux que {who} fasse différemment dès la semaine prochaine ?',
      ],
      proposal: 'Pour un feedback difficile, appuie-toi sur la méthode DESC : pars d\'un exemple récent et précis, nomme son impact concret, cherche la cause avec {who}, puis fixe un seul ajustement mesurable. Tu peux demander la « fiche DESC » ou répéter l\'échange dans « Mise en situation ».',
      openers: [
        '« {whoCap}, je veux te faire un retour franc sur un point récent, pour qu\'on regarde ensemble ce qui a bloqué et comment ajuster. »',
        '« {whoCap}, on fait un point rapide sur tes derniers dossiers : il y a des choses qui tiennent bien, et un point précis sur lequel on doit progresser ensemble. »',
      ],
      steps: 'Pour que le retour passe sans braquer {who} : 1) donne un exemple daté de moins de 48 heures si possible ; 2) demande-lui son propre regard avant de donner ta solution ; 3) ne retiens qu\'une seule priorité d\'amélioration avec un suivi court.',
      pitfall: 'Évite le « feedback sandwich » (un compliment artificiel juste avant le reproche) : ça rend le message flou. Sois direct, factuel et respectueux dès la première phrase.',
      actionHint: 'Quelle première piste concrète veux-tu travailler avec {who}, et pour quand ?',
    },
    {
      key: 'refus',
      label: 'refus d\'une demande',
      patterns: [
        [/\b(refus|dire\s+non|augmentation|prime|promotion|teletravail|conge|vacances|mutation|budget|demande\s+que\s+je\s+ne\s+peux\s+pas|pas\s+possible|accorder)/g, 3],
        [/\b(decevoir|frustre|reclame|insiste|negoci)/g, 1],
      ],
      method: 'l\'assertivité',
      fiche: 'fiche assertivité',
      article: 'dire-non',
      rpType: 'Refuser une demande',
      probes: [
        'Qu\'est-ce qui te pèse le plus dans ce refus : sa réaction sur le moment, ou la suite pour sa motivation ?',
        'Y a-t-il une alternative réaliste ou une prochaine échéance que tu peux poser, ou c\'est un non définitif ?',
      ],
      proposal: 'Pour dire non sans casser la relation, l\'assertivité tient en trois temps : montrer que tu as compris sa demande, annoncer le refus clairement sans te sur-justifier, puis ouvrir sur ce qui reste possible ou sur les critères pour la suite. Écris « fiche assertivité » ou répète la scène dans « Mise en situation ».',
      openers: [
        '« {whoCap}, j\'ai bien pris le temps d\'étudier ta demande. Je ne peux pas y répondre favorablement aujourd\'hui, et je préfère te le dire clairement pour qu\'on regarde ensemble ce qui est possible ensuite. »',
        '« {whoCap}, je sais que ce sujet compte pour toi. Sur cette demande précise, ma réponse est non pour l\'instant, mais je veux qu\'on voie ce qu\'on peut construire d\'ici le prochain point. »',
      ],
      steps: 'Trois repères pour tenir un refus clair : 1) annonce la réponse tôt dans l\'échange sans tourner autour ; 2) accueille la déception en silence sans t\'excuser de décider ; 3) fixe ce qui dépend de lui ou de toi pour la prochaine étape.',
      pitfall: 'Le piège le plus courant est de multiplier les justifications : plus tu justifies, plus tu ouvres un débat sans fin. Une raison claire et honnête suffit.',
      actionHint: 'Quand vas-tu donner cette réponse à {who} ?',
    },
    {
      key: 'conflit',
      label: 'conflit dans l\'équipe',
      patterns: [
        [/\b(conflit|tension|dispute|ne\s+se\s+parlent\s+plus|clan|guerre|hostil|clash|ambiance\s+tendue|oppos|friction|mediat|desaccord\s+entre)/g, 3],
        [/\b(collegues|deux\s+personnes|rumeurs|reproches|equipe\s+divisee)/g, 1],
      ],
      method: 'DESC',
      fiche: 'DESC',
      article: 'conflits-6-conseils',
      rpType: 'Conflit entre collaborateurs',
      probes: [
        'As-tu déjà écouté chaque personne séparément, ou la tension vient tout juste d\'éclater ?',
        'Le blocage porte surtout sur la répartition du travail, ou sur la relation entre eux ?',
      ],
      proposal: 'Dans un conflit entre collaborateurs, commence par écouter chacun séparément pour séparer les faits des interprétations, puis réunis-les pour poser des règles simples de fonctionnement avec la méthode DESC. Tu peux demander la « fiche DESC » ou tester ton cadrage dans « Mise en situation ».',
      openers: [
        '« Je constate que la tension actuelle pèse sur le travail quotidien. Je veux entendre ton point de vue sur les faits, puis on posera des règles simples de fonctionnement. »',
        '« Je ne cherche pas un coupable, je veux qu\'on retrouve un fonctionnement professionnel clair entre vous. Qu\'est-ce qui bloque concrètement au quotidien ? »',
      ],
      steps: 'La séquence qui désamorce le mieux : 1) un tête-à-tête court avec chacun pour écouter sa version ; 2) une réunion à trois centrée uniquement sur le fonctionnement à venir (pas sur le passé) ; 3) un point de vérification quinze jours plus tard.',
      pitfall: 'Évite de te transformer en arbitre du passé : plus on refait l\'historique des torts, plus chacun campe sur sa position. Ramène toujours vers : « comment travaille-t-on ensemble dès lundi ? »',
      actionHint: 'Quel premier tête-à-tête peux-tu caler, et d\'ici quand ?',
    },
    {
      key: 'changement',
      label: 'annonce d\'un changement',
      patterns: [
        [/\b(changement|reorganisation|restructuration|portefeuille|fusion|nouveau\s+(process|outil|referentiel|organisation)|annoncer|transition|resistance\s+au\s+changement)/g, 3],
        [/\b(bouscule|inquietude|annonce|collectif|impose)/g, 1],
      ],
      method: 'le cadre changement et écoute',
      fiche: 'fiche changement',
      article: 'changement',
      rpType: 'Annoncer un changement',
      probes: [
        'Quelle est la marge de manœuvre réelle de ton équipe dans ce changement, et qu\'est-ce qui n\'est pas négociable ?',
        'Quelle réaction redoutes-tu le plus au moment de l\'annonce ?',
      ],
      proposal: 'Pour annoncer un changement qui bouscule, pose très vite ce qui change et ce qui reste stable, laisse un vrai temps aux réactions sans minimiser, puis concentre l\'échange sur le concret des deux prochaines semaines. Tu peux taper « fiche changement » ou répéter l\'annonce dans « Mise en situation ».',
      openers: [
        '« Je veux te partager une évolution qui touche notre organisation, t\'expliquer pourquoi elle arrive, et regarder avec toi ce dont tu as besoin pour la traverser. »',
        '« Voilà ce qui va changer, voilà ce qui ne bouge pas, et voilà sur quoi nous avons encore la main ensemble. Quelle est ta première question ? »',
      ],
      steps: 'Pour bien mener la transition : 1) annonce sans détour le quoi et le pourquoi ; 2) nomme ce qui n\'est pas négociable et ce sur quoi l\'équipe peut choisir ; 3) allège ou décale une charge secondaire pendant la mise en route.',
      pitfall: 'Ne cherche pas à convaincre tout le monde dès le premier jour : face à un changement subi, la première réaction est souvent le doute ou l\'agacement. L\'écoute calme vaut mieux qu\'un plaidoyer.',
      actionHint: 'Quelle première étape concrète veux-tu préparer avant l\'annonce, et pour quand ?',
    },
    {
      key: 'stress_charge',
      label: 'stress ou surcharge',
      patterns: [
        [/\b(stress|surcharge|deborde|pression|plus\s+le\s+temps|epuis|charge\s+de\s+travail|submerge|noy[ee]|trop\s+de\s+choses|priorit|urgence\s+permanente)/g, 3],
        [/\b(fatigue|tete\s+sous\s+l'eau|courir|agenda|reunions?\s+tout\s+le\s+temps)/g, 1],
      ],
      method: 'le cercle d\'influence',
      fiche: 'fiche cercle d\'influence',
      article: 'tensions-2026',
      rpType: null,
      probes: [
        'Dans tout ce qui te pèse cette semaine, qu\'est-ce qui dépend directement de toi et qu\'est-ce que tu subis ?',
        'Si tu ne pouvais décaler ou déléguer qu\'une seule chose dès demain, ce serait laquelle ?',
      ],
      proposal: 'Quand la charge déborde, le cercle d\'influence aide à reprendre la main : sépare ce que tu contrôles directement, ce que tu peux renégocier, et ce sur quoi tu n\'as pas prise. Tape « Eisenhower » ou « fiche cercle d\'influence » pour trier tes priorités en deux minutes.',
      openers: [
        '« Sur ma semaine actuelle, je dois arbitrer : si je garde cette priorité en tête, il faut qu\'on décale cet autre dossier à la semaine prochaine. »',
      ],
      steps: 'Un tri rapide en 3 gestes : 1) note les 3 seuls sujets qui doivent vraiment avancer cette semaine ; 2) identifie une réunion ou une tâche que tu peux annuler, raccourcir ou confier ; 3) bloque un créneau protégé dans ton agenda avant qu\'il ne se remplisse.',
      pitfall: 'Vouloir tout absorber seul finit par bloquer l\'équipe autant que toi. Rendre un arbitrage visible n\'est pas un aveu de faiblesse, c\'est du pilotage.',
      actionHint: 'Quelle est la plus petite chose que tu peux alléger ou bloquer d\'ici demain ?',
    },
    {
      key: 'delegation',
      label: 'délégation',
      patterns: [
        [/\b(delegu|confier|tout\s+faire\s+moi|lacher\s+prise|micro-?manag|controle|autonom|ne\s+sais\s+pas\s+deleguer)/g, 3],
        [/\b(dossier|responsabilite|verifier|reprendre\s+derriere)/g, 1],
      ],
      method: 'GROW',
      fiche: 'GROW',
      article: 'deleguer',
      rpType: null,
      probes: [
        'Qu\'est-ce qui te retient le plus de confier ce sujet : le risque d\'erreur, le temps d\'expliquer, ou la crainte de surcharger l\'équipe ?',
        'Quelle tâche précise pourrais-tu confier en test cette semaine avec un point d\'étape court ?',
      ],
      proposal: 'Pour déléguer sereinement, la méthode GROW permet de fixer le résultat attendu, le niveau d\'autonomie et un point d\'étape daté, plutôt que de dicter chaque geste. Écris « GROW » pour la fiche complète.',
      openers: [
        '« Je te confie ce sujet en autonomie jusqu\'à vendredi : voilà le résultat attendu, et on fait un point de dix minutes mercredi pour voir si tu as besoin d\'un appui. »',
      ],
      steps: 'Pour bien passer la main : 1) définis le résultat attendu et la date, pas la recette étape par étape ; 2) demande à la personne comment elle compte s\'y prendre ; 3) fixe un seul point d\'étape intermédiaire pour sécuriser sans reprendre la main.',
      pitfall: 'Reprendre le dossier au premier accroc apprend à l\'équipe qu\'il suffit d\'attendre que tu fasses à sa place. Accompagne la correction au lieu de refaire.',
      actionHint: 'Quelle mission précise peux-tu confier cette semaine, et à qui ?',
    },
    {
      key: 'motivation',
      label: 'motivation ou reconnaissance',
      patterns: [
        [/\b(demotiv|desengag|lassitude|reconnaissance|motiver|ennui|partir|demission|turnover|moral|ambiance|equipe\s+fatiguee)/g, 3],
        [/\b(merci|valoris|sens|impliqu|energie)/g, 1],
      ],
      method: 'GROW',
      fiche: 'GROW',
      article: 'motivation-ambiance',
      rpType: null,
      probes: [
        'Qu\'est-ce qui te fait dire que l\'énergie baisse chez {who} : un événement précis, ou une lassitude qui s\'installe ?',
        'Sais-tu aujourd\'hui ce qui donne encore du sens au travail de {who} ?',
      ],
      proposal: 'Avant de proposer des solutions à sa place, un entretien court avec la méthode GROW (objectif, réalité, options, prochain pas) redonne de la prise à {who} et fait émerger son vrai moteur. Tape « GROW » si tu veux les questions clés.',
      openers: [
        '« {whoCap}, j\'ai envie qu\'on prenne vingt minutes pour parler de ce qui te donne de l\'énergie en ce moment et de ce qui te pèse dans ton quotidien. »',
      ],
      steps: 'Trois leviers concrets : 1) reconnais une contribution précise (pas un merci générique) ; 2) demande ce qui l\'irrite au quotidien et règle un irritant rapide ; 3) donne-lui une vraie marge d\'initiative sur un sujet qui l\'intéresse.',
      pitfall: 'Un discours motivant sans changement concret sonne vite creux. Un petit irritant supprimé vaut mieux que de grandes paroles.',
      actionHint: 'Quand peux-tu caler ce point individuel avec {who} ?',
    },
    {
      key: 'prise_de_poste',
      label: 'prise de poste',
      patterns: [
        [/\b(prise\s+de\s+poste|nouveau\s+poste|nouvelle\s+equipe|legitimite|ancien\s+collegue|premiers?\s+(jours|mois|pas)|prendre\s+mes\s+marques|nouveau\s+manager)/g, 3],
        [/\b(credibilite|positionner|integration|observer)/g, 1],
      ],
      method: 'le cadre de prise de poste et GROW',
      fiche: 'fiche prise de poste',
      article: 'premiers-pas',
      rpType: null,
      probes: [
        'Qu\'est-ce qui te semble le plus délicat en ce moment : ta posture face à l\'équipe, ou clarifier les attentes avec ta direction ?',
        'As-tu déjà pris le temps de rencontrer chaque personne en tête-à-tête ?',
      ],
      proposal: 'En prise de poste, écoute chacun en individuel sans tout bousculer dès le début, puis réunis l\'équipe pour partager un cap clair et trois règles simples de fonctionnement. Écris « fiche prise de poste » pour le mémo complet.',
      openers: [
        '« J\'arrive avec l\'envie de comprendre d\'abord comment vous travaillez : dis-moi ce qui tourne bien ici et ce que tu aimerais voir évoluer. »',
      ],
      steps: 'Tes trois premiers repères : 1) rencontre chacun 30 minutes en écoutant plus que tu ne parles ; 2) clarifie avec ton N+1 les deux priorités attendues à 90 jours ; 3) pose trois règles de fonctionnement simples avec toute l\'équipe.',
      pitfall: 'Vouloir prouver ta légitimité en tranchant tout trop vite crée souvent de la résistance. La clarté calme installe mieux l\'autorité que la précipitation.',
      actionHint: 'Quel premier pas concret veux-tu poser cette semaine avec ton équipe ?',
    },
    {
      key: 'hierarchie',
      label: 'échange avec la direction',
      patterns: [
        [/\b(n\+1|directeur|directrice|direction|hierarchie|patron|injonction|contradictoire|manque\s+de\s+soutien|remonter|arbitrage)/g, 3],
        [/\b(pression\s+d'en\s+haut|objectifs?\s+irrealistes?|validation)/g, 1],
      ],
      method: 'l\'assertivité et le cercle d\'influence',
      fiche: 'fiche assertivité',
      article: 'dire-non',
      rpType: 'Autre situation',
      probes: [
        'Si tu demandes un arbitrage clair à ta direction, quelles sont les deux options concrètes que tu peux poser sur la table ?',
        'Qu\'est-ce que tu veux absolument faire entendre sans te mettre en opposition frontale ?',
      ],
      proposal: 'Face à une injonction difficile, l\'assertivité consiste à venir avec des faits chiffrés et deux options d\'arbitrage plutôt qu\'un simple constat de surcharge : tu rends la contrainte visible et tu fais choisir la priorité. Tu peux taper « fiche assertivité » ou préparer l\'échange dans « Prépa express ».',
      openers: [
        '« Avec la charge actuelle, je ne peux pas tenir ces deux priorités au même niveau de qualité. Voilà deux options possibles : laquelle veux-tu qu\'on privilégie ? »',
      ],
      steps: 'Pour faire bouger un arbitrage vers le haut : 1) chiffre l\'impact concret (délais, clients, risque d\'erreur) en trois lignes ; 2) présente deux scénarios réalistes et dis lequel tu recommandes ; 3) demande une décision claire sur ce qui passe après.',
      pitfall: 'Dire simplement « c\'est trop » invite à entendre « débrouillez-vous ». Poser deux scénarios oblige à choisir.',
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

  function detectDistress(text) {
    const n = norm(text);
    if (/\b(suicide|suicid|envie\s+d'en\s+finir|plus\s+envie\s+de\s+vivre|me\s+faire\s+du\s+mal|mourir|foutre\s+en\s+l'air)/.test(n)) {
      return 'critical';
    }
    if (/\b(je\s+craque|au\s+bout\s+du\s+rouleau|je\s+n'en\s+peux\s+plus|burn-?out|detresse|effondre|je\s+pleure|a\s+bout|harcelement\s+moral|souffrance\s+au\s+travail)/.test(n)) {
      return 'heavy';
    }
    return null;
  }

  function detectImminent(text) {
    const n = norm(text);
    return /\b(dans\s+\d+\s*(min|minutes|h|heure|heures)|tout\s+a\s+l'heure|cet\s+apres-?midi|dans\s+une\s+heure|dans\s+peu\s+de\s+temps|entretien\s+imminent|juste\s+avant|bientot\s+un\s+entretien)\b/.test(n);
  }

  function isGreetingOnly(text) {
    const n = norm(text).replace(/[!?.,\s]+/g, ' ').trim();
    return /^(bonjour|salut|hello|coucou|bonsoir|hey|ca va|comment ca va|bonjour pockami|salut pockami)$/.test(n);
  }

  function isThanksOrAck(text) {
    const n = norm(text).replace(/[!?.,\s]+/g, ' ').trim();
    return /^(merci|merci beaucoup|super|parfait|top|genial|ok|d'accord|compris|c'est clair|tres bien|nickel|ca marche)$/.test(n);
  }

  function isTopicReset(text) {
    const n = norm(text);
    return /\b(autre\s+(sujet|situation|chose|probleme)|changer\s+de\s+sujet|nouveau\s+sujet|oublie\s+ca)\b/.test(n);
  }

  function isUncertain(text) {
    const n = norm(text);
    return /\b(je\s+ne\s+sais\s+pas|je\s+sais\s+pas|aucune\s+idee|j'hesite|pas\s+sur|difficile\s+a\s+dire|bof|aucun\s+des\s+deux)\b/.test(n);
  }

  function detectIntent(text) {
    const n = norm(text);
    if (/\b(mail|email|e-mail|message\s+ecrit|ecrire\s+un\s+message|redige|rediger)/.test(n)) return 'message';
    if (/\b(exemple|phrase|formule|comment\s+(ouvrir|commencer|aborder|formuler|lui\s+dire|dire)|que\s+dire|quoi\s+dire|mot\s+pour\s+mot|script)/.test(n)) return 'phrase';
    if (/\b(etapes?|plan|comment\s+faire|quoi\s+faire|par\s+ou\s+commencer|deroule|conseil|piste|aide-?moi|que\s+faire)/.test(n)) return 'steps';
    if (/\b(se\s+braqu|colere|agressi|s'enerv|crie|explos|defensive|mal\s+le\s+prendre)/.test(n)) return 'braquage';
    if (/\b(pleur|effondr|sensible|fragile|demotiv|culpabilis|blesser|abimer\s+la\s+relation)/.test(n)) return 'emotion';
    if (/\b(et\s+si\s+(il|elle)\s+(refuse|nie|minimise|dit\s+non)|mauvaise\s+foi|excuse|minimise|nie)/.test(n)) return 'deni';
    if (/\b(piege|eviter|erreur\s+a\s+eviter|attention|vigilance|risque)/.test(n)) return 'pitfall';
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
    if (timeMatch) action = action.replace(timeMatch[0], '');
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

  function moodPrefix(humeur, isFirstTurn, prenom) {
    const hi = prenom && isFirstTurn ? prenom + ', ' : '';
    if (!isFirstTurn) return '';
    if (humeur === 'Des soucis') return hi ? `${capFirst(hi)}je vois que ça te préoccupe en ce moment. ` : 'Je vois que ça te préoccupe en ce moment. ';
    if (humeur === 'Sous tension') return hi ? `${capFirst(hi)}on va poser ça tranquillement avant de décider quoi que ce soit. ` : 'On va poser ça tranquillement avant de décider quoi que ce soit. ';
    if (humeur === 'Fatigue') return hi ? `${capFirst(hi)}on garde ça simple et court aujourd\'hui. ` : 'On garde ça simple et court aujourd\'hui. ';
    return '';
  }

  function fillVars(tpl, vars) {
    return String(tpl || '')
      .replace(/\{who\}/g, vars.who)
      .replace(/\{whoCap\}/g, vars.whoCap)
      .replace(/\{fact\}/g, vars.fact);
  }

  // ---- 1. Discussion libre (mode coach) ----
  function replyCoach(messages) {
    const systemText = messages[0] ? messages[0].content : '';
    const meta = extractMeta(systemText);
    const history = messages.slice(1);
    const prevBot = history.filter((m) => m.role === 'assistant').map((m) => m.content);
    const userMsgs = history.filter((m) => m.role === 'user');
    const lastUser = userMsgs.length ? userMsgs[userMsgs.length - 1].content : '';

    // 1. Sécurité prioritaire : détresse grave
    const distress = detectDistress(lastUser);
    if (distress === 'critical') {
      return 'Ce que tu traverses a l\'air vraiment lourd, et tu n\'as pas à rester seul avec ça. Parle-en dès maintenant à une personne de confiance ou à un professionnel. Le 3114 t\'écoute jour et nuit, gratuitement, et en cas d\'urgence appelle le 15 ou le 112.';
    }
    if (distress === 'heavy') {
      const p = meta.prenom ? `${meta.prenom}, ` : '';
      return `${capFirst(p)}tu portes beaucoup en ce moment, et ce n'est pas anodin. Avant de parler d'outils ou de méthode, comment tu tiens aujourd'hui ? Si la charge ou la souffrance s'installe, en parler à une personne de confiance, à un médecin ou à un coach humain t'aidera bien davantage qu'une application. Et si ça devient trop lourd, le 3114 écoute jour et nuit, gratuitement.`;
    }
    if (meta.humeur === 'À bout' && userMsgs.length === 1) {
      const p = meta.prenom ? `${meta.prenom}, ` : '';
      return `${capFirst(p)}tu as indiqué te sentir à bout aujourd'hui. Avant de chercher une solution ou un outil, comment tu vas là tout de suite ? Si tu as quelqu'un de confiance à qui en parler dans la journée, ça vaut la peine de ne pas garder ça seul.`;
    }

    // 2. Transparence IA
    const nLast = norm(lastUser);
    if (/\b(qui\s+es-?tu|tu\s+es\s+(une\s+ia|un\s+robot|humain|un\s+vrai\s+coach)|es-?tu\s+(humain|une\s+ia))\b/.test(nLast)) {
      return 'Je suis Pockami, un assistant fondé sur l\'intelligence artificielle, pas un coach humain. Ici je tourne directement sur ton appareil, sans connexion, pour t\'aider à prendre du recul, préparer tes entretiens et suivre tes engagements.';
    }

    // 3. Salutations simples, remerciements ou changement de sujet
    if (isGreetingOnly(lastUser)) {
      const p = meta.prenom ? ` ${meta.prenom}` : '';
      return pickFresh([
        `Bonjour${p}. Quelle situation de management t'occupe en ce moment ? Décris-la en deux lignes, ou lance une « Prépa express » depuis le menu si tu as un entretien imminent.`,
        `Bonjour${p}. De quoi veux-tu parler aujourd'hui : un entretien à préparer, une tension dans l'équipe ou une décision à prendre ?`,
      ], prevBot, lastUser);
    }
    if (isTopicReset(lastUser)) {
      return 'D\'accord, on repart sur un nouveau sujet. Raconte-moi en quelques mots ce qui t\'occupe maintenant.';
    }
    if (isThanksOrAck(lastUser)) {
      return pickFresh([
        'Avec plaisir. Si tu veux ancrer ça, dis-moi quelle petite action tu testes et d\'ici quand, ou lance « Mise en situation » dans le menu pour répéter.',
        'Très bien. Si une autre situation te vient ou si tu veux répéter l\'échange à blanc, je suis là.',
      ], prevBot, lastUser + prevBot.length);
    }

    // 4. Fenêtre active de conversation (depuis le dernier changement de sujet)
    let startIdx = 0;
    for (let i = userMsgs.length - 1; i >= 0; i--) {
      if (isTopicReset(userMsgs[i].content)) { startIdx = i + 1; break; }
    }
    const activeUsers = userMsgs
      .slice(startIdx)
      .filter((m) => !/^\(/.test(cleanSpaces(m.content)) && !isGreetingOnly(m.content));
    const realTurn = activeUsers.length || 1;
    const firstReal = (activeUsers[0] && activeUsers[0].content) || lastUser;
    const activeText = activeUsers.map((m) => m.content).join('\n') || lastUser;

    // Détection thématique : la situation initiale pèse double, sauf si le dernier message change clairement de domaine.
    const topicLast = detectTopic(lastUser);
    const topicOverall = detectTopic(firstReal + '\n' + activeText);
    const topic = topicOverall || topicLast;

    const personFirst = extractPerson(firstReal);
    const personLast = extractPerson(lastUser);
    const person = (personLast && personLast.isProper) ? personLast : (personFirst || personLast || extractPerson(activeText));
    const who = person ? person.name : 'cette personne';
    const whoCap = person && person.isProper ? person.name : capFirst(who);
    const fact = extractTopicPhrase(firstReal);
    const vars = { who, whoCap, fact: lowerFirst(fact) || 'ce sujet' };

    const lireAlready = prevBot.some((t) => t.includes('[[LIRE:'));
    const lireTag = topic && !lireAlready && realTurn >= 2 ? `\n[[LIRE: ${topic.article}]]` : '';

    // 5. Entretien imminent
    if (detectImminent(lastUser) && realTurn <= 2) {
      const intro = topic
        ? `Tu as cet échange de ${topic.label} très bientôt : mieux vaut aller droit à l'essentiel.`
        : 'Ton entretien arrive vite : mieux vaut aller droit à l\'essentiel.';
      return `${intro} Ouvre « Prépa express » dans le menu en haut à gauche : en trois questions, tu auras ta phrase d'ouverture, tes deux points clés et une réponse si ça se tend.`;
    }

    // 6. Capture d'engagement décidé par le manager
    const existingEng = prevBot.some((t) => t.includes('[[ENGAGEMENT:'));
    const commit = realTurn >= 2 ? extractCommitment(lastUser) : null;
    if (commit && !existingEng) {
      const encourage = topic && topic.rpType
        ? 'Si tu veux tester ta première phrase avant d\'y aller, tu peux lancer « Mise en situation » dans le menu.'
        : 'Je te demanderai comment ça s\'est passé à ta prochaine visite.';
      return `C'est clair et concret : ${lowerFirst(commit.action)}, ${commit.echeance}. ${encourage}\n[[ENGAGEMENT: ${commit.action} || ${commit.echeance}]]${lireTag}`;
    }

    // 7. Demandes explicites en cours de conversation (exemples, étapes, mail, objections, hésitation)
    const intent = detectIntent(lastUser);
    if (intent === 'message') {
      const subject = topic ? topic.label : 'notre échange';
      return `Pour un message court avant de vous voir, reste factuel et neutre : « Bonjour ${person && person.isProper ? person.name : ''}, je voudrais qu'on prenne quinze minutes pour faire le point sur ${subject} et regarder ensemble la suite. Quel créneau te convient d'ici demain ? » Évite de traiter le fond par écrit : garde le sujet pour l'oral.`;
    }
    if (intent === 'phrase') {
      const candidates = topic && topic.openers && topic.openers.length
        ? topic.openers.map((o) => `Tu peux ouvrir ainsi : ${fillVars(o, vars)} Laisse ensuite un vrai silence pour entendre sa réaction.`)
        : [`Tu peux ouvrir simplement : « ${whoCap}, je voudrais qu'on prenne dix minutes pour parler franchement de la situation et voir comment avancer ensemble. »`];
      return pickFresh(candidates, prevBot, lastUser + prevBot.length) + lireTag;
    }
    if (intent === 'steps') {
      if (topic && topic.steps) {
        return `${fillVars(topic.steps, vars)} Quelle étape te demande le plus de préparation ?${lireTag}`;
      }
      return 'Trois étapes simples pour débloquer la situation : 1) pose un seul fait précis sans interprétation ; 2) écoute le point de vue en face avant de proposer ; 3) valide un premier pas daté. Sur laquelle veux-tu travailler ?';
    }
    if (intent === 'pitfall' && topic && topic.pitfall) {
      return `${fillVars(topic.pitfall, vars)} Est-ce que tu veux qu'on prépare la phrase d'ouverture ensemble ?`;
    }
    if (intent === 'braquage') {
      const rpNote = topic && topic.rpType ? ' Tu peux aussi t\'entraîner face à cette réaction dans « Mise en situation ».' : '';
      return pickFresh([
        `Si ${who} se braque, baisse d'un ton au lieu d'argumenter plus fort. Tu peux dire : « Je vois que ça te met en tension, ce n'est pas contre toi, je veux juste qu'on règle ce point précis ensemble. »${rpNote}`,
        `Face à une réaction vive, marque une courte pause et nomme l'émotion sans céder sur le fond : « Je t'entends, prenons deux minutes pour poser les faits calmement. »${rpNote}`,
      ], prevBot, lastUser + prevBot.length);
    }
    if (intent === 'emotion') {
      return pickFresh([
        `Si l'émotion monte, accueille-la sans reculer sur le cadre : laisse un silence court, puis dis « Je vois que c'est difficile à entendre, on prend quelques minutes pour en parler calmement ». Ensuite tu reviens sur la suite.`,
        `Protéger la relation ne veut pas dire éviter le sujet. Dire les faits tôt, en tête-à-tête et avec respect, abîme beaucoup moins la confiance que laisser la tension s'installer.`,
      ], prevBot, lastUser + prevBot.length);
    }
    if (intent === 'deni') {
      return pickFresh([
        `Si ${who} minimise ou nie, évite le débat d'opinion et reviens sur un seul fait daté et observable. Demande-lui simplement : « Comment tu expliques cet écart, et qu'est-ce que tu proposes pour que ça ne se reproduise plus ? »`,
        `Quand quelqu'un renvoie la faute ailleurs, recentre doucement : « On regardera le reste à part ; là je veux qu'on voie ce qui dépend de nous deux dès cette semaine. »`,
      ], prevBot, lastUser + prevBot.length);
    }
    if (isUncertain(lastUser)) {
      if (topic) {
        return `C'est normal d'hésiter. On peut avancer par un petit choix simple : veux-tu d'abord une phrase d'ouverture prête à dire à ${who}, ou plutôt les trois étapes clés pour mener l'échange ?`;
      }
      return 'Pas de souci. Choisis la piste qui t\'aide le plus là tout de suite : clarifier ton objectif en une phrase, ou préparer comment ouvrir la discussion ?';
    }

    // 8. Tour 1 : Accueil naturel (sans répéter bêtement le texte brut entre guillemets si court ou maladroit)
    if (realTurn === 1) {
      const pref = moodPrefix(meta.humeur, true, meta.prenom);
      if (topic) {
        const q = fillVars(pickFresh(topic.probes, prevBot, lastUser), vars);
        if (meta.humeur === 'Fatigue') {
          return `${pref}Tu fais face à un sujet de ${topic.label}${person ? ' avec ' + who : ''}. ${q}`;
        }
        return `${pref}Je vois la situation : un sujet de ${topic.label}${person ? ' avec ' + who : ''}. ${q}`;
      }
      return `${pref}D'accord, je vois le contexte. Qu'est-ce qui te bloque ou te pèse le plus dans cette situation aujourd'hui ?`;
    }

    // 9. Tour 2 : Proposer la méthode adaptée + article [[LIRE:]]
    if (realTurn === 2) {
      if (topic) {
        const prop = fillVars(topic.proposal, vars);
        const hint = fillVars(topic.actionHint, vars);
        const body = meta.humeur === 'Fatigue'
          ? `Sur ce point, ${topic.method} est la piste la plus directe (tape « ${topic.fiche} » si tu veux le mémo). ${hint}`
          : `${prop} ${hint}`;
        return `${body}${lireTag}`;
      }
      return 'Pour avancer concrètement, commence par distinguer ce qui dépend directement de toi de ce que tu subis, puis pose un fait précis et une seule demande. Qu\'est-ce que tu veux obtenir en priorité ?';
    }

    // 10. Tours 3+ : Progression sans JAMAIS boucler (chaque tour apporte un nouvel angle utile)
    const progression = [];
    if (topic) {
      if (topic.openers && topic.openers.length) {
        progression.push(`Pour passer au concret, voilà une ouverture possible : ${fillVars(topic.openers[0], vars)} Est-ce que cette tournure te convient, ou tu préfères l'adapter ?${lireTag}`);
      }
      if (topic.steps) {
        progression.push(`${fillVars(topic.steps, vars)} Laquelle de ces étapes te paraît la plus délicate ?${lireTag}`);
      }
      if (topic.pitfall) {
        progression.push(`${fillVars(topic.pitfall, vars)} Si tu veux tester en conditions réelles, lance « Mise en situation » dans le menu, ou dis-moi quelle action tu te fixes et pour quel jour.`);
      }
      progression.push(`Si tu es prêt à passer à l'action, dis-moi simplement ce que tu décides de faire et d'ici quand (par exemple « je cale un point avec ${who} d'ici jeudi ») pour que je le note dans tes engagements.`);
    } else {
      progression.push('Pour débloquer la suite, essaie de formuler en une phrase le résultat précis que tu veux obtenir après cet échange.');
      progression.push('Si tu dois en parler bientôt, tu peux lancer « Prépa express » dans le menu : trois questions et tu repars avec ton fil conducteur.');
      progression.push('Dis-moi le premier pas réaliste que tu peux poser cette semaine (et pour quel jour) pour que je le garde dans tes engagements.');
    }

    return pickFresh(progression, prevBot, lastUser + realTurn);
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
    if (/\b(colere|braqu|enerv|agressi|defens|crie|claque)/.test(nFear)) {
      tensionPhrase = '« Je vois que ça te fait réagir fort. Je ne remets pas en cause ton engagement, je veux juste qu\'on règle ce point calmement. »';
    } else if (/\b(pleur|triste|demotiv|decourag|effondr|blesse)/.test(nFear)) {
      tensionPhrase = '« Je sais que ce n\'est pas facile à entendre. Prends un instant, on va regarder ensemble comment je peux t\'appuyer sur la suite. »';
    } else if (/\b(refus|non|contest|pas\s+d'accord|blocage|nie)/.test(nFear)) {
      tensionPhrase = '« Je comprends ton point de vue, et en même temps le cadre reste celui-là. Qu\'est-ce qui te permettrait d\'avancer dans ces conditions ? »';
    } else if (/\b(silence|ferme|dit\s+rien|esquive)/.test(nFear)) {
      tensionPhrase = '« Prends le temps de réagir. Qu\'est-ce qui te vient en premier quand je te pose ça ? »';
    } else {
      tensionPhrase = '« Je préfère qu\'on se dise les choses franchement maintenant, sans tension inutile, pour trouver une suite qui tienne. »';
    }

    const point1 = /\b(retard|erreur|baisse|comportement|conflit|recadr)/.test(nWho)
      ? `Les faits précis et récents concernant ${lowerFirst(sujet)}, sans jugement.`
      : `Le contexte clair de ${lowerFirst(sujet)} et pourquoi on en parle aujourd'hui.`;
    const point2 = `Le résultat attendu : ${lowerFirst(goalRaw)}, avec une première étape réaliste.`;

    const openPrefix = interp ? `${interp}, ` : '';
    const openPhrase = `« ${openPrefix}j'ai besoin qu'on prenne quelques minutes pour parler franchement de ${lowerFirst(sujet)} et avancer sur la suite. »`;
    const closePhrase = '« On se met d\'accord sur ce premier pas, et on refait un point court dans une semaine pour voir comment ça avance ? »';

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

  // ---- 3. Mise en situation : le collaborateur simulé (réactif au contenu, jamais répétitif) ----
  function replyRolePlay(messages) {
    const sys = messages[0] ? messages[0].content : '';
    const mType = sys.match(/Type d'entretien : ([^.\n]+)/);
    const mCtx = sys.match(/Contexte donné par le manager : ([^\n]+)/);
    const type = mType ? mType[1].trim() : 'Autre situation';
    const ctx = mCtx ? mCtx[1].trim() : '';

    const history = messages.slice(1);
    const prevBot = history.filter((m) => m.role === 'assistant').map((m) => m.content);
    const userTurns = history.filter((m) => m.role === 'user');
    const last = userTurns.length ? userTurns[userTurns.length - 1].content : '';
    const turn = userTurns.length;
    const nLast = norm(last);

    if (/^(stop|arrete|j'arrete)\b/.test(nLast) || detectDistress(last)) {
      return 'On met la mise en situation sur pause. Prends le temps dont tu as besoin, on peut en parler tranquillement ou reprendre plus tard.';
    }

    const vous = /\b(vous|votre|vos)\b/.test(nLast) && !/\b(tu|te|t'|ton|ta|tes|toi)\b/.test(nLast);
    const v = (tuForm, vousForm) => (vous ? vousForm : tuForm);

    const harsh = /\b(toujours|jamais|tout\s+le\s+monde|inacceptable|nul|faute|incompetent|tu\s+dois|vous\s+devez|sanction|avertissement|n'importe\s+quoi|marre)/.test(nLast);
    const openQ = /\?/.test(last) && /\b(comment|qu'est-ce|qu'en|ton\s+avis|votre\s+avis|point\s+de\s+vue|vois|voyez|penses|pensez|besoin|proposes|proposez|expliques|expliquez|bloque|aide)/.test(nLast);
    const asksNext = /\b(propose|ensemble|point|semaine|demain|vendredi|lundi|accord|solution|etape|essaie|tester|regle|calendrier|suivi)/.test(nLast);
    const mentionsLoad = /\b(charge|temps|priorit|deborde|dossier|aide|appui|moyens|organisation|reunion)/.test(nLast);
    const mentionsTeam = /\b(equipe|collegue|client|impact|collectif|retard|delai)/.test(nLast);
    const tooLong = last.length > 260 && !openQ;
    const nType = norm(type + ' ' + ctx);

    if (harsh) {
      return pickFresh([
        `Attends, c'est un peu dur de dire ça comme ça. ${v('Tu ne vois', 'Vous ne voyez')} que ce qui ne va pas, alors que je fais tout pour tenir la charge depuis des semaines.`,
        `Là, j'ai vraiment l'impression qu'on me tombe dessus sans écouter ce que je vis sur le terrain. C'est exagéré de généraliser comme ça.`,
        `Si on part sur des reproches comme ça, je ne vois pas comment on va avancer. Je ne fais pas exprès de mettre qui que ce soit en difficulté.`,
      ], prevBot, last + turn);
    }

    if (tooLong) {
      return pickFresh([
        `Ça fait beaucoup de choses d'un coup, j'ai un peu de mal à suivre. Concrètement, qu'est-ce que ${v('tu attends', 'vous attendez')} de moi en priorité ?`,
        `Je préfère qu'on prenne un point à la fois : quel est le sujet principal que ${v('tu veux', 'vous voulez')} régler aujourd'hui ?`,
      ], prevBot, last + turn);
    }

    // Tour 1 : résistance modérée adaptée au scénario
    if (turn === 1) {
      if (nType.includes('recadrage') || nType.includes('retard')) {
        return 'Je sais que ça a dérapé quelques fois récemment, mais j\'ai aussi eu des imprévus et beaucoup de dossiers urgents. Je ne pensais pas que ça posait autant de problème.';
      }
      if (nType.includes('refus') || nType.includes('augmentation') || nType.includes('demande')) {
        return 'Franchement, je suis déçu. Je m\'investis à fond depuis des mois, et j\'avais l\'impression que ma demande était logique.';
      }
      if (nType.includes('changement') || nType.includes('portefeuille') || nType.includes('reorganisation')) {
        return 'Ça tombe un peu vite, quand même. On vient à peine de trouver notre rythme et on nous demande encore de tout réorganiser.';
      }
      if (nType.includes('conflit') || nType.includes('collegue')) {
        return 'Honnêtement, j\'ai essayé de faire avec, mais c\'est compliqué de travailler sereinement quand on n\'a pas les mêmes infos ni les mêmes règles.';
      }
      if (nType.includes('feedback') || nType.includes('baisse') || nType.includes('resultat')) {
        return 'Je suis un peu surpris. Je passe mes journées sur les dossiers, j\'avais l\'impression de faire au mieux avec les moyens qu\'on a.';
      }
      return `D'accord, je ${v('t\'écoute', 'vous écoute')}, même si j'avoue que je ne m'attendais pas forcément à en parler comme ça aujourd'hui.`;
    }

    // Tours 2+ : rebondir directement sur le contenu de la réplique du manager (zéro boucle)
    const pool = [];
    if (mentionsLoad) {
      pool.push(`Justement, ce qui me bloque le plus en ce moment, c'est que tout arrive en même temps comme prioritaire. Si on trie ensemble ce qui passe en premier, je m'en sortirai mieux.`);
      pool.push(`Sur l'organisation, je veux bien ajuster, à condition qu'on voie ensemble ce qui peut être décalé quand une urgence tombe.`);
    }
    if (mentionsTeam) {
      pool.push(`Dit comme ça, je comprends mieux l'impact pour le reste de l'équipe. Ce n'était pas mon intention de mettre les autres en difficulté.`);
      pool.push(`Je vois le souci côté équipe et clients. Ce qui m'aiderait, c'est qu'on se prévienne plus tôt dès qu'un point glisse.`);
    }
    if (asksNext) {
      pool.push(`D'accord, ça me paraît jouable si on commence par ça. On peut tester dès cette semaine et faire un point rapide pour voir si ça tient.`);
      pool.push(`OK, je prends cet engagement. Si on refait un point court dans quelques jours, je pourrai ${v('te', 'vous')} dire ce qui fonctionne vraiment.`);
      pool.push(`Marché conclu sur ce premier pas. J'apprécie qu'on pose un cadre clair plutôt que de rester dans le flou.`);
    }
    if (openQ) {
      if (nType.includes('refus')) {
        pool.push(`Ce qui m'aiderait surtout, c'est de savoir quels résultats précis ${v('tu attends', 'vous attendez')} de moi pour qu'on puisse rouvrir le sujet au prochain bilan.`);
      } else if (nType.includes('changement')) {
        pool.push(`Ce qui m'inquiète le plus, c'est la période de transition avec les dossiers en cours. Est-ce qu'on peut avoir une semaine de tuilage clair ?`);
      } else if (nType.includes('conflit')) {
        pool.push(`En fait, ce qui me pèse, c'est de découvrir les changements au dernier moment. Si on se dit clairement qui fait quoi, je veux bien repartir à plat.`);
      } else {
        pool.push(`Honnêtement, j'ai surtout eu du mal à dire quand j'étais coincé. Si je ${v('te', 'vous')} préviens dès qu'un sujet bloque, ça évitera que ça traîne.`);
      }
    }
    if (!pool.length) {
      pool.push(`Je vois bien où ${v('tu veux', 'vous voulez')} en venir, mais concrètement qu'est-ce qui change dès cette semaine pour moi ?`);
      pool.push(`D'accord, j'entends le message. ${v('Tu peux', 'Vous pouvez')} me préciser ce que ${v('tu attends', 'vous attendez')} exactement pour la suite ?`);
      pool.push(`Je veux bien faire un effort là-dessus, à condition qu'on soit clairs tous les deux sur le rythme et les priorités.`);
    }

    return pickFresh(pool, prevBot, last + turn);
  }

  // ---- 4. Débrief de coach après Mise en situation ----
  function replyDebrief(promptText) {
    const mType = promptText.match(/entretien de type « ([^»]+) »/);
    const mCtx = promptText.match(/Contexte : ([^\n]+)/);
    const type = mType ? mType[1].trim() : 'entretien';
    const ctx = mCtx ? mCtx[1].trim() : '';

    const managerLines = [];
    for (const line of promptText.split('\n')) {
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
