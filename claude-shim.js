// Hors de claude.ai, l'objet `claude` n'existe pas. Ce fichier le remplace dans la PWA :
// - Par défaut, Pockami tourne 100 % en local sur l'appareil, sans connexion :
//     1) passerelle native si empaqueté plus tard (window.__POCKAMI_NATIVE_SAMPLE__) ;
//     2) IA embarquée navigateur WebGPU (PockamiWebGPU) si le téléphone/PC la supporte et l'a activée ;
//     3) moteur de coaching local adaptatif JS (PockamiLocalCoach), 0 Mo, toujours prêt hors ligne.
// - Si un serveur configuré (/api/status -> ready: true) est joignable, le manager peut aussi
//   choisir le relais serveur (/api/sample), avec repli automatique en local si le réseau coupe.
// - Les fiches se téléchargent toujours localement via Blob (100 % hors ligne).
(function () {
  if (window.claude) return;

  const MODE_KEY = 'pk-engine-mode-v1'; // 'local' (défaut) | 'server'
  const BANNER_DISMISSED_KEY = 'pk-gpu-bar-dismissed';
  let serverReady = false;
  let lastEngine = 'local-coach';
  let webgpuSupport = null;
  let webgpuBusy = false;
  let webgpuNote = '';
  let panelUpdate = null;
  let bannerUpdate = null;

  function getMode() {
    try {
      const v = localStorage.getItem(MODE_KEY);
      return v === 'server' ? 'server' : 'local';
    } catch (e) {
      return 'local';
    }
  }

  function setMode(mode) {
    try { localStorage.setItem(MODE_KEY, mode === 'server' ? 'server' : 'local'); } catch (e) {}
    updateUI();
  }

  function updateUI() {
    if (panelUpdate) panelUpdate();
    if (bannerUpdate) bannerUpdate();
  }

  function isBannerDismissed() {
    try { return sessionStorage.getItem(BANNER_DISMISSED_KEY) === '1'; } catch (e) { return false; }
  }

  function dismissBanner() {
    try { sessionStorage.setItem(BANNER_DISMISSED_KEY, '1'); } catch (e) {}
    updateUI();
  }

  async function activateWebGPU() {
    const gpu = window.PockamiWebGPU;
    if (!gpu || webgpuBusy) return;
    webgpuBusy = true;
    webgpuNote = 'Préparation du modèle…';
    updateUI();
    try {
      await gpu.load((p) => {
        webgpuNote = typeof p.progress === 'number'
          ? `Téléchargement du modèle : ${p.progress} %`
          : 'Préparation du modèle…';
        updateUI();
      });
      setMode('local');
      webgpuNote = '';
    } catch (err) {
      webgpuNote = (err && err.code === 'offline_download')
        ? 'Connecte-toi en Wi-Fi une première fois pour télécharger le modèle. Le mode local répond déjà.'
        : 'IA embarquée indisponible sur cet appareil ; le mode local léger reste actif.';
    } finally {
      webgpuBusy = false;
      updateUI();
    }
  }

  async function callServer(prompt, opts) {
    const messages = typeof prompt === 'string' ? [{ role: 'user', content: prompt }] : prompt;
    let res;
    try {
      res = await fetch('api/sample', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      });
    } catch (e) {
      const err = new Error('pas de connexion');
      err.code = 'offline';
      throw err;
    }
    if (!res.ok) {
      let detail = 'service indisponible';
      try { detail = (await res.json()).error || detail; } catch (e) {}
      const err = new Error(detail);
      err.code = res.status === 429 ? 'rate_limited' : 'unavailable';
      throw err;
    }
    const data = await res.json();
    const text = String(data.text || '');
    if (opts && typeof opts.onText === 'function') opts.onText({ text });
    return { text };
  }

  async function callLocal(prompt, opts) {
    const gpu = window.PockamiWebGPU;
    if (gpu && gpu.isEnabled()) {
      try {
        const res = await gpu.generate(prompt, opts);
        if (res && res.text) {
          lastEngine = 'webgpu';
          updateUI();
          return res;
        }
      } catch (e) {
        // Repli immédiat et transparent sur le moteur local léger si WebGPU échoue ou sature la mémoire.
      }
    }
    const coach = window.PockamiLocalCoach;
    if (!coach || typeof coach.respond !== 'function') {
      const err = new Error('moteur local indisponible');
      err.code = 'unavailable';
      throw err;
    }
    const text = String(coach.respond(prompt) || '');
    lastEngine = 'local-coach';
    if (opts && typeof opts.onText === 'function') opts.onText({ text });
    return { text };
  }

  async function sample(prompt, opts) {
    if (typeof window.__POCKAMI_NATIVE_SAMPLE__ === 'function') {
      try {
        const res = await window.__POCKAMI_NATIVE_SAMPLE__(prompt, opts);
        if (res && res.text) {
          lastEngine = 'native';
          return res;
        }
      } catch (e) {}
    }

    if (getMode() === 'server' && navigator.onLine !== false) {
      try {
        const res = await callServer(prompt, opts);
        lastEngine = 'server';
        return res;
      } catch (err) {
        if (err && err.code === 'rate_limited') throw err;
      }
    }

    return callLocal(prompt, opts);
  }
  sample.offline = true;

  const downloads = {
    async save({ filename, data }) {
      const blob = new Blob([data], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'fiche-pockami.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    },
  };

  window.claude = {
    use: async (name) => (name === 'sample' ? sample : name === 'downloads' ? downloads : null),
  };

  window.__pockamiEngine = {
    get mode() { return getMode(); },
    setMode,
    get lastEngine() { return lastEngine; },
    get serverReady() { return serverReady; },
  };

  function injectStyles() {
    if (document.getElementById('pk-offline-css')) return;
    const st = document.createElement('style');
    st.id = 'pk-offline-css';
    st.textContent = [
      '.pk-offline-box{margin:16px 12px 0;padding:12px 16px;background:var(--alt);border-radius:var(--r-md);display:flex;flex-direction:column;gap:10px;}',
      '.pk-offline-k{font-size:.8125rem;font-weight:600;line-height:1.4;color:var(--muted);}',
      '.pk-offline-st{font-size:.875rem;line-height:1.45;color:var(--ink);}',
      '.pk-offline-note{font-size:.8125rem;line-height:1.45;color:var(--muted);}',
      '.pk-offline-btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;width:100%;padding:8px 14px;border-radius:var(--r-md);background:var(--surface);color:var(--ink);border:1px solid var(--line-strong);font-size:.9375rem;font-weight:600;line-height:1.25;text-align:center;white-space:normal;transition:background-color .12s var(--ease),border-color .12s var(--ease);}',
      '.pk-offline-btn:disabled{opacity:.55;}',
      '.pk-offline-btn.danger{color:var(--danger);}',
      '.pk-offline-modes{display:flex;flex-wrap:wrap;gap:8px;}',
      '.pk-offline-modes button{flex:1;min-width:108px;}',
    ].join('\n');
    document.head.appendChild(st);
  }

  // Bandeau discret au-dessus de la saisie sur les appareils compatibles WebGPU :
  // permet d'activer la vraie IA embarquée en un geste sans la chercher dans le menu.
  function mountChatBanner() {
    const form = document.getElementById('f');
    if (!form || document.getElementById('pkGpuBar')) return;

    const bar = document.createElement('div');
    bar.id = 'pkGpuBar';
    bar.className = 'rp-bar pk-gpu-bar';
    bar.hidden = true;

    const label = document.createElement('span');
    label.className = 'rp-bar-label';
    bar.appendChild(label);

    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.className = 'rp-bar-end';
    goBtn.addEventListener('click', activateWebGPU);
    bar.appendChild(goBtn);

    const laterBtn = document.createElement('button');
    laterBtn.type = 'button';
    laterBtn.className = 'rp-bar-quit';
    laterBtn.textContent = 'Plus tard';
    laterBtn.addEventListener('click', dismissBanner);
    bar.appendChild(laterBtn);

    form.parentNode.insertBefore(bar, form);

    function renderBanner() {
      const gpu = window.PockamiWebGPU;
      const supported = !!(webgpuSupport && webgpuSupport.supported);
      const ready = !!(gpu && gpu.isReady());
      const show = supported && !ready && getMode() === 'local' && (!isBannerDismissed() || webgpuBusy);
      bar.hidden = !show;
      if (!show) return;

      if (webgpuBusy) {
        label.textContent = webgpuNote || 'Préparation de l\'IA embarquée…';
        goBtn.hidden = true;
        laterBtn.hidden = true;
      } else {
        label.textContent = 'Mode local léger actif · Pour des réponses plus fluides, active l\'IA sur cet appareil.';
        goBtn.hidden = false;
        goBtn.textContent = `Activer (${webgpuSupport.sizeLabel})`;
        laterBtn.hidden = false;
      }
      if (typeof window.syncLayers === 'function') window.syncLayers();
    }

    bannerUpdate = renderBanner;
    renderBanner();
  }

  function mountDrawerPanel() {
    const section = document.querySelector('#drawer .drawer-section');
    if (!section || document.getElementById('pkOfflineBox')) return;
    injectStyles();

    const box = document.createElement('div');
    box.id = 'pkOfflineBox';
    box.className = 'pk-offline-box';

    const title = document.createElement('div');
    title.className = 'pk-offline-k';
    title.textContent = 'Mode hors connexion';
    box.appendChild(title);

    const status = document.createElement('div');
    status.className = 'pk-offline-st';
    box.appendChild(status);

    const modeRow = document.createElement('div');
    modeRow.className = 'pk-offline-modes';
    modeRow.hidden = true;
    const btnLocal = document.createElement('button');
    btnLocal.type = 'button';
    btnLocal.className = 'rp-chip';
    btnLocal.textContent = 'Sur l\'appareil';
    const btnServer = document.createElement('button');
    btnServer.type = 'button';
    btnServer.className = 'rp-chip';
    btnServer.textContent = 'Serveur';
    btnLocal.addEventListener('click', () => setMode('local'));
    btnServer.addEventListener('click', () => setMode('server'));
    modeRow.append(btnLocal, btnServer);
    box.appendChild(modeRow);

    const gpuBtn = document.createElement('button');
    gpuBtn.type = 'button';
    gpuBtn.className = 'pk-offline-btn';
    gpuBtn.hidden = true;
    gpuBtn.addEventListener('click', activateWebGPU);
    box.appendChild(gpuBtn);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'pk-offline-btn danger';
    clearBtn.textContent = 'Supprimer le modèle local';
    clearBtn.hidden = true;
    box.appendChild(clearBtn);

    const note = document.createElement('div');
    note.className = 'pk-offline-note';
    box.appendChild(note);

    const anchor = document.getElementById('avisBtn') || document.getElementById('logoutBtn');
    if (anchor) section.insertBefore(box, anchor);
    else section.appendChild(box);

    function render() {
      const gpu = window.PockamiWebGPU;
      const mode = getMode();
      const gpuEnabled = !!(gpu && gpu.isEnabled());
      const gpuReady = !!(gpu && gpu.isReady());

      modeRow.hidden = !serverReady;
      btnLocal.classList.toggle('on', mode === 'local');
      btnServer.classList.toggle('on', mode === 'server');
      btnLocal.setAttribute('aria-pressed', String(mode === 'local'));
      btnServer.setAttribute('aria-pressed', String(mode === 'server'));

      if (mode === 'server' && serverReady) {
        status.textContent = navigator.onLine === false
          ? 'Hors connexion : réponses sur cet appareil.'
          : 'Relais serveur actif (repli local si réseau coupé).';
      } else if (gpuEnabled && gpuReady) {
        status.textContent = 'IA embarquée prête sur cet appareil (WebGPU, sans connexion).';
      } else if (gpuEnabled) {
        status.textContent = 'IA embarquée en cours de préparation ; mode local actif en attendant.';
      } else {
        status.textContent = 'Réponses en mode guidé sur cet appareil, sans connexion.';
      }

      if (webgpuSupport && webgpuSupport.supported) {
        gpuBtn.hidden = false;
        gpuBtn.disabled = webgpuBusy;
        if (webgpuBusy) {
          gpuBtn.textContent = webgpuNote || 'Préparation de l\'IA embarquée…';
        } else if (gpuEnabled && gpuReady) {
          gpuBtn.textContent = 'IA embarquée active (WebGPU)';
          gpuBtn.disabled = true;
        } else if (gpuEnabled) {
          gpuBtn.textContent = 'Recharger l\'IA embarquée';
        } else {
          gpuBtn.textContent = `Activer l'IA embarquée (${webgpuSupport.sizeLabel})`;
        }
        clearBtn.hidden = !gpuEnabled || webgpuBusy;
        note.textContent = webgpuNote || (gpuEnabled
          ? 'Modèle gardé sur l\'appareil : tourne hors connexion sans rien envoyer.'
          : 'Recommandé pour des réponses plus naturelles : téléchargement unique en Wi-Fi, puis hors connexion.');
      } else {
        gpuBtn.hidden = true;
        clearBtn.hidden = true;
        note.textContent = 'Tout tourne localement en 0 Mo sur ce téléphone, même en mode avion.';
      }
    }

    clearBtn.addEventListener('click', async () => {
      const gpu = window.PockamiWebGPU;
      if (!gpu || webgpuBusy) return;
      webgpuBusy = true;
      webgpuNote = 'Suppression du modèle…';
      updateUI();
      await gpu.clearCache();
      webgpuSupport = await gpu.checkSupport();
      webgpuBusy = false;
      webgpuNote = 'Modèle supprimé. Le mode local léger reste actif.';
      updateUI();
    });

    panelUpdate = render;
    render();
  }

  async function initRuntime() {
    mountDrawerPanel();
    mountChatBanner();

    const gpu = window.PockamiWebGPU;
    if (gpu && typeof gpu.checkSupport === 'function') {
      webgpuSupport = await gpu.checkSupport();
      updateUI();
      if (webgpuSupport.supported && gpu.isEnabled()) {
        webgpuBusy = true;
        webgpuNote = 'Chargement du modèle local…';
        updateUI();
        gpu.load().then(() => {
          webgpuBusy = false;
          webgpuNote = '';
          updateUI();
        }).catch(() => {
          webgpuBusy = false;
          webgpuNote = '';
          updateUI();
        });
      }
    }

    if (navigator.onLine !== false) {
      try {
        const res = await fetch('api/status', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json();
          serverReady = !!(info && info.ready);
          updateUI();
        }
      } catch (e) {}
    }

    window.addEventListener('online', updateUI);
    window.addEventListener('offline', updateUI);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initRuntime);
  else initRuntime();
})();
