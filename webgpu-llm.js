// Moteur optionnel de LLM embarqué dans le navigateur via WebGPU (WebLLM).
// - Aucun appel réseau au chargement de la page.
// - Activé uniquement sur action explicite du manager (ou rechargé depuis le cache local
//   si déjà téléchargé).
// - Une entreprise peut auto-héberger le module et les poids en définissant
//   window.POCKAMI_WEBGPU = { moduleUrl, modelId, sizeLabel, appConfig }.
(function (root) {
  'use strict';

  const STORAGE_KEY = 'pk-webgpu-v1';
  const DEFAULTS = {
    modelId: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    sizeLabel: 'environ 950 Mo',
    moduleUrl: 'https://esm.run/@mlc-ai/web-llm@0.2.79',
    minBufferBytes: 256 * 1024 * 1024,
    minDeviceMemoryGb: 3,
    maxTokens: 420,
    temperature: 0.6,
  };

  let engine = null;
  let loadingPromise = null;
  let lastSupport = null;

  function config() {
    const custom = (root && root.POCKAMI_WEBGPU) || {};
    return { ...DEFAULTS, ...custom };
  }

  function readState() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeState(state) {
    try {
      if (!root.localStorage) return;
      if (!state) root.localStorage.removeItem(STORAGE_KEY);
      else root.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function isEnabled() {
    const s = readState();
    return !!(s && s.enabled && s.modelId === config().modelId);
  }

  function isReady() {
    return !!engine;
  }

  async function checkSupport() {
    const cfg = config();
    if (typeof navigator === 'undefined' || !navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
      lastSupport = { supported: false, reason: 'WebGPU indisponible sur ce navigateur.', modelId: cfg.modelId, sizeLabel: cfg.sizeLabel };
      return lastSupport;
    }
    if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory < cfg.minDeviceMemoryGb) {
      lastSupport = { supported: false, reason: 'Mémoire de l\'appareil trop juste pour un modèle embarqué.', modelId: cfg.modelId, sizeLabel: cfg.sizeLabel };
      return lastSupport;
    }
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) {
        lastSupport = { supported: false, reason: 'Aucun processeur graphique WebGPU disponible.', modelId: cfg.modelId, sizeLabel: cfg.sizeLabel };
        return lastSupport;
      }
      if (adapter.limits && typeof adapter.limits.maxBufferSize === 'number' && adapter.limits.maxBufferSize < cfg.minBufferBytes) {
        lastSupport = { supported: false, reason: 'Mémoire graphique insuffisante sur cet appareil.', modelId: cfg.modelId, sizeLabel: cfg.sizeLabel };
        return lastSupport;
      }
      lastSupport = { supported: true, reason: '', modelId: cfg.modelId, sizeLabel: cfg.sizeLabel };
      return lastSupport;
    } catch (e) {
      lastSupport = { supported: false, reason: 'WebGPU refusé par le navigateur.', modelId: cfg.modelId, sizeLabel: cfg.sizeLabel };
      return lastSupport;
    }
  }

  // Condense les consignes coach pour rester dans une fenêtre confortable sur un modèle 1,5B mobile,
  // tout en préservant le prénom, l'humeur, le ton, la sécurité (3114/15/112) et les marqueurs.
  function compactSystem(raw) {
    if (raw.length <= 3600) return raw;
    const mName = raw.match(/Le manager s'appelle [^\n]+/);
    const mMood = raw.match(/HUMEUR DU JOUR indiquée par le manager : [^\n]+/);
    const mArticles = raw.match(/(?:- [\w-]+ \| [^\n]+\n?)+/);
    return [
      'Tu es Pockami, un coach de poche (IA, pas un coach humain) pour managers.',
      'Style : français, tutoiement, sobre, chaleureux, phrases courtes (3 à 5 phrases). Aucun emoji, aucun gras ni markdown, pas de formules robotiques.',
      'Ordre : 1) reformule brièvement la situation, pose une seule question si besoin ; 2) propose une méthode (DESC, GROW, assertivité ou cercle d\'influence) avec une phrase concrète ; 3) invite à une action datée.',
      'Sécurité : si vraie détresse, mentionne avec douceur le 3114 (gratuit, 24h/24) et en urgence le 15 ou le 112. Ne propose jamais le test de Gordon ni de diagnostic psychologique.',
      'Marqueurs en dernière ligne uniquement quand pertinent : [[ENGAGEMENT: action courte || échéance]] dès qu\'une action est décidée ; [[LIRE: identifiant]] à partir du 2e échange parmi :',
      mArticles ? mArticles[0].trim() : '',
      mName ? mName[0] : '',
      mMood ? mMood[0] : '',
    ].filter(Boolean).join('\n');
  }

  function toChatMessages(prompt) {
    if (typeof prompt === 'string') {
      return [
        { role: 'system', content: 'Tu es Pockami, coach de poche IA pour managers. Réponds en français, sobrement, en tutoyant, sans emoji ni markdown.' },
        { role: 'user', content: prompt },
      ];
    }
    if (!Array.isArray(prompt) || !prompt.length) return [];
    const first = prompt[0] && typeof prompt[0].content === 'string' ? prompt[0].content : '';
    const hasSystemPrompt = first.includes('Tu es Pockami') || first.includes('Tu joues le rôle du COLLABORATEUR');
    const out = [];
    const start = hasSystemPrompt ? 1 : 0;
    if (hasSystemPrompt) {
      out.push({ role: 'system', content: first.includes('Tu es Pockami') ? compactSystem(first) : first });
    }
    // Garde les 8 derniers tours pour la fluidité sur téléphone.
    const recent = prompt.slice(start).slice(-8);
    for (const m of recent) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string' || !m.content.trim()) continue;
      const last = out[out.length - 1];
      if (last && last.role === m.role && last.role !== 'system') last.content += '\n\n' + m.content;
      else out.push({ role: m.role, content: m.content });
    }
    return out;
  }

  async function importRuntime(cfg) {
    if (typeof cfg.loader === 'function') return cfg.loader();
    // Import dynamique uniquement déclenché sur action explicite ou restauration d'un modèle déjà activé.
    return new Function('u', 'return import(u)')(cfg.moduleUrl);
  }

  async function load(onProgress) {
    if (engine) return engine;
    if (loadingPromise) return loadingPromise;

    const cfg = config();
    const support = lastSupport || (await checkSupport());
    if (!support.supported) {
      const err = new Error(support.reason || 'WebGPU indisponible');
      err.code = 'webgpu_unsupported';
      throw err;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !isEnabled()) {
      const err = new Error('Connecte-toi en Wi-Fi une première fois pour télécharger le modèle.');
      err.code = 'offline_download';
      throw err;
    }

    loadingPromise = (async () => {
      try {
        const webllm = await importRuntime(cfg);
        const opts = {
          initProgressCallback: (report) => {
            if (typeof onProgress === 'function') {
              const pct = typeof report.progress === 'number' ? Math.round(report.progress * 100) : null;
              onProgress({ progress: pct, text: report.text || '' });
            }
          },
        };
        if (cfg.appConfig) {
          opts.appConfig = { ...cfg.appConfig, useIndexedDBCache: true };
        } else if (webllm.prebuiltAppConfig) {
          opts.appConfig = { ...webllm.prebuiltAppConfig, useIndexedDBCache: true };
        }
        engine = await webllm.CreateMLCEngine(cfg.modelId, opts);
        writeState({ enabled: true, modelId: cfg.modelId, savedAt: new Date().toISOString() });
        return engine;
      } finally {
        loadingPromise = null;
      }
    })();

    return loadingPromise;
  }

  async function generate(prompt, opts) {
    if (!engine) {
      if (!isEnabled()) {
        const err = new Error('IA embarquée non activée');
        err.code = 'webgpu_disabled';
        throw err;
      }
      await load();
    }
    const cfg = config();
    const messages = toChatMessages(prompt);
    const stream = await engine.chat.completions.create({
      messages,
      stream: true,
      temperature: cfg.temperature,
      max_tokens: cfg.maxTokens,
    });
    let full = '';
    for await (const chunk of stream) {
      const delta = chunk && chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
      if (delta) {
        full += delta;
        if (opts && typeof opts.onText === 'function') opts.onText({ text: full });
      }
    }
    return { text: full.trim() };
  }

  async function unload() {
    if (engine && typeof engine.unload === 'function') {
      try { await engine.unload(); } catch (e) {}
    }
    engine = null;
  }

  async function clearCache() {
    await unload();
    writeState(null);
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => /webllm|mlc/i.test(k)).map((k) => caches.delete(k)));
      }
    } catch (e) {}
    try {
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        const dbs = await indexedDB.databases();
        dbs.filter((d) => d.name && /webllm|mlc/i.test(d.name)).forEach((d) => { try { indexedDB.deleteDatabase(d.name); } catch (e) {} });
      }
    } catch (e) {}
  }

  const api = {
    checkSupport,
    isEnabled,
    isReady,
    load,
    generate,
    unload,
    clearCache,
    config,
    compactSystem,
    toChatMessages,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PockamiWebGPU = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
