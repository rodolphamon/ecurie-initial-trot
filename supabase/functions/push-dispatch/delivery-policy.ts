// Pure delivery policy: no subscription changes and no historical rediffusion.
export const RELIABILITY_START = Date.parse('2026-12-01T08:30:00Z');
export function mobileWithDedupe(sub: any): boolean {
  const info=sub.client_info||{},ua=String(info.user_agent||'');
  return /Android|iPhone|iPad|iPod/.test(ua) && !/Windows NT|Macintosh|X11|CrOS/.test(ua)
    && /^20261201-push-v21/.test(String(info.worker_version||''));
}
export function transportTTL(expiresAt: string, category: string, now=Date.now()): number {
  const p=Object.fromEntries(new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
  if(Number(p.hour)<8 || Number(p.hour)>22 || (Number(p.hour)===22&&Number(p.minute)>=30))return 0;
  const day=p.year+'-'+p.month+'-'+p.day;
  const localNoon=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Paris',hour:'2-digit',hourCycle:'h23'}).format(new Date(day+'T12:00:00Z')));
  const silence=Date.parse(day+'T22:30:00Z')-(localNoon-12)*3600000;
  return Math.max(0,Math.floor(Math.min(Date.parse(expiresAt)-now,silence-now,(category==='before15'?900:36*3600)*1000)/1000));
}
export function shouldRetry(alert: any, sub: any, prev: any, receipts: any[], now=Date.now()): boolean {
  if(!mobileWithDedupe(sub)||alert.id.startsWith('admin-test:')||prev.attempts>=3)return false;
  if(!['confirmed','daily','before15','results','withdrawn','public_news','private_news','general_news','private_comment'].includes(alert.categorie))return false;
  if(transportTTL(alert.expires_at,alert.categorie,now)<30)return false;
  // An ACK is not a physical confirmation. A received ACK prevents blind replays;
  // a proven display failure can be retried, a display timeout remains ambiguous.
  if(receipts.some(r=>r.shown_at||r.duplicate_at))return false;
  if(receipts.some(r=>r.received_at&&!['quiet-hours','display-failed','dedupe-unavailable'].includes(r.display_error)))return false;
  if(!receipts.length)return false;
  const firstReceipt=[...receipts].sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at))[0];
  if(firstReceipt.retry_safe!==true)return false;
  const first=Date.parse(firstReceipt.created_at);
  if(!Number.isFinite(first)||first<RELIABILITY_START||now-first>24*3600000)return false;
  return now-Date.parse(prev.updated_at)>=(prev.attempts===1?120000:600000);
}
export async function collapseTopic(id: string): Promise<string> {
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'').slice(0,32);
}
