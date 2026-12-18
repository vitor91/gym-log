// Gym Log rest alarm: rings the phone when a rest ends, even with the screen off or the app closed.
// The app sends the time the rest ends; this function waits, then sends a push notification.
// A newer request from the same phone (more rest, skip, new set) replaces the older one.
import postgres from 'npm:postgres@3.4.5';
import {sendPush} from './push.mjs';

const sql=postgres(Deno.env.get('SUPABASE_DB_URL')!,{prepare:false,max:2});
const VAPID=JSON.parse(Deno.env.get('GYM_VAPID')!); // {publicKey, privateJwk}
const SUBJECT='https://vitor91.github.io/gym-log/';
const SELF=Deno.env.get('SUPABASE_URL')+'/functions/v1/gym-alarm';
const INTERNAL=VAPID.privateJwk.d as string; // only this function knows it: used to hand a long wait over to a fresh run
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'apikey, authorization, content-type, x-client-info'};
const reply=(o:unknown,status=200)=>new Response(JSON.stringify(o),{status,headers:{...CORS,'content-type':'application/json'}});
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const SPAN=100_000; // each run waits at most this long, well inside the time limit of one run

async function wait(ep:string,tok:string){
  const t0=Date.now();
  for(;;){
    const [a]=await sql`select sub, ring_at, tok, msg from gym.alarm where ep=${ep}`;
    if(!a||a.tok!==tok||!a.ring_at)return;
    const left=new Date(a.ring_at).getTime()-Date.now();
    if(left<=250){
      const done=await sql`update gym.alarm set ring_at=null where ep=${ep} and tok=${tok} returning 1`;
      if(!done.length)return;
      if(left<-120_000)return; // far too late to be useful
      const r=await sendPush(a.sub,JSON.stringify(a.msg||{}),VAPID,SUBJECT,60);
      if(r.status===404||r.status===410)await sql`delete from gym.alarm where ep=${ep}`;
      else if(!r.ok)console.error('push',r.status,await r.text());
      return;
    }
    if(Date.now()-t0+Math.min(left,5_000)>SPAN){
      await fetch(SELF,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cont:INTERNAL,ep,tok})});
      return;
    }
    await sleep(Math.max(50,Math.min(left-150,SPAN-(Date.now()-t0))));
  }
}

Deno.serve(async req=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
  if(req.method!=='POST')return reply({error:'POST only'},405);
  let b:any;try{b=await req.json()}catch{return reply({error:'bad request'},400)}
  if(b.cont){
    if(b.cont!==INTERNAL)return reply({error:'no'},403);
    EdgeRuntime.waitUntil(wait(String(b.ep),String(b.tok)));return reply({ok:true});
  }
  if(typeof b.code!=='string'||!b.sub||typeof b.sub.endpoint!=='string'||!b.sub.keys||typeof b.tok!=='string')return reply({error:'bad request'},400);
  const ok=await sql`select 1 from gym.access where code_hash=encode(sha256(convert_to(${b.code},'UTF8')),'hex')`;
  if(!ok.length)return reply({error:'wrong sync code'},403);
  const ep=b.sub.endpoint;
  if(ep.length>1000||!/^https:\/\//.test(ep))return reply({error:'bad subscription'},400);
  const at=b.at==null?null:new Date(Number(b.at));
  if(at&&(isNaN(at.getTime())||at.getTime()>Date.now()+3_600_000))return reply({error:'bad time'},400);
  const msg={title:String(b.title||'Rest is over').slice(0,80),body:String(b.body||'').slice(0,160)};
  const n=await sql`select count(*)::int as n from gym.alarm`;
  if(n[0].n>=20)await sql`delete from gym.alarm where ep in (select ep from gym.alarm order by updated_at limit 5)`;
  await sql`insert into gym.alarm (ep, sub, ring_at, tok, msg, updated_at) values (${ep}, ${sql.json(b.sub)}, ${at}, ${b.tok}, ${sql.json(msg)}, now())
    on conflict (ep) do update set sub=excluded.sub, ring_at=excluded.ring_at, tok=excluded.tok, msg=excluded.msg, updated_at=now()`;
  if(at)EdgeRuntime.waitUntil(wait(ep,b.tok));
  return reply({ok:true});
});
