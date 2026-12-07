// File providers on Android can omit MIME types. Inspect bytes, never trust an extension alone.
export async function normalizePublicationMedia(file) {
 if (!file || !file.size) throw Error('Le fichier est vide ou inaccessible.');
 const bytes=new Uint8Array(await file.slice(0,4096).arrayBuffer());
 const ascii=(start,end)=>String.fromCharCode(...bytes.slice(start,end));
 let mime='';
 if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)mime='image/jpeg';
 else if([137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n))mime='image/png';
 else if(ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP')mime='image/webp';
 else if(ascii(4,8)==='ftyp'){
  const brands=ascii(8,64);
  if(brands.includes('qt  '))mime='video/quicktime';
  else if(/isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash/.test(brands))mime='video/mp4';
 }else if(bytes[0]===26&&bytes[1]===69&&bytes[2]===223&&bytes[3]===163&&ascii(4,4096).includes('webm'))mime='video/webm';
 if(!mime)throw Error('Format non reconnu. Choisissez un fichier JPG, PNG, WEBP, MP4, WEBM ou MOV valide.');
 const declared=String(file.type||'').split(';')[0].toLowerCase();
 const generic=['','application/octet-stream','binary/octet-stream'];
 const aliases={'image/jpg':'image/jpeg','video/x-m4v':'video/mp4','video/mov':'video/quicktime','video/x-quicktime':'video/quicktime'};
 if(!generic.includes(declared)&&(aliases[declared]||declared)!==mime)throw Error('Le contenu du fichier ne correspond pas à son format annoncé.');
 return file.type===mime?file:new File([file],file.name,{type:mime,lastModified:file.lastModified});
}
