/* Navigation permanente de l'application Écurie Initial.
 * Base calculée à partir de l'URL de ce fichier : compatible avec GitHub Pages et le domaine personnalisé.
 * Masquée si la page est intégrée en iframe au site public.
 */
(function () {
  "use strict";
  if (window.self !== window.top || document.getElementById("ei-app-nav")) return;
  const script = document.currentScript;
  if (!script) return;
  const applicationBase = new URL("./", script.src);
  const audienceScript=document.createElement("script");audienceScript.src=new URL("audience.js?v=20261206a",applicationBase).href;document.head.append(audienceScript);
  // Une notification ouvre souvent directement une fiche, hors du périmètre
  // du worker. Vérifier aussi sa mise à jour depuis ces rubriques et au retour
  // de veille, sans recharger la page ni redemander une autorisation Push.
  if ("serviceWorker" in navigator) {
    let updatingPushWorker = false, lastPushWorkerCheck = 0, pushDeviceChanged = false;
    const workerVersion = registration => new Promise(resolve => {
      if (!registration.active || typeof MessageChannel !== "function") return resolve(null);
      const channel = new MessageChannel();
      const finish = version => { clearTimeout(timer); channel.port1.close(); channel.port2.close(); resolve(version); };
      const timer = setTimeout(() => finish(null), 800);
      channel.port1.onmessage = event => finish(event.data?.version || null);
      try { registration.active.postMessage({type:"ei-push-worker-info"}, [channel.port2]); }
      catch (_) { finish(null); }
    });
    const recordPushDevice = async registration => {
      try {
        // La remontée des accusés fonctionne même sans jeton local d'inscription
        // (et sur iPhone/iPad sans Background Sync).
        registration.active?.postMessage({type:"ei-push-flush"});
        const token = localStorage.getItem("ei-push-device-token-v1");
        if (!token) return;
        const subscription = await registration.pushManager.getSubscription();
        if (!subscription) return;
        const version = await workerVersion(registration);
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000);
        try {
          await fetch("https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/notifications", {
            method:"POST", headers:{"Content-Type":"application/json",apikey:"sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3"},
            body:JSON.stringify({action:"heartbeat",deviceToken:token,endpoint:subscription.endpoint,
              clientInfo:{workerVersion:version,permission:typeof Notification!=="undefined"?Notification.permission:"unknown",
                standalone:!!(window.matchMedia?.("(display-mode: standalone)")?.matches||navigator.standalone===true)}}),
            cache:"no-store",signal:controller.signal
          });
        } finally { clearTimeout(timer); }
      } catch (_) { /* Aucune modification des préférences ou de l'inscription. */ }
    };
    const updatePushWorker = async () => {
      if (document.hidden || updatingPushWorker || Date.now() - lastPushWorkerCheck < 60000) return;
      updatingPushWorker = true;
      try {
        const existing = await navigator.serviceWorker.getRegistration(applicationBase.href);
        if (!existing && !location.pathname.startsWith(applicationBase.pathname)) return;
        const registration = await navigator.serviceWorker.register(new URL("sw.js", applicationBase).href, {
          scope: applicationBase.href, updateViaCache: "none"
        });
        try {
          await registration.update();
          const worker = registration.installing || registration.waiting;
          if (worker && !["activated","redundant"].includes(worker.state)) await new Promise(resolve => {
            const done = () => { clearTimeout(timer); worker.removeEventListener("statechange", check); resolve(); };
            const check = () => { if (["activated","redundant"].includes(worker.state)) done(); };
            const timer = setTimeout(done, 4000);
            worker.addEventListener("statechange", check);
            check();
          });
        } finally { await recordPushDevice(registration); }
        lastPushWorkerCheck = Date.now();
      } catch (_) { /* La prochaine ouverture réessaiera si le réseau est indisponible. */ }
      finally {
        updatingPushWorker = false;
        if(pushDeviceChanged){pushDeviceChanged=false;lastPushWorkerCheck=0;updatePushWorker();}
      }
    };
    document.addEventListener("visibilitychange", updatePushWorker);
    window.addEventListener("pageshow", updatePushWorker);
    window.addEventListener("online", updatePushWorker);
    window.addEventListener("ei-push-device-changed", () => {
      lastPushWorkerCheck=0;
      if(updatingPushWorker)pushDeviceChanged=true;
      else updatePushWorker();
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      lastPushWorkerCheck=0;
      if(updatingPushWorker)pushDeviceChanged=true;
      else updatePushWorker();
    });
    // Une page laissée ouverte reçoit aussi les mises à jour, sans réinstallation.
    setInterval(updatePushWorker,300000);
    updatePushWorker();
  }
  // En-tête Écurie Initial partagé par toutes les rubriques et fiches.
  const headerScript = document.createElement("script");
  headerScript.src = new URL("header.js?v=20261225avent", applicationBase).href;
  document.body.appendChild(headerScript);
  const siteBase = new URL("../", applicationBase);
  const currentPath = window.location.pathname;
  const chevauxBase = new URL("chevaux/", siteBase);
  const coursesBase = new URL("engagements/", siteBase);
  const podiumsBase = new URL("palmares/", siteBase);
  const associesBase = new URL("?espace=associes", applicationBase);
  const contactBase = new URL("contact/", applicationBase);
  const teamBase = new URL("team-initial/", applicationBase);
  const devenirBase = new URL("devenir-associe/", applicationBase);
  const notificationsBase = new URL("notifications/", applicationBase);
  const isContact = currentPath.startsWith(contactBase.pathname) || currentPath.startsWith(devenirBase.pathname) || currentPath.startsWith(teamBase.pathname);
  const historyPath = new URL("notre-histoire/", applicationBase).pathname;
  const isPublicHistory = currentPath === historyPath || currentPath === historyPath + "index.html";
  const onPrivate = currentPath.startsWith(applicationBase.pathname) &&
    (currentPath !== applicationBase.pathname || new URLSearchParams(location.search).get("espace") === "associes") &&
    !isContact && !isPublicHistory && !currentPath.startsWith(notificationsBase.pathname) && !currentPath.startsWith(new URL("actualites/",applicationBase).pathname);

  const installed = !!(window.matchMedia?.("(display-mode: standalone)")?.matches || navigator.standalone === true);
  const beforeOpening = Date.now() < Date.parse("2026-11-30T23:00:00Z");
  const isAppHome = currentPath === applicationBase.pathname || currentPath === applicationBase.pathname + "index.html";
  const connexionPath = new URL("connexion/", applicationBase).pathname;
  const isConnexion = currentPath === connexionPath || currentPath === connexionPath + "index.html";
  const actualitesPath = new URL("actualites/", applicationBase).pathname;
  const isPublicNews = currentPath === actualitesPath || currentPath === actualitesPath + "index.html";

  // Une notification peut ouvrir directement Mes chevaux, Notifications ou Actualités.
  // Ces entrées dans l'application étaient absentes des statistiques de l'accueil.
  // Limiter ce suivi aux chemins /application/ et aux comptes autorisés ;
  // les pages publiques Chevaux, Résultats, Contact et Connexion sont exclues.
  const isDeepAppPage = currentPath.startsWith(applicationBase.pathname)
    && !isAppHome && !isConnexion && !isContact && !isPublicHistory
    && !currentPath.startsWith(new URL("inscription/", applicationBase).pathname);
  if (isDeepAppPage) {
    let deepOpeningInFlight = false;
    const trackAppDeepLink = async () => {
      if (document.hidden || deepOpeningInFlight) return;
      deepOpeningInFlight = true;
      try {
        const { createClient } = await import("/application/supabase-client.js");
        const db = createClient(
          "https://yeecwaaizmvrhwobukfa.supabase.co",
          "sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3"
        );
        const { data: { session }, error: sessionError } = await db.auth.getSession();
        if (sessionError || !session?.user?.id) return;
        const { data: access, error: accessError } = await db.rpc("ei_etat_lancement");
        if (accessError || access?.autorise !== true) return;
        const key = "ei-derniere-ouverture-" + session.user.id;
        const now = Date.now();
        let last = 0;
        try {
          const value = Number(localStorage.getItem(key));
          if (Number.isFinite(value) && value <= now && value > 0) last = value;
        } catch (_) { /* Le verrou Supabase reste la protection principale. */ }
        if (now - last < 5 * 60 * 1000) return;
        const { error } = await db.from("ei_ouvertures_application")
          .insert({ user_id: session.user.id });
        if (error) throw error;
        try { localStorage.setItem(key, String(Date.now())); } catch (_) {}
      } catch (error) {
        console.info("Suivi des ouvertures directes indisponible", error?.message || error);
      } finally {
        deepOpeningInFlight = false;
      }
    };
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) trackAppDeepLink();
    });
    window.addEventListener("pageshow", trackAppDeepLink);
    window.addEventListener("online", trackAppDeepLink);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", trackAppDeepLink, { once: true });
    } else {
      trackAppDeepLink();
    }
  }


  // Mesure facultative du temps visible, sans historique de navigation.
  if ((isAppHome || isDeepAppPage) && !currentPath.startsWith(new URL("administration/", applicationBase).pathname)) {
    (async () => {
      const { createClient } = await import("/application/supabase-client.js");
      const api = "https://yeecwaaizmvrhwobukfa.supabase.co", key = "sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3";
      const db = createClient(api,key);
      let userId=null,token=null,consentKey=null,sessionKey=null,segment=null,sessionId=null,lastTick=0,elapsed=0,timer=null,ui=null,consentDialog=null,promptShown=false,generation=0;
      const choice=()=>{try{return consentKey?localStorage.getItem(consentKey):null}catch(_){return null}};
      const uuid=()=>crypto.randomUUID();
      const write=(seconds,seg,sid)=>{
        if(!token||!seg||!sid||seconds<1)return;
        // Requête idempotente et compatible avec la fermeture de page.
        fetch(api+"/rest/v1/rpc/ei_record_usage",{method:"POST",keepalive:true,cache:"no-store",
          headers:{"Content-Type":"application/json",apikey:key,Authorization:"Bearer "+token},
          body:JSON.stringify({p_session:sid,p_segment:seg,p_seconds:Math.min(43200,seconds)})
        }).catch(()=>{});
      };
      const tick=(ending=false)=>{
        if(!segment)return;
        if(!ending&&document.hidden)return;
        const now=performance.now();
        elapsed+=Math.max(0,Math.min(20000,now-lastTick));
        lastTick=now;
        if(choice()==="yes")write(Math.floor(elapsed/1000),segment,sessionId);
        try{sessionStorage.setItem(sessionKey,JSON.stringify({id:sessionId,at:Date.now()}))}catch(_){}
      };
      const stop=(flush=true)=>{
        if(timer!==null)clearInterval(timer);timer=null;
        if(segment&&flush)tick(true);
        segment=null;sessionId=null;elapsed=0;lastTick=0;
      };
      const start=()=>{
        if(segment||document.hidden||choice()!=="yes"||!token||!userId)return;
        if(!crypto.randomUUID)return;
        let prior=null;try{prior=JSON.parse(sessionStorage.getItem(sessionKey)||"null")}catch(_){}
        const age=prior?Date.now()-prior.at:Infinity;
        sessionId=prior&&age>=0&&age<90000&&/^[0-9a-f-]{36}$/i.test(prior.id)?prior.id:uuid();
        segment=uuid();lastTick=performance.now();elapsed=0;
        timer=setInterval(()=>tick(),15000);
      };
      const sync=()=>{if(document.hidden||choice()!=="yes")stop(choice()==="yes");else start()};
      const usageInfo="Avec votre accord, Écurie Initial mesure le temps où l’application est visible, associé à votre compte, pour améliorer le service. Seuls les administrateurs voient les statistiques individuelles. Aucune page consultée ni contenu n’est enregistré. Conservation : 90 jours. Le refus n’affecte ni votre accès ni vos notifications. Vous pouvez retirer votre accord à tout moment via le lien Confidentialité en bas de l’accueil.";
      function closeConsentDialog(){
        if(!consentDialog)return;
        if(consentDialog.open)consentDialog.close();
        consentDialog.remove();consentDialog=null;
      }
      function setChoice(value){
        try{localStorage.setItem(consentKey,value)}catch(_){return false}
        sync();closeConsentDialog();renderChoice();
        return true;
      }
      function maybePrompt(){
        if(!isAppHome||!userId||choice()!==null||promptShown||document.hidden)return;
        const dialog=document.createElement("dialog");
        if(typeof dialog.showModal!=="function")return;
        dialog.id="ei-usage-dialog";
        dialog.setAttribute("aria-labelledby","ei-usage-dialog-title");
        dialog.setAttribute("aria-describedby","ei-usage-dialog-info");
        dialog.style.cssText="box-sizing:border-box;width:min(420px,calc(100% - 32px));max-height:85dvh;overflow:auto;padding:20px;border:1px solid #d5d1cc;border-radius:16px;background:#fff;color:#242424;box-shadow:0 12px 48px #0005;font:15px/1.5 Arial,sans-serif";
        if(!document.getElementById("ei-usage-dialog-style")){
          const css=document.createElement("style");css.id="ei-usage-dialog-style";
          css.textContent="#ei-usage-dialog::backdrop{background:rgba(0,0,0,.42)} #ei-usage-dialog button:focus-visible{outline:2px solid #f47721;outline-offset:3px}";
          document.head.appendChild(css);
        }
        const title=document.createElement("h2");title.id="ei-usage-dialog-title";title.textContent="🔒 Confidentialité";title.style.cssText="font-size:20px;margin:0 0 10px";dialog.append(title);
        const question=document.createElement("p");question.textContent="Acceptez-vous que l’Écurie Initial mesure votre temps d’utilisation de l’application afin d’améliorer ses services ?";question.style.cssText="font-weight:600;margin:0 0 8px";dialog.append(question);
        const info=document.createElement("p");info.id="ei-usage-dialog-info";info.textContent=usageInfo;info.style.cssText="font-size:13px;margin:0 0 14px";dialog.append(info);
        const actions=document.createElement("div");actions.style.cssText="display:flex;gap:10px";
        const status=document.createElement("p");status.setAttribute("role","status");status.style.cssText="font-size:13px;margin:0";
        for(const [value,label] of [["no","Refuser"],["yes","Autoriser"]]){
          const button=document.createElement("button");button.type="button";button.textContent=label;
          button.style.cssText="flex:1;min-width:0;min-height:44px;padding:10px 8px;border:1px solid #b5b0aa;border-radius:9px;background:#fff;color:#242424;font:600 15px Arial,sans-serif;cursor:pointer";
          button.onclick=()=>{if(!setChoice(value))status.textContent="Impossible d’enregistrer votre choix sur cet appareil. Vous pouvez fermer cette fenêtre et réessayer depuis Confidentialité."};
          actions.append(button);
        }
        dialog.append(actions,status);
        // Une fermeture sans réponse ne vaut jamais acceptation ni refus.
        const later=document.createElement("button");later.type="button";later.textContent="Plus tard";later.style.cssText="display:block;margin:12px auto 0;border:0;background:transparent;color:#555;text-decoration:underline;font:13px Arial,sans-serif;padding:6px;cursor:pointer";
        later.onclick=()=>closeConsentDialog();dialog.append(later);
        dialog.addEventListener("cancel",e=>{e.preventDefault();closeConsentDialog()});
        document.body.appendChild(dialog);consentDialog=dialog;
        try{dialog.showModal();promptShown=true;if(ui)ui.open=false}catch(_){closeConsentDialog()}
      }
      function renderChoice(){
        if(!isAppHome||!userId)return;
        if(!ui){
          ui=document.createElement("details");ui.id="ei-usage-choice";
          ui.style.cssText="margin:16px auto 0;max-width:680px;padding:4px 0;font:13px/1.5 Arial,sans-serif;color:inherit";
          (document.querySelector("main")||document.body).appendChild(ui);
        }
        ui.replaceChildren();
        const current=choice();
        const summary=document.createElement("summary");summary.textContent=current===null?"Confidentialité · mesure d’utilisation (facultative)":"Confidentialité";summary.style.cssText="cursor:pointer;text-decoration:underline;text-underline-offset:2px;color:inherit;text-align:center;padding:6px 0";ui.append(summary);
        const info=document.createElement("p");info.textContent=usageInfo;ui.append(info);
        const state=document.createElement("p");state.textContent=current==="yes"?"Mesure autorisée sur cet appareil.":current==="no"?"Mesure désactivée sur cet appareil.":"Choisissez si vous souhaitez partager votre temps d’utilisation.";ui.append(state);
        for(const [value,label] of [["yes","Autoriser"],["no","Refuser / désactiver"]]){
          const b=document.createElement("button");b.type="button";b.textContent=label;b.disabled=current===value;
          b.style.cssText="margin:4px;padding:8px 10px;border:1px solid #999;border-radius:6px;background:#fff;color:#222";
          b.onclick=()=>{if(setChoice(value)){ui.open=false;ui.querySelector("summary")?.focus({preventScroll:true})}};ui.append(b);
        }
        if(current!==null)closeConsentDialog();
        ui.open=current===null&&!consentDialog?.open&&!promptShown;
        maybePrompt();
      }
      async function setSession(session){
        const epoch=++generation;
        if(!session?.user?.id){stop(false);userId=null;token=null;consentKey=null;sessionKey=null;ui?.remove();ui=null;closeConsentDialog();promptShown=false;return}
        if(userId===session.user.id){token=session.access_token;sync();return}
        stop(false);userId=null;token=null;ui?.remove();ui=null;closeConsentDialog();promptShown=false;
        const {data:access,error}=await db.rpc("ei_etat_lancement");
        if(epoch!==generation||error||access?.autorise!==true)return;
        userId=session.user.id;token=session.access_token;
        consentKey="ei-usage-consent-v1-"+userId;sessionKey="ei-usage-session-v1-"+userId;
        renderChoice();sync();
      }
      document.addEventListener("visibilitychange",()=>{sync();maybePrompt()});
      window.addEventListener("pagehide",()=>stop());
      window.addEventListener("pageshow",()=>{sync();maybePrompt()});
      window.addEventListener("storage",e=>{if(e.key===consentKey){sync();renderChoice()}});
      db.auth.onAuthStateChange((_event,session)=>setTimeout(()=>setSession(session).catch(()=>{}),0));
      const {data:{session}}=await db.auth.getSession();await setSession(session);
    })().catch(()=>{});
  }

  // Avant le lancement, chacun doit pouvoir ouvrir la connexion pour accepter
  // son invitation et définir son mot de passe, même depuis la PWA installée.
  // Les autres rubriques restent soumises au contrôle de préouverture.
  if (installed && beforeOpening && (isConnexion || isPublicNews || isPublicHistory)) return;

  // La fermeture s'applique à la PWA installée, pas aux pages du site public.
  async function canAccessInstalledApp() {
    try {
      const { createClient } = await import("/application/supabase-client.js");
      const db = createClient(
        "https://yeecwaaizmvrhwobukfa.supabase.co",
        "sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3"
      );
      const { data: { user }, error: authError } = await db.auth.getUser();
      if (authError || !user) return false;
      const { data: state, error } = await db.rpc("ei_etat_lancement");
      return !error && state?.autorise === true;
    } catch (_) {
      return false;
    }
  }

  function mountNavigation() {
  const tabs = [
    { label: "🏁 Résultats & Chevaux", href: chevauxBase.href, active: currentPath.startsWith(chevauxBase.pathname) },
    { label: "📅 Partants", href: coursesBase.href, active: currentPath.startsWith(coursesBase.pathname) },
    { label: "🏆 Podiums", href: podiumsBase.href, active: currentPath.startsWith(podiumsBase.pathname) },
    { label: "🔒 Associés", href: associesBase.href, active: onPrivate },
    { label: "✉️ Contact", href: contactBase.href, active: isContact }
  ];
  const css = document.createElement("style");
  css.id = "ei-app-nav-css";
  css.textContent = `
    body { padding-bottom: calc(86px + env(safe-area-inset-bottom, 0px)) !important; }
    #ei-app-nav {
      position: fixed; left: 0; right: 0; bottom: 0; z-index: 9999;
      display: flex; align-items: stretch; justify-content: space-around;
      padding: 5px 5px calc(5px + env(safe-area-inset-bottom, 0px));
      background: #171717; box-shadow: 0 -3px 15px rgba(0,0,0,.18);
      width: 100%; max-width: none; box-sizing: border-box;
      margin: 0 !important; /* Annule les marges génériques « nav » des pages, notamment en administration. */
    }
    #ei-app-nav a {
      display: flex; flex: 1 1 25%; min-width: 0; min-height: 48px;
      align-items: center; justify-content: center; text-align: center;
      padding: 7px 3px; margin: 0; border-radius: 8px;
      color: #fff !important; text-decoration: none !important;
      font: 500 11px/1.2 Arial,Helvetica,sans-serif !important;
      white-space: nowrap; letter-spacing: -.1px;
      touch-action: manipulation; -webkit-tap-highlight-color: rgba(244,119,33,.3);
    }
    #ei-app-nav a[aria-current="page"] { background: #37302b; color: #ffa568 !important; font-weight: 700 !important; }
    #ei-app-nav a:focus-visible { outline: 2px solid #f47721; outline-offset: -2px; }
    #ei-app-nav a:active { background: #4b362a; }
    @media (max-width: 759px) { #ei-app-nav a:first-child { white-space: normal; font-size: 10px !important; line-height: 1.15; padding-left: 1px; padding-right: 1px; } }
    @media (max-width: 370px) { #ei-app-nav a { font-size: 10px !important; letter-spacing: -.2px; padding-left: 0; padding-right: 0; } }
    @media (min-width: 760px) { #ei-app-nav { max-width: none; } #ei-app-nav a { font-size: 14px !important; } }
  `;
  // Native WebView already receives Android system-bar padding from MainActivity.
  // Do not add the browser safe-area a second time.
  if (/EcurieInitialNative\//.test(navigator.userAgent)) {
    css.textContent += `
      body { padding-bottom: 76px !important; }
      #ei-app-nav { top: auto !important; bottom: 0 !important; height: auto !important; min-height: 0 !important; max-height: 76px !important; padding: 5px !important; align-items: center !important; }
      #ei-app-nav a { box-sizing: border-box; height: 48px; min-height: 48px; max-height: 48px; }
    `;
  }
  document.head.appendChild(css);
  const nav = document.createElement("nav");
  nav.id = "ei-app-nav";
  nav.setAttribute("aria-label", "Navigation principale de l’application");
  for (const tab of tabs) {
    const link = document.createElement("a");
    link.href = tab.href;
    link.textContent = tab.label;
    if (tab.active) link.setAttribute("aria-current", "page");
    nav.appendChild(link);
  }

  document.body.appendChild(nav);
  }

  // Les pages Contact, Devenir associé et Team Initial sont publiques avant le lancement.
  // Le contrôle strict des pages privées reste inchangé.
  if (installed && beforeOpening && isContact) {
    mountNavigation();
    return;
  }

  if (installed && beforeOpening) {
    const gateCss = document.createElement("style");
    gateCss.textContent = "html.ei-checking-prelaunch body{visibility:hidden!important}";
    document.head.appendChild(gateCss);
    document.documentElement.classList.add("ei-checking-prelaunch");
    const reject = () => {
      if (!isAppHome) {
        window.location.replace(applicationBase.href);
      } else {
        document.body.classList.add("ei-prelaunch");
        document.documentElement.classList.remove("ei-checking-prelaunch");
      }
    };
    canAccessInstalledApp().then(allowed => {
      if (!allowed) return reject();
      document.documentElement.classList.remove("ei-checking-prelaunch");
      mountNavigation();
    }).catch(reject);
    return;
  }
  mountNavigation();
})();
