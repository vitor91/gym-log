/* Web Push without libraries (RFC 8291 encryption, RFC 8292 VAPID), using only WebCrypto, so it runs in Deno and Node */
const enc=new TextEncoder();
export const b64u=b=>{let s='';for(const x of new Uint8Array(b))s+=String.fromCharCode(x);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')};
export const unb64u=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'==='.slice((s.length+3)%4)),c=>c.charCodeAt(0));
const cat=(...a)=>{const o=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let i=0;for(const x of a){o.set(x,i);i+=x.length}return o};
async function hkdf(salt,ikm,info,len){const k=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},k,len*8))}
export async function encrypt(sub,payload){
  const ua=unb64u(sub.keys.p256dh),auth=unb64u(sub.keys.auth);
  const as=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const asPub=new Uint8Array(await crypto.subtle.exportKey('raw',as.publicKey));
  const uaKey=await crypto.subtle.importKey('raw',ua,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:uaKey},as.privateKey,256));
  const ikm=await hkdf(auth,shared,cat(enc.encode('WebPush: info\0'),ua,asPub),32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const cek=await hkdf(salt,ikm,enc.encode('Content-Encoding: aes128gcm\0'),16);
  const nonce=await hkdf(salt,ikm,enc.encode('Content-Encoding: nonce\0'),12);
  const key=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},key,cat(enc.encode(payload),new Uint8Array([2]))));
  const head=new Uint8Array(21);head.set(salt);new DataView(head.buffer).setUint32(16,4096);head[20]=65;
  return cat(head,asPub,ct);
}
/* vapid: {publicKey: base64url raw, privateJwk: JWK of the same key}, subject: mailto: or https: */
export async function vapidHeader(endpoint,vapid,subject){
  const aud=new URL(endpoint).origin;
  const h=b64u(enc.encode(JSON.stringify({typ:'JWT',alg:'ES256'})));
  const c=b64u(enc.encode(JSON.stringify({aud,exp:Math.floor(Date.now()/1000)+12*3600,sub:subject})));
  const k=await crypto.subtle.importKey('jwk',vapid.privateJwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},k,enc.encode(h+'.'+c));
  return 'vapid t='+h+'.'+c+'.'+b64u(sig)+', k='+vapid.publicKey;
}
export async function sendPush(sub,payload,vapid,subject,ttl=120){
  const body=await encrypt(sub,payload);
  return fetch(sub.endpoint,{method:'POST',headers:{Authorization:await vapidHeader(sub.endpoint,vapid,subject),'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:String(ttl),Urgency:'high'},body});
}
