/* En-tête commun à toutes les rubriques Écurie Initial, hors iframe publique. */
(function(){
"use strict";
if(window.self!==window.top||document.getElementById("ei-unified-header"))return;
const script=document.currentScript;if(!script)return;
const root=new URL("./",script.src);
const style=document.createElement("style");style.id="ei-unified-header-css";
style.textContent=`
body.ei-unified-header-active > header:not(#ei-unified-header),
body.ei-unified-header-active[data-page] #app > header.top{display:none!important}
#ei-unified-header{display:block!important;box-sizing:border-box!important;position:relative!important;z-index:5!important;width:100%!important;max-width:none!important;margin:0!important;border:0!important;border-bottom:5px solid #f47721!important;border-radius:0!important;padding:16px clamp(12px,2vw,28px)!important;background:#fff!important;color:#171717!important;box-shadow:none!important;font-family:Arial,Helvetica,sans-serif!important}
#ei-unified-header *{box-sizing:border-box}
#ei-unified-header .ei-uh-inner{max-width:1420px;width:100%;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px}
#ei-unified-header .ei-uh-brand{display:flex;align-items:center;min-width:0;gap:clamp(10px,1.4vw,20px);flex-shrink:0;color:#171717!important;text-decoration:none!important}
#ei-unified-header .ei-uh-logo{display:block!important;flex:none;width:clamp(52px,6.4vw,88px)!important;height:clamp(52px,6.4vw,88px)!important;max-width:none!important;object-fit:contain!important;background:#fff!important;border:1px solid #f5e5d7!important;border-radius:16px!important;padding:3px!important}
#ei-unified-header .ei-uh-wordmark{display:block;color:#171717!important;font-weight:900!important;font-size:clamp(21px,2.65vw,40px)!important;line-height:1.1!important;letter-spacing:-.035em!important;white-space:nowrap!important;border-bottom:3px solid #f47721!important;padding:9px 0 11px!important}
#ei-unified-header .ei-uh-i{display:inline-block;position:relative;color:#f47721!important;font:inherit!important;font-size:1em!important;line-height:inherit!important;vertical-align:baseline!important}
#ei-unified-header .ei-uh-star{position:absolute;left:50%;top:auto!important;bottom:calc(100% - .11em);transform:translateX(-50%);display:block;line-height:1;font-size:.46em;color:#f47721;-webkit-text-stroke:.8px #171717;paint-order:stroke fill;text-shadow:0 0 .3px #171717;pointer-events:none}
#ei-unified-header .ei-uh-motto{display:block;margin:0!important;flex:0 1 auto;min-width:0;color:#171717!important;text-align:center!important;font-size:clamp(13px,1.6vw,25px)!important;font-weight:850!important;letter-spacing:0!important;line-height:1.25!important}
#ei-unified-header a.ei-uh-motto{text-decoration:none!important;border-radius:6px} 
#ei-unified-header a.ei-uh-motto:hover .ei-uh-date{text-decoration:underline!important}
#ei-unified-header a.ei-uh-motto:focus-visible{outline:2px solid #f47721;outline-offset:4px}
#ei-unified-header .ei-uh-motto-line{display:block;color:#171717!important}
#ei-unified-header .ei-uh-date{display:block;color:#f47721!important;font-size:1.13em!important;margin-top:6px!important;font-weight:900!important;white-space:nowrap!important}
#ei-unified-header a.ei-uh-advent{background:#b94d00!important;color:#fff!important;border:2px solid #f47721!important;border-radius:12px!important;padding:9px 10px!important;animation:ei-uh-advent-pulse 2.4s ease-in-out infinite;text-decoration:none!important}
#ei-unified-header .ei-uh-advent-title{display:block;color:#fff!important;font-weight:900!important;line-height:1.15!important}
#ei-unified-header .ei-uh-advent-subtitle{display:block;color:#fff!important;font-size:.82em!important;font-weight:700!important;margin-top:4px!important;line-height:1.15!important}
@keyframes ei-uh-advent-pulse{0%,100%{box-shadow:0 0 0 0 rgba(244,119,33,.2)}50%{box-shadow:0 0 0 4px rgba(244,119,33,.45)}}
@media(prefers-reduced-motion:reduce){#ei-unified-header a.ei-uh-advent{animation:none}}
@media(max-width:750px){#ei-unified-header a.ei-uh-advent{padding:7px 5px!important;border-radius:9px!important;font-size:clamp(10px,2.7vw,13px)!important}}
@media(max-width:750px){
#ei-unified-header{padding:11px 12px!important}
#ei-unified-header .ei-uh-inner{gap:9px}
#ei-unified-header .ei-uh-brand{gap:7px}
#ei-unified-header .ei-uh-logo{width:43px!important;height:43px!important;border-radius:10px!important;padding:2px!important}
#ei-unified-header .ei-uh-wordmark{font-size:clamp(15px,4.5vw,19px)!important;padding:8px 0 6px!important;border-bottom-width:2px!important;letter-spacing:-.045em!important}
#ei-unified-header .ei-uh-star{font-size:.42em}
#ei-unified-header .ei-uh-motto{font-size:clamp(9px,2.65vw,12px)!important;line-height:1.2!important;flex:1 1 90px;max-width:46%}
#ei-unified-header .ei-uh-date{margin-top:3px!important}
}
@media(max-width:365px){
#ei-unified-header{padding:9px 8px!important}
#ei-unified-header .ei-uh-inner{gap:6px}
#ei-unified-header .ei-uh-logo{width:38px!important;height:38px!important}
#ei-unified-header .ei-uh-wordmark{font-size:15px!important}
#ei-unified-header .ei-uh-motto{font-size:9px!important}
}
#ei-unified-header .ei-uh-links{display:flex;align-items:stretch;justify-content:flex-end;gap:8px;min-width:0}
#ei-unified-header a.ei-uh-bd{display:flex;flex-direction:column;justify-content:center;text-align:center;background:#171717!important;color:#fff!important;border:2px solid #f47721!important;border-radius:12px;padding:8px 13px;font-size:clamp(12px,1.3vw,19px);font-weight:900;line-height:1.15;text-decoration:none!important;min-height:44px}
#ei-unified-header a.ei-uh-bd small{color:#fff!important;font-size:.78em;font-weight:700;margin-top:4px}
#ei-unified-header a.ei-uh-bd:focus-visible{outline:2px solid #f47721;outline-offset:3px}
#ei-unified-header .ei-uh-links .ei-uh-motto{max-width:none;flex:none}
@media(max-width:750px){
#ei-unified-header{padding:9px 8px!important}
#ei-unified-header .ei-uh-inner{flex-wrap:nowrap;justify-content:space-between;gap:6px}
#ei-unified-header .ei-uh-brand{flex:0 0 auto;justify-content:flex-start;gap:5px}
#ei-unified-header .ei-uh-logo{width:clamp(30px,9vw,43px)!important;height:clamp(30px,9vw,43px)!important;border-radius:8px!important}
#ei-unified-header .ei-uh-wordmark{font-size:clamp(11px,3.55vw,19px)!important;padding:6px 0 5px!important;letter-spacing:-.05em!important}
#ei-unified-header .ei-uh-links{flex:1 1 auto;justify-content:flex-end;gap:5px;min-width:0}
#ei-unified-header .ei-uh-links .ei-uh-motto,#ei-unified-header a.ei-uh-bd{display:flex;flex-direction:column;justify-content:center;flex:0 1 auto;min-width:0;max-width:none;font-size:clamp(9px,2.7vw,13px)!important;padding:5px 6px!important;border-radius:8px!important;min-height:44px;text-align:center}
#ei-unified-header .ei-uh-advent-title{font-size:inherit!important}
#ei-unified-header .ei-uh-advent-full{display:none!important}
#ei-unified-header .ei-uh-advent-short{display:inline!important;white-space:nowrap}
#ei-unified-header .ei-uh-advent-subtitle,#ei-unified-header a.ei-uh-bd small{font-size:.82em!important;margin-top:3px!important;white-space:nowrap}
#ei-unified-header a.ei-uh-bd>span{white-space:nowrap}
}
@media(min-width:751px){#ei-unified-header .ei-uh-advent-short{display:none!important}}
@media(max-width:340px){
#ei-unified-header .ei-uh-inner{gap:4px}
#ei-unified-header .ei-uh-links{gap:4px}
#ei-unified-header .ei-uh-brand{gap:3px}
#ei-unified-header .ei-uh-links .ei-uh-motto,#ei-unified-header a.ei-uh-bd{padding:4px!important}
}
@media(min-width:751px) and (max-width:950px){#ei-unified-header .ei-uh-brand{flex-shrink:1}#ei-unified-header .ei-uh-wordmark{font-size:clamp(20px,2.5vw,26px)!important}}

#ei-unified-header .ei-uh-links a.ei-uh-advent,#ei-unified-header .ei-uh-links a.ei-uh-bd,#ei-unified-header .ei-uh-links a.ei-uh-advent *,#ei-unified-header .ei-uh-links a.ei-uh-bd *{color:#fff!important;-webkit-text-fill-color:#fff!important;opacity:1!important;text-shadow:none!important}
`;
document.head.appendChild(style);
const header=document.createElement("header");header.id="ei-unified-header";header.setAttribute("role","banner");
header.innerHTML='<div class="ei-uh-inner"><a class="ei-uh-brand" href="'+root.href+'" aria-label="Accueil de l’application Écurie Initial"><img class="ei-uh-logo" src="'+new URL("icon-ei-original-192.png?v=20261201logo",root).href+'" alt="Logo Écurie Initial" width="88" height="88"><span class="ei-uh-wordmark">ÉCURIE <span class="ei-uh-i">I<span class="ei-uh-star" aria-hidden="true">★</span></span>NITIAL</span></a><a class="ei-uh-motto" href="'+new URL("notre-histoire/",root).href+'" aria-label="Découvrir notre histoire depuis 2011"><span class="ei-uh-motto-line">PARTAGEONS NOTRE PASSION</span><span class="ei-uh-date">DEPUIS 2011 <span aria-hidden="true">›</span></span></a></div>';
// Campagne temporaire : du 1er décembre 2026 au 7 janvier 2027 inclus, heure de Paris.
const motto=header.querySelector(".ei-uh-motto");
const links=document.createElement("div");links.className="ei-uh-links";motto.before(links);links.append(motto);
const bd=document.createElement("a");bd.className="ei-uh-bd";bd.href=new URL("bd/",root).href;bd.setAttribute("aria-label","Lire nos douze bandes dessinées");bd.innerHTML='<span>📚 NOS BD</span><small>Les 12 tomes ›</small>';links.append(bd);
const originalMotto={html:motto.innerHTML,href:motto.href,label:motto.getAttribute("aria-label")};
const adventStart=Date.parse("2026-12-01T00:00:00+01:00");
const adventEnd=Date.parse("2027-01-08T00:00:00+01:00");
const adventAllOpen=Date.parse("2026-12-25T00:00:00+01:00");
function refreshAdventHeader(){
  const now=Date.now();
  const active=now>=adventStart&&now<adventEnd;
  const allOpen=now>=adventAllOpen;
  if(active===motto.classList.contains("ei-uh-advent")&&(!active||motto.dataset.adventAllOpen===String(allOpen)))return;
  motto.dataset.adventAllOpen=String(allOpen);
  motto.classList.toggle("ei-uh-advent",active);
  motto.href=active?new URL("../calendrier/",root).href:originalMotto.href;
  motto.setAttribute("aria-label",active?"Ouvrir le calendrier de l’Avent":originalMotto.label);
  motto.innerHTML=active?'<span class="ei-uh-advent-title"><span class="ei-uh-advent-full">🎄 CALENDRIER DE L’AVENT</span><span class="ei-uh-advent-short">🎄 AVENT</span></span><span class="ei-uh-advent-subtitle"><span class="ei-uh-advent-full">'+(allOpen?'Redécouvrez les 24 cases ›':'Découvrez la case du jour ›')+'</span><span class="ei-uh-advent-short">'+(allOpen?'Les 24 cases ›':'Case du jour ›')+'</span></span>':originalMotto.html;
}
refreshAdventHeader();
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshAdventHeader();});
window.addEventListener("pageshow",refreshAdventHeader);
const nextBoundary=Date.now()<adventStart?adventStart:Date.now()<adventAllOpen?adventAllOpen:adventEnd;
if(Date.now()<nextBoundary&&nextBoundary-Date.now()<2147483647)setTimeout(refreshAdventHeader,nextBoundary-Date.now()+100);
document.body.insertBefore(header,document.body.firstChild);
document.body.classList.add("ei-unified-header-active");
})();