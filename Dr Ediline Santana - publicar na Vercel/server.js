const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseKeyHeaders = () => SUPABASE_SERVICE_ROLE_KEY?.startsWith('sb_secret_')
  ? { apikey:SUPABASE_SERVICE_ROLE_KEY }
  : { apikey:SUPABASE_SERVICE_ROLE_KEY, Authorization:`Bearer ${SUPABASE_SERVICE_ROLE_KEY}` };
const loginAttempts = new Map();
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png' };
const send = (res, status, data, headers={}) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', ...headers }); res.end(JSON.stringify(data)); };
const body = (req,maxBytes=20000) => new Promise((resolve,reject)=>{let raw='';req.on('data',c=>{raw+=c;if(raw.length>maxBytes)req.destroy()});req.on('end',()=>{try{resolve(JSON.parse(raw||'{}'))}catch{reject(new Error('JSON inválido'))}});req.on('error',reject)});
async function db(route, options={}) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw Error('Configure SUPABASE_URL e SUPABASE_SECRET_KEY nas variáveis de ambiente.');
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${route}`, { ...options, headers:{ ...supabaseKeyHeaders(), 'Content-Type':'application/json', ...(options.headers||{}) }, signal:AbortSignal.timeout(10000) });
  const value = await response.json().catch(()=>null);
  if (!response.ok) { const error = new Error(value?.message || value?.hint || 'Falha ao acessar o Supabase.'); error.status=response.status; throw error; }
  return value;
}
const configFromRow = r => ({ days:r.days, times:r.times, heroImage:r.hero_image_url, ntfy:{ enabled:r.ntfy_enabled, server:r.ntfy_server, topic:r.ntfy_topic } });
async function getConfig() { const rows=await db('site_config?select=days,times,ntfy_enabled,ntfy_server,ntfy_topic,hero_image_url&id=eq.true'); if(!rows?.length)throw Error('A configuração inicial do Supabase não foi aplicada.'); return configFromRow(rows[0]); }
const publicImageUrl = objectPath => `${SUPABASE_URL}/storage/v1/object/public/clinic-media/${objectPath.split('/').map(encodeURIComponent).join('/')}`;
async function uploadImage(objectPath,mime,data){
  if(!['image/jpeg','image/png','image/webp'].includes(mime)||typeof data!=='string'||data.length>3_600_000)throw Object.assign(new Error('A imagem otimizada deve ter até 2,7 MB.'),{status:400});
  const buffer=Buffer.from(data,'base64');
  if(!buffer.length||buffer.length>2.7*1024*1024)throw Object.assign(new Error('A imagem otimizada deve ter até 2,7 MB.'),{status:400});
  const signatures={'image/jpeg':buffer[0]===0xff&&buffer[1]===0xd8&&buffer[2]===0xff,'image/png':buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),'image/webp':buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP'};
  if(!signatures[mime])throw Object.assign(new Error('O arquivo não corresponde ao formato informado.'),{status:400});
  const target=`${SUPABASE_URL}/storage/v1/object/clinic-media/${objectPath.split('/').map(encodeURIComponent).join('/')}`;
  const response=await fetch(target,{method:'PUT',headers:{...supabaseKeyHeaders(),'Content-Type':mime,'x-upsert':'true'},body:buffer,signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Object.assign(new Error('O Supabase Storage recusou a imagem.'),{status:response.status});
  return publicImageUrl(objectPath);
}
async function deleteStoredImage(objectPath){const target=`${SUPABASE_URL}/storage/v1/object/clinic-media/${objectPath.split('/').map(encodeURIComponent).join('/')}`;const response=await fetch(target,{method:'DELETE',headers:supabaseKeyHeaders(),signal:AbortSignal.timeout(15000)});if(!response.ok&&response.status!==404)throw Error('Não foi possível remover a imagem do Storage.');}
const cookie = req => (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('ed_session='))?.slice(11);
const validUsername = value => typeof value==='string'&&/^[a-z0-9._-]{3,40}$/.test(value.trim().toLowerCase());
const siteOrigin = req => { try { const configured=process.env.PUBLIC_SITE_URL; return configured?new URL(configured).origin:`https://${req.headers.host}`; } catch { return `https://${req.headers.host}`; } };
const hashPassword = (password,salt=crypto.randomBytes(16).toString('hex')) => new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,(e,key)=>e?reject(e):resolve({salt,hash:key.toString('hex')})));
async function bootstrapAdmin(){
  const users=await db('admin_users?select=id&limit=1');
  if(users.length)return;
  const username=(process.env.ADMIN_USERNAME||'ediline').trim().toLowerCase(),password=process.env.ADMIN_PASSWORD;
  if(!validUsername(username)||!password||password.length<12)throw Error('Banco sem usuários. Configure ADMIN_USERNAME e ADMIN_PASSWORD (mínimo 12 caracteres) para criar a conta inicial.');
  const {salt,hash}=await hashPassword(password);
  await db('admin_users',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({username,password_hash:hash,password_salt:salt,is_owner:true})});
  console.log(`Conta proprietária inicial criada: ${username}`);
}
let bootstrapPromise;
function ensureBootstrap(){if(!bootstrapPromise)bootstrapPromise=bootstrapAdmin().catch(e=>{bootstrapPromise=null;throw e});return bootstrapPromise;}
function signSession(userId,expires){
  if(!process.env.SESSION_SECRET)throw Error('Configure SESSION_SECRET nas variáveis de ambiente.');
  const payload=Buffer.from(JSON.stringify({id:userId,exp:expires})).toString('base64url');
  const signature=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
async function currentAdmin(req){
  try {
    const token=cookie(req);if(!token||!process.env.SESSION_SECRET)return null;
    const [payload,signature]=token.split('.');if(!payload||!signature)return null;
    const expected=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(payload).digest();
    const actual=Buffer.from(signature,'base64url');if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return null;
    const claims=JSON.parse(Buffer.from(payload,'base64url').toString());if(!claims.id||claims.exp<Date.now())return null;
    const users=await db(`admin_users?select=id,username,is_owner&id=eq.${encodeURIComponent(claims.id)}&limit=1`),user=users[0];
    return user?{userId:user.id,username:user.username,isOwner:user.is_owner}:null;
  } catch { return null; }
}
const validDate = s => { if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return false;const d=new Date(`${s}T12:00:00`);return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s&&d.getTime()>Date.now()-86400000 };
const sameOrigin = req => { try { return !!req.headers.origin && new URL(req.headers.origin).host===req.headers.host; } catch { return false; } };
const validConfig = c => c&&Array.isArray(c.days)&&c.days.every(d=>Number.isInteger(d)&&d>=0&&d<=6)&&c.times&&Object.entries(c.times).every(([d,ts])=>/^[0-6]$/.test(d)&&Array.isArray(ts)&&ts.length<30&&ts.every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t)))&&c.ntfy&&typeof c.ntfy.enabled==='boolean'&&typeof c.ntfy.server==='string'&&c.ntfy.server.startsWith('https://')&&typeof c.ntfy.topic==='string'&&/^[\w.-]{0,128}$/.test(c.ntfy.topic);
async function notify(booking) {
  try {
    const n=(await getConfig()).ntfy;if(!n.enabled||!n.topic)return;
    const root=new URL(n.server);if(root.protocol!=='https:')return;
    const target=new URL(encodeURIComponent(n.topic),root.href.replace(/\/$/,'')+'/');
    const unitName={feira:'Feira de Santana — Rua Castro Alves, 1314',santo_estevao:'Santo Estêvão — Shopping LM, 2º andar, sala 16, 3º piso'}[booking.location]||booking.location;
    const result=await fetch(target,{method:'POST',headers:{Title:'Novo agendamento · Ediline Santana',Priority:'high',Tags:'calendar'},body:`${booking.client_name}\n${booking.phone}\n${booking.service}\nUnidade: ${unitName}\n${booking.date||booking.appointment_date} às ${booking.time||booking.appointment_time}`,signal:AbortSignal.timeout(7000)});
    if(!result.ok)console.error('ntfy respondeu com status',result.status);
  } catch(e) { console.error('Falha no ntfy:',e.message); }
}

