export function parisClock(date=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
 return {date:parts.year+'-'+parts.month+'-'+parts.day,hour:Number(parts.hour),minute:Number(parts.minute),second:Number(parts.second)};
}
export function isQuiet(date=new Date()){
 const {hour,minute}=parisClock(date);return hour<8||hour>22||(hour===22&&minute>=30);
}
function parisTime(day:string,hour:string){
 const noon=new Date(day+'T12:00:00Z');
 const localNoon=parisClock(noon);
 const offset=localNoon.hour-12;
 return new Date(Date.parse(day+'T'+hour+':00Z')-offset*3600000);
}
export function nextAllowed(date=new Date()){
 const c=parisClock(date);if(!isQuiet(date))return date;
 const day=c.hour>=22?new Date(Date.parse(c.date+'T12:00:00Z')+86400000).toISOString().slice(0,10):c.date;
 return parisTime(day,'09:00');
}
export function pushTTL(date=new Date()){
 // Un appareil hors ligne ne doit pas recevoir la notification après 22h30.
 return Math.max(1,Math.min(3600,Math.floor((+parisTime(parisClock(date).date,'22:30')-+date)/1000)));
}
