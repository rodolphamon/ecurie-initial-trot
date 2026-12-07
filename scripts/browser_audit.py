"""Exercise the real administration page with synthetic accounts and no live writes.

Every request is intercepted. No invitation, email, push or account change can
reach production. Chromium and WebKit execute the unmodified page's handlers.
"""
import json
import mimetypes
import re
from pathlib import Path
from urllib.parse import urlsplit, unquote
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://fiches.ecurie-initial.com"
MEMBER = "00000000-0000-4000-8000-000000000002"
MOCK = r"""
const member={user_id:'00000000-0000-4000-8000-000000000002',nom_affiche:'Compte Audit',actif:true,administrateur:false,type_compte:'associe'};
const user={id:'00000000-0000-4000-8000-000000000001'};
const session={access_token:'audit-token',expires_at:Math.floor(Date.now()/1000)+3600,user};
window.__audit={calls:[],copied:null,refreshes:0,uploads:[],clients:0};
window.EINativeActions={postMessage(raw){const d=JSON.parse(raw);window.__audit.copied=d.text;setTimeout(()=>this.onmessage?.({data:JSON.stringify({id:d.id,ok:true})}),0)}};
Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});
let captcha;
window.turnstile={render(node,opts){captcha=opts;setTimeout(()=>opts.callback('audit-captcha'),0);return 'audit-widget'},reset(){setTimeout(()=>captcha.callback('audit-captcha'),0)}};
function chain(table){let single=false;
 const q=new Proxy({},{get(target,key){
  if(key==='then')return resolve=>resolve({data:single?{actif:true,administrateur:true,type_compte:'associe'}:table==='associes'?[member]:[],error:null,count:0});
  return (...args)=>{if(key==='maybeSingle'||key==='single')single=true;if(key==='insert')window.__audit.calls.push({table,insert:args[0]});return q};
 }});return q;
}
export function createClient(){window.__audit.clients++;return {
 auth:{getUser:async()=>({data:{user},error:null}),getSession:async()=>({data:{session},error:null}),refreshSession:async()=>{window.__audit.refreshes++;return {data:{session},error:null}},onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}}},
 from:chain,rpc:async(name)=>({data:name==='ei_lancement_ouvert'?true:[],error:null})
 ,storage:{from:bucket=>({upload:async(path,file,options)=>{window.__audit.uploads.push({bucket,path,mime:file.type,contentType:options.contentType});return {error:null}},remove:async()=>({error:null})})}
};}
"""