async function handler(req,res){
  const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
  try {
    if(req.method==='GET'&&url.pathname==='/robots.txt'){
      const origin=siteOrigin(req);
      res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=3600'});return res.end(`User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`);
    }
    if(req.method==='GET'&&(url.pathname==='/sitemap.xml'||url.pathname==='/api/sitemap')){
      const origin=siteOrigin(req);
      res.writeHead(200,{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'public, max-age=3600'});return res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc></url></urlset>`);
    }
    if(req.method==='GET'&&url.pathname==='/api/config'){const c=await getConfig();return send(res,200,{days:c.days,times:c.times,heroImage:c.heroImage});}
    if(req.method==='GET'&&url.pathname==='/api/gallery'){
      const photos=await db('site_gallery?select=id,image_url,procedure,caption,created_at&order=created_at.desc');return send(res,200,photos);
    }
    if(req.method==='GET'&&url.pathname==='/api/bookings'){
      const rows=await db('appointments?select=appointment_date,appointment_time,location,status&status=neq.cancelado&order=appointment_date.asc');
      return send(res,200,rows.map(a=>({date:a.appointment_date,time:a.appointment_time,location:a.location,status:a.status})));
    }
    if(req.method==='POST'&&url.pathname==='/api/bookings'){
      const b=await body(req);
      if(!validDate(b.date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time||'')||!['feira','santo_estevao'].includes(b.location)||typeof b.name!=='string'||b.name.trim().length<3||typeof b.phone!=='string'||b.phone.replace(/\D/g,'').length<10||typeof b.service!=='string'||b.service.length>120)return send(res,400,{error:'Confira seus dados e escolha um horário disponível.'});
      try {
        const rows=await db('rpc/reserve_appointment',{method:'POST',body:JSON.stringify({p_service:b.service,p_date:b.date,p_time:b.time,p_location:b.location,p_client_name:b.name.trim().slice(0,120),p_phone:b.phone.slice(0,30)})});
        const item={id:rows,service:b.service,date:b.date,time:b.time,location:b.location,client_name:b.name.trim(),phone:b.phone};notify(item);return send(res,201,{ok:true,id:rows});
      } catch(e) { if(e.status===400||e.status===409)return send(res,409,{error:'Este horário não está mais disponível. Escolha outro.'});throw e; }
    }
    if(req.method==='POST'&&url.pathname==='/api/admin/login'){
      await ensureBootstrap();
      if(!sameOrigin(req))return send(res,403,{error:'Origem da solicitação inválida.'});
      const ip=(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress||'unknown',attempt=loginAttempts.get(ip);
      if(attempt?.blockedUntil>Date.now())return send(res,429,{error:'Muitas tentativas. Aguarde 15 minutos.'});
      const credentials=await body(req),username=String(credentials.username||'').trim().toLowerCase();
      const rows=validUsername(username)?await db(`admin_users?select=id,username,password_hash,password_salt,is_owner&username=eq.${encodeURIComponent(username)}&limit=1`):[];
      let valid=false,user=rows[0];
      if(user&&typeof credentials.password==='string'){
        const computed=await hashPassword(credentials.password,user.password_salt);
        valid=crypto.timingSafeEqual(Buffer.from(computed.hash,'hex'),Buffer.from(user.password_hash,'hex'));
      } else { await hashPassword(String(credentials.password||''),crypto.randomBytes(16).toString('hex')); }
      if(!valid){const failures=(attempt?.failures||0)+1;loginAttempts.set(ip,{failures,blockedUntil:failures>=5?Date.now()+900000:0});return send(res,401,{error:'Usuário ou senha incorretos.'});}
      loginAttempts.delete(ip);const expires=Date.now()+8*60*60*1000,token=signSession(user.id,expires);
      return send(res,200,{ok:true,username:user.username,isOwner:user.is_owner},{'Set-Cookie':`ed_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${process.env.NODE_ENV==='production'?'; Secure':''}`});
    }
    if(url.pathname.startsWith('/api/admin/')){
      const session=await currentAdmin(req);if(!session)return send(res,401,{error:'Sessão expirada.'});
      if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&!sameOrigin(req))return send(res,403,{error:'Origem da solicitação inválida.'});
      if(req.method==='POST'&&url.pathname==='/api/admin/logout')return send(res,200,{ok:true},{'Set-Cookie':'ed_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});
      if(req.method==='GET'&&url.pathname==='/api/admin/data'){
        const [config,rows]=await Promise.all([getConfig(),db('appointments?select=id,service,appointment_date,appointment_time,location,client_name,phone,status&order=appointment_date.asc,appointment_time.asc')]);
        return send(res,200,{config,bookings:rows.map(a=>({id:a.id,service:a.service,date:a.appointment_date,time:a.appointment_time,location:a.location,name:a.client_name,phone:a.phone,status:a.status})),admin:{username:session.username,isOwner:session.isOwner}});
      }
      if(req.method==='POST'&&url.pathname==='/api/admin/hero'){
        const image=await body(req,3_700_000),extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[image.mime];
        if(!extension)return send(res,400,{error:'Formato de imagem não permitido.'});
        const objectPath=`hero/${crypto.randomUUID()}.${extension}`,imageUrl=await uploadImage(objectPath,image.mime,image.data);
        await db('site_config?id=eq.true',{method:'PATCH',body:JSON.stringify({hero_image_url:imageUrl})});return send(res,200,{ok:true,imageUrl});
      }
      if(url.pathname==='/api/admin/gallery'&&req.method==='GET')return send(res,200,await db('site_gallery?select=id,image_url,procedure,caption,created_at&order=created_at.desc'));
      if(url.pathname==='/api/admin/gallery'&&req.method==='POST'){
        const image=await body(req,3_700_000),extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[image.mime],procedure=String(image.procedure||'').trim(),caption=String(image.caption||'').trim();
        if(!extension||procedure.length<2||procedure.length>120||caption.length>180)return send(res,400,{error:'Informe o procedimento e uma imagem JPG, PNG ou WebP válida.'});
        const objectPath=`gallery/${crypto.randomUUID()}.${extension}`,imageUrl=await uploadImage(objectPath,image.mime,image.data);
        try{const rows=await db('site_gallery',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({object_path:objectPath,image_url:imageUrl,procedure,caption})});return send(res,201,rows[0]);}
        catch(e){await deleteStoredImage(objectPath);throw e;}
      }
      const galleryMatch=url.pathname.match(/^\/api\/admin\/gallery\/([0-9a-f-]+)$/i);
      if(galleryMatch&&req.method==='DELETE'){
        const rows=await db(`site_gallery?select=id,object_path&id=eq.${galleryMatch[1]}`),photo=rows[0];if(!photo)return send(res,404,{error:'Foto não encontrada.'});
        await deleteStoredImage(photo.object_path);await db(`site_gallery?id=eq.${galleryMatch[1]}`,{method:'DELETE'});return send(res,200,{ok:true});
      }
      if(url.pathname==='/api/admin/users'){
        if(!session.isOwner)return send(res,403,{error:'Somente a conta proprietária pode gerenciar acessos.'});
        if(req.method==='GET')return send(res,200,await db('admin_users?select=id,username,is_owner,created_at&order=created_at.asc'));
        if(req.method==='POST'){
          const value=await body(req),username=String(value.username||'').trim().toLowerCase(),password=value.password;
          if(!validUsername(username))return send(res,400,{error:'Use um usuário de 3 a 40 caracteres: letras, números, ponto, hífen ou sublinhado.'});
          if(typeof password!=='string'||password.length<12)return send(res,400,{error:'A senha precisa ter pelo menos 12 caracteres.'});
          const {salt,hash}=await hashPassword(password);
          try{await db('admin_users',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({username,password_hash:hash,password_salt:salt,is_owner:false})});return send(res,201,{ok:true});}
          catch(e){if(e.status===409)return send(res,409,{error:'Esse nome de usuário já está em uso.'});throw e;}
        }
      }
      const userMatch=url.pathname.match(/^\/api\/admin\/users\/([0-9a-f-]+)$/i);
      if(userMatch&&req.method==='DELETE'){
        if(!session.isOwner)return send(res,403,{error:'Somente a conta proprietária pode remover acessos.'});
        const rows=await db(`admin_users?select=id,is_owner&id=eq.${userMatch[1]}`),target=rows[0];
        if(!target)return send(res,404,{error:'Usuário não encontrado.'});
        if(target.is_owner||target.id===session.userId)return send(res,400,{error:'A conta proprietária não pode ser removida pelo painel.'});
        await db(`admin_users?id=eq.${userMatch[1]}`,{method:'DELETE'});
        return send(res,200,{ok:true});
      }
      if(req.method==='PUT'&&url.pathname==='/api/admin/config'){
        const c=await body(req);if(!validConfig(c))return send(res,400,{error:'Configuração de agenda ou ntfy inválida.'});
        await db('site_config?id=eq.true',{method:'PATCH',body:JSON.stringify({days:c.days,times:c.times,ntfy_enabled:c.ntfy.enabled,ntfy_server:c.ntfy.server,ntfy_topic:c.ntfy.topic})});return send(res,200,{ok:true});
      }
      const match=url.pathname.match(/^\/api\/admin\/bookings\/([0-9a-f-]+)$/i);
      if(match&&req.method==='PATCH'){
        const value=await body(req);if(!['pendente','confirmado','cancelado'].includes(value.status))return send(res,400,{error:'Status inválido.'});
        await db(`appointments?id=eq.${match[1]}`,{method:'PATCH',body:JSON.stringify({status:value.status})});return send(res,200,{ok:true});
      }
      if(match&&req.method==='DELETE'){await db(`appointments?id=eq.${match[1]}`,{method:'DELETE'});return send(res,200,{ok:true});}
      return send(res,404,{error:'Rota não encontrada.'});
    }
    if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'Método não permitido.'});
    const requested=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
    if(!['/index.html','/script.js','/style.css','/assets/ediline-santana.png'].includes(requested))return send(res,404,{error:'Arquivo não encontrado.'});
    const file=path.resolve(ROOT,'.'+requested);if(!file.startsWith(ROOT+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return send(res,404,{error:'Arquivo não encontrado.'});
    const storageOrigin=new URL(SUPABASE_URL).origin;
    const securityHeaders={'Content-Type':mime[path.extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: ${storageOrigin}; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`};
    if(process.env.NODE_ENV==='production')securityHeaders['Strict-Transport-Security']='max-age=31536000; includeSubDomains';
    res.writeHead(200,securityHeaders);if(req.method==='HEAD')return res.end();
    if(requested==='/index.html')return res.end(fs.readFileSync(file,'utf8').replaceAll('__SITE_ORIGIN__',siteOrigin(req)));
    fs.createReadStream(file).pipe(res);
  } catch(e){console.error(e);if(!res.headersSent)send(res,500,{error:'Erro ao acessar o serviço. Confira a configuração do Supabase.'});}
}

module.exports=handler;
if(require.main===module){
  ensureBootstrap().then(()=>http.createServer(handler).listen(PORT,()=>console.log(`Site disponível em http://localhost:${PORT}`))).catch(e=>{console.error(e.message);process.exit(1)});
}