def run_case(engine, viewport):
    browser = engine.launch(headless=True)
    context = browser.new_context(viewport=viewport, service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    access_attempts = 0

    def route(request_route):
        nonlocal access_attempts
        request = request_route.request
        url = urlsplit(request.url)
        if url.hostname == "yeecwaaizmvrhwobukfa.supabase.co" and request.method == "OPTIONS":
            return request_route.fulfill(status=204, headers={"Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "POST, GET, OPTIONS", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info"})
        if url.hostname == "cdn.jsdelivr.net" and "supabase-js" in url.path:
            return request_route.fulfill(status=200, content_type="application/javascript", body=MOCK)
        if url.hostname == "yeecwaaizmvrhwobukfa.supabase.co" and "/functions/v1/gerer-associes" == url.path and request.method == "POST":
            body = request.post_data_json
            action = body.get("action")
            page.evaluate("body=>window.__audit.calls.push(body)", body)
            if action == "list_registration_status":
                result = {"inscriptions": [{"user_id": MEMBER, "etat": "invitation_en_attente", "email": "audit@example.invalid"}]}
            elif action == "send_access_email":
                access_attempts += 1
                if access_attempts == 1:
                    return request_route.fulfill(status=401, json={"error": "Expired fixture token"}, headers={"Access-Control-Allow-Origin": ORIGIN})
                result = {"message": "Demande de lien enregistrée pour le compte audit."}
            else:
                result = {"owners": [], "horses": [], "message": "Action audit enregistrée."}
            return request_route.fulfill(status=200, json=result, headers={"Access-Control-Allow-Origin": ORIGIN})
        if url.hostname == "fiches.ecurie-initial.com" and request.method == "GET":
            relative = unquote(url.path).lstrip("/")
            path = (ROOT / "docs" / relative).resolve()
            if not path.is_relative_to((ROOT / "docs").resolve()):
                return request_route.abort()
            if path.is_dir():
                path /= "index.html"
            if path.is_file():
                return request_route.fulfill(status=200, body=path.read_bytes(), content_type=mimetypes.guess_type(path)[0] or "application/octet-stream")
            return request_route.fulfill(status=404, body="Missing fixture resource")
        return request_route.abort()

    page.route("**/*", route)
    page.on("dialog", lambda d: d.accept())
    page.goto(ORIGIN + "/application/administration/#associesPanel")
    row = page.locator("#members tr.member-row").filter(has_text="Compte Audit")
    row.wait_for()
    toggle = row.locator(".member-toggle")
    if toggle.is_visible():
        toggle.click()
    row.get_by_role("button", name="✉️ E-mail", exact=True).click()
    assert page.locator("#emailPanel").is_visible(), "E-mail panel failed to open"
    assert page.locator("#emailMemberName").inner_text() == "Compte Audit"
    page.evaluate("location.hash='associesPanel'")
    row.locator(".member-email-copy").click()
    page.wait_for_function("window.__audit.copied==='audit@example.invalid'")
    row.get_by_role("button", name="✉️ Lien d’accès", exact=True).click()
    page.wait_for_function("window.__audit.calls.filter(x=>x.action==='send_access_email').length===2")
    page.wait_for_function("document.getElementById('reminderStatus').textContent.includes('Demande de lien enregistrée')")
    assert page.evaluate("window.__audit.refreshes") == 1
    assert page.evaluate("window.__audit.calls.filter(x=>x.action==='send_access_email').every(x=>x.user_id==='" + MEMBER + "'&&x.captcha_token==='audit-captcha')")
    assert not errors, errors
    assert page.evaluate("window.__audit.clients") == 1, "One SDK Auth client per page"
    print(f"[OK] {engine.name} {viewport['width']}px: E-mail panel, clipboard bridge, individual access link, CAPTCHA fixture and 401 refresh; no production request")
    page.goto(ORIGIN + "/application/administration/actualites/?general=1")
    page.locator("#publisher").wait_for(state="visible")
    # Real file handler and storage call, using a synthetic MP4 header without a MIME.
    mp4 = b'\x00\x00\x00\x18ftypisom\x00\x00\x00\x00isommp42'
    page.locator("#media").set_input_files({"name": "audit.mp4", "mimeType": "application/octet-stream", "buffer": mp4})
    page.locator("#removeMedia").wait_for(state="visible")
    page.locator("#body").fill("Publication synthétique audit")
    page.locator("#notify").uncheck()
    page.locator("#send").click()
    page.wait_for_function("window.__audit.uploads.length===1")
    page.wait_for_function("document.getElementById('status').textContent.includes('Message privé publié')")
    upload = page.evaluate("window.__audit.uploads[0]")
    assert upload["bucket"] == "ei-generales-privees" and upload["mime"] == upload["contentType"] == "video/mp4"
    assert page.evaluate("window.__audit.calls.some(x=>x.table==='actualites_generales_privees'&&x.insert.media_type==='video'&&x.insert.notifier_associes===false)")
    page.locator("#audience").select_option("public")
    page.locator("#media").set_input_files({"name": "audit.mp4", "mimeType": "application/octet-stream", "buffer": mp4})
    page.wait_for_function("document.getElementById('media').files.length===0")
    assert page.evaluate("window.__audit.uploads.length") == 1, "Public video must remain forbidden"
    assert page.evaluate("window.__audit.clients") == 1
    assert not errors, errors
    print(f"[OK] {engine.name} {viewport['width']}px: generic Android MIME becomes verified MP4; private upload metadata preserved; public video refused; all writes intercepted")
    context.close()
    browser.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        for engine, viewport in [(playwright.chromium, {"width": 1280, "height": 900}),
                                 (playwright.chromium, {"width": 390, "height": 844}),
                                 (playwright.webkit, {"width": 390, "height": 844})]:
            run_case(engine, viewport)
