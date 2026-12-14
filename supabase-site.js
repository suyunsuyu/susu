(() => {
  const cfg = window.SUPABASE_CONFIG || {};
  if (!cfg.url || !cfg.anonKey || !window.supabase?.createClient) {
    console.error('Supabase is not configured.');
    return;
  }

  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: window.localStorage
    }
  });
  const ADMIN_EMAIL = 'linken0w0@gmail.com';
  const $ = (s, root=document) => root.querySelector(s);
  const $$ = (s, root=document) => [...root.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));

  window.SUY_SUPABASE = sb;
  window.SUY_IS_ADMIN = false;
  let readyResolve;
  window.SUY_ADMIN_READY = new Promise(r => readyResolve = r);
  let readyResolved = false;
  let siteReadyResolve;
  window.SUY_SITE_READY = new Promise(r => siteReadyResolve = r);
  let cachedUser = null;
  let cachedSession = null;
  let authRefreshTimer = null;
  let authRefreshInFlight = null;
  let authRetryTimers = [];

  async function currentUser() {
    // Read the persisted session first so a new page can paint the correct
    // admin state immediately after navigation. Confirm it with getUser when
    // Auth is reachable; the server check remains the source of truth for
    // writes and RLS-protected data.
    let sessionRead = false;
    let sessionUser = null;
    try {
      const { data, error } = await sb.auth.getSession();
      if (error) throw error;
      sessionRead = true;
      cachedSession = data?.session || null;
      sessionUser = cachedSession?.user || null;
      if (sessionUser) cachedUser = sessionUser;
    } catch (error) {
      console.warn('Supabase persisted session check failed', error);
    }
    try {
      const { data, error } = await sb.auth.getUser();
      if (!error && data?.user) {
        cachedUser = data.user;
        return cachedUser;
      }
    } catch (error) {
      console.warn('Supabase verified session check failed', error);
    }
    return sessionRead ? sessionUser : cachedUser;
  }
  async function isAdmin() {
    try {
      const user = await currentUser();
      return (user?.email || '').trim().toLowerCase() === ADMIN_EMAIL;
    } catch {
      return false;
    }
  }
  async function ensureAdminSession() {
    if (await isAdmin()) return true;
    try {
      const { data, error } = await sb.auth.refreshSession();
      if (error) return false;
      cachedSession = data?.session || cachedSession;
      cachedUser = data?.user || cachedUser;
      return await isAdmin();
    } catch { return false; }
  }
  async function loadContent(key) {
    const { data, error } = await sb.from('site_content').select('data').eq('key', key).maybeSingle();
    if (error) throw error;
    return data?.data ?? null;
  }
  async function saveContent(key, data) {
    if (!await ensureAdminSession()) throw new Error('Admin login required.');
    const { error } = await sb.from('site_content').upsert({ key, data, updated_at:new Date().toISOString() }, { onConflict:'key' });
    if (error) throw error;
  }
  async function uploadPublic(file, folder='uploads') {
    if (!await ensureAdminSession()) throw new Error('Admin login required.');
    const ext=(file.name.split('.').pop()||'jpg').replace(/[^a-zA-Z0-9]/g,'') || 'jpg';
    const path=`${folder}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const { error }=await sb.storage.from('site-media').upload(path,file,{upsert:false,cacheControl:'3600'});
    if(error)throw error;
    return sb.storage.from('site-media').getPublicUrl(path).data.publicUrl;
  }

  window.SUY_ADMIN = { sb, ADMIN_EMAIL, isAdmin, ensureAdminSession, loadContent, saveContent, uploadPublic };


  // Robust image loader: if a public Storage URL fails in <img>, retry through
  // the Supabase Storage SDK and display the downloaded Blob instead.
  const storageBlobCache = new Map();
  function parseSupabaseStorageUrl(src='') {
    try {
      const u = new URL(src, location.href);
      if (u.origin !== new URL(cfg.url).origin) return null;
      const marker = '/storage/v1/object/public/';
      const at = u.pathname.indexOf(marker);
      if (at < 0) return null;
      const rest = u.pathname.slice(at + marker.length);
      const slash = rest.indexOf('/');
      if (slash < 1) return null;
      return { bucket: decodeURIComponent(rest.slice(0,slash)), path: decodeURIComponent(rest.slice(slash+1)) };
    } catch { return null; }
  }
  async function recoverStorageImage(img) {
    if (!(img instanceof HTMLImageElement) || img.dataset.suyoonRecovery === 'done') return false;
    const original = img.dataset.suyoonOriginalSrc || img.currentSrc || img.src || '';
    const parsed = parseSupabaseStorageUrl(original);
    if (!parsed) {
      const fallback = img.dataset.fallbackSrc;
      if (fallback && img.src !== new URL(fallback, location.href).href) {
        img.dataset.suyoonRecovery = 'done';
        img.src = fallback;
        return true;
      }
      img.classList.add('suyoon-image-failed');
      return false;
    }
    img.dataset.suyoonRecovery = 'working';
    try {
      const cacheKey = `${parsed.bucket}/${parsed.path}`;
      let blobUrl = storageBlobCache.get(cacheKey);
      if (!blobUrl) {
        const { data, error } = await sb.storage.from(parsed.bucket).download(parsed.path);
        if (error || !data) throw error || new Error('Image download failed');
        blobUrl = URL.createObjectURL(data);
        storageBlobCache.set(cacheKey, blobUrl);
      }
      img.dataset.suyoonRecovery = 'done';
      img.src = blobUrl;
      return true;
    } catch (err) {
      console.warn('Image recovery failed', original, err);
      const fallback = img.dataset.fallbackSrc;
      img.dataset.suyoonRecovery = 'done';
      if (fallback) { img.src = fallback; return true; }
      img.classList.add('suyoon-image-failed');
      return false;
    }
  }
  function prepareImage(img) {
    if (!(img instanceof HTMLImageElement)) return;
    const src = img.getAttribute('src') || '';
    if (src && !src.startsWith('blob:') && !img.dataset.suyoonOriginalSrc) img.dataset.suyoonOriginalSrc = src;
    if (!img.complete && src) img.classList.add('suyoon-image-loading');
  }
  document.addEventListener('load', e => {
    if (!(e.target instanceof HTMLImageElement)) return;
    e.target.classList.remove('suyoon-image-loading','suyoon-image-failed');
    e.target.classList.add('suyoon-image-ready');
  }, true);
  document.addEventListener('error', e => {
    if (e.target instanceof HTMLImageElement) recoverStorageImage(e.target);
  }, true);
  const imageObserver = new MutationObserver(records => records.forEach(r => {
    if (r.type === 'attributes' && r.target instanceof HTMLImageElement && r.attributeName === 'src') {
      const img=r.target, src=img.getAttribute('src')||'';
      if (!src.startsWith('blob:')) {
        img.dataset.suyoonOriginalSrc=src;
        if (img.dataset.suyoonRecovery === 'done') delete img.dataset.suyoonRecovery;
      }
      prepareImage(img);
    }
    r.addedNodes?.forEach(n => {
      if (n instanceof HTMLImageElement) prepareImage(n);
      if (n.querySelectorAll) n.querySelectorAll('img').forEach(prepareImage);
    });
  }));
  imageObserver.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});
  document.querySelectorAll('img').forEach(prepareImage);
  window.SUY_RECOVER_IMAGE = recoverStorageImage;

  function authUI() {
    if ($('#admin-auth-button')) return;
    document.body.insertAdjacentHTML('beforeend', `
      <button id="admin-auth-button" class="admin-auth-button" type="button">ADMIN LOGIN</button>
      <dialog id="admin-auth-dialog" class="admin-auth-dialog">
        <form id="admin-auth-form" class="admin-auth-card">
          <div class="admin-auth-head"><strong>ADMIN</strong><button id="admin-auth-close" type="button">×</button></div>
          <p class="admin-auth-note">Sign in to edit this website.</p>
          <label>EMAIL<input id="admin-auth-email" type="email" value="${ADMIN_EMAIL}" readonly></label>
          <label>PASSWORD<input id="admin-auth-password" type="password" autocomplete="current-password" required></label>
          <p id="admin-auth-status"></p>
          <button class="black" type="submit">LOG IN</button>
          <button id="admin-auth-magic" class="admin-auth-secondary" type="button">SEND LOGIN LINK</button>
        </form>
      </dialog>`);
    const dlg=$('#admin-auth-dialog');
    $('#admin-auth-button').onclick=async()=>{
      if(await isAdmin()){
        if(confirm('Log out of admin mode?')){await sb.auth.signOut();await refreshAdminState();location.reload()}
      }else{
        $('#admin-auth-status').textContent='';
        $('#admin-auth-password').value='';
        dlg.showModal();
        setTimeout(()=>$('#admin-auth-password').focus(),50);
      }
    };
    $('#admin-auth-close').onclick=()=>dlg.close();
    dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
    $('#admin-auth-magic').onclick=async()=>{
      const status=$('#admin-auth-status');status.textContent='SENDING LOGIN LINK...';
      try {
        const {error}=await sb.auth.signInWithOtp({email:ADMIN_EMAIL,options:{emailRedirectTo:location.href}});
        status.textContent=error?'LOGIN LINK FAILED: '+error.message:'CHECK YOUR EMAIL FOR THE LOGIN LINK.';
      } catch (error) {
        status.textContent='LOGIN LINK FAILED: '+(error?.message||'UNKNOWN ERROR');
      }
    };
    $('#admin-auth-form').onsubmit=async e=>{
      e.preventDefault();
      const status=$('#admin-auth-status');status.textContent='LOGGING IN...';
      const {data,error}=await sb.auth.signInWithPassword({email:ADMIN_EMAIL,password:$('#admin-auth-password').value});
      if(error){status.textContent='LOGIN FAILED: '+error.message;return}
      cachedSession=data?.session||cachedSession;
      cachedUser=data?.user||cachedUser;
      if(!await isAdmin()){await sb.auth.signOut();cachedSession=null;cachedUser=null;status.textContent='THIS ACCOUNT IS NOT AN ADMIN.';return}
      dlg.close();await refreshAdminState();location.reload();
    };
  }

  async function refreshAdminState(){
    let admin=false;
    try { admin=await isAdmin(); } catch (error) { console.warn('Admin state refresh failed', error); }
    window.SUY_IS_ADMIN=admin;
    document.body.classList.toggle('supabase-admin',admin);
    $$('[data-admin-only]').forEach(el=>el.hidden=!admin);
    // Defense-in-depth: these editing controls are never shown to visitors even if older HTML is cached.
    $$('#edit-button,#edit-covers,#edit-diary,#new-album,#message-manage,#message-delete').forEach(el=>{ if(el) el.hidden=!admin; });
    const b=$('#admin-auth-button');if(b)b.textContent=admin?'ADMIN MODE · LOG OUT':'ADMIN LOGIN';
    if(!readyResolved){readyResolved=true;readyResolve(admin)}
    document.dispatchEvent(new CustomEvent('suyoon-admin-state',{detail:{admin}}));
    return admin;
  }

  function scheduleAdminRefresh() {
    clearTimeout(authRefreshTimer);
    authRefreshTimer=setTimeout(()=>{
      authRefreshInFlight=refreshAdminState().catch(error=>{console.warn('Admin state update failed',error);return false});
    },0);
  }

  async function initGuestbook(){
    if(!$('#message-form'))return;
    const hash=s=>{let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return h>>>0};
    const rnd=(seed,n)=>{let x=(seed+n*2654435761)>>>0;x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)/4294967295};
    const dialog=$('#message-dialog');
    const languageFont="'Agdasima','Nanum Barunpen','ChillHuoFangSong'";const fontMap={english:languageFont,korean:"'Nanum Barunpen','ChillHuoFangSong','Agdasima'",chinese:"'ChillHuoFangSong','Nanum Barunpen','Agdasima'",sans:languageFont,serif:languageFont,hand:languageFont,cute:languageFont,mono:languageFont};
    const cleanStyle=s=>{s=s||{};const size=Math.max(10,Math.min(48,Number(s.size)||16));return{font:fontMap[s.font]?s.font:'sans',size,color:/^#[0-9a-f]{6}$/i.test(s.color||'')?s.color:'#111111'}};
    async function uploadGuestFile(file,folder='images'){
      if(!file)return'';if(file.size>5*1024*1024)throw new Error('Image must be under 5MB.');
      const ext=(file.name?.split('.').pop()||'png').replace(/[^a-zA-Z0-9]/g,'')||'png',path=`${folder}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const {error}=await sb.storage.from('guestbook-media').upload(path,file,{upsert:false,cacheControl:'3600'});if(error)throw error;
      return sb.storage.from('guestbook-media').getPublicUrl(path).data.publicUrl;
    }
    async function uploadCanvas(canvas){
      if(!canvas||canvas.dataset.empty!=='false')return'';
      const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));return uploadGuestFile(new File([blob],'drawing.png',{type:'image/png'}),'drawings');
    }
    async function fetchMessages(includePrivate=false){let q=sb.from('guestbook_messages').select('*').order('created_at',{ascending:false});if(!includePrivate)q=q.eq('is_private',false);const{data,error}=await q;if(error)throw error;return data||[]}
    let renderGeneration=0,openMessageGeneration=0;
    function resetMessageDialog(){
      $('#message-dialog-name').textContent='';$('#message-dialog-name').hidden=true;
      $('#message-dialog-date').textContent='';$('#message-dialog-date').hidden=true;
      const text=$('#message-dialog-text');text.textContent='';text.style.fontFamily='';text.style.fontSize='';text.style.color='';
      for(const id of ['#message-dialog-image','#message-dialog-drawing']){const el=$(id);el.hidden=true;el.removeAttribute('src')}
      $('#message-delete').dataset.id='';
    }
    async function openMessage(toy,index,total){
      const generation=++openMessageGeneration;resetMessageDialog();
      const text=$('#message-dialog-text');text.textContent='Loading…';
      $('#message-dialog-index').textContent=`TOY ${index+1} / ${total}`;
      if(!dialog.open)dialog.showModal();
      try{
        const {data:x,error}=await sb.from('guestbook_messages').select('*').eq('id',toy.id).maybeSingle();
        if(generation!==openMessageGeneration||!dialog.open)return;
        if(error)throw error;
        if(!x){
          text.textContent='Only visible to the author.';text.style.fontFamily='Arial, Helvetica, sans-serif';text.style.fontSize='14px';text.style.color='#777';return;
        }
        $('#message-dialog-name').textContent=x.name||'ANONYMOUS';$('#message-dialog-name').hidden=false;
        $('#message-dialog-date').textContent=new Date(x.created_at).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});$('#message-dialog-date').hidden=false;
        const st=cleanStyle(x.text_style);text.textContent=x.message||'';text.style.fontFamily=fontMap[st.font];text.style.fontSize=`${st.size}px`;text.style.color=st.color;
        if(x.media_url){$('#message-dialog-image').src=x.media_url;$('#message-dialog-image').hidden=false}
        if(x.drawing_url){$('#message-dialog-drawing').src=x.drawing_url;$('#message-dialog-drawing').hidden=false}
        if(window.SUY_IS_ADMIN)$('#message-delete').dataset.id=x.id;
      }catch(err){if(generation===openMessageGeneration&&dialog.open)text.textContent='Could not load this message.'}
    }
    async function render(){
      const layer=$('#kibble-layer');if(!layer)return;const generation=++renderGeneration;
      try{
        const {data:xs,error}=await sb.from('guestbook_toys').select('id,created_at,toy_variant,rope_length').order('created_at',{ascending:false}).order('id',{ascending:false});
        if(error)throw error;if(generation!==renderGeneration)return;layer.replaceChildren();
        (xs||[]).forEach((x,i)=>{
          const b=document.createElement('button');b.type='button';b.className=`kibble sketch-kibble kibble-v${(i%4)+1}`+(i===0?' grain-pop':'');
          b.dataset.toyVariant=String(x.toy_variant);b.dataset.ropeLength=String(x.rope_length);b.setAttribute('aria-label',`Open message ${i+1}`);b.onclick=()=>openMessage(x,i,xs.length);layer.appendChild(b);
        });
        $('#empty-bowl-note').style.display=xs?.length?'none':'block';$('#bowl-count').textContent=`${xs?.length||0} CAT FOOD`;
      }catch(err){if(generation===renderGeneration){console.error(err);$('#form-status').textContent='COULD NOT LOAD MESSAGES.'}}
    }

    const canvas=$('#message-drawing-canvas');
    if(canvas){
      canvas.dataset.empty='true';const ctx=canvas.getContext('2d');ctx.lineCap='round';ctx.lineJoin='round';let drawing=false,last=null;
      const pos=e=>{const r=canvas.getBoundingClientRect(),p=e.touches?.[0]||e;return{x:(p.clientX-r.left)*canvas.width/r.width,y:(p.clientY-r.top)*canvas.height/r.height}};
      const start=e=>{drawing=true;last=pos(e);e.preventDefault()};const move=e=>{if(!drawing)return;const q=pos(e);ctx.strokeStyle=$('#message-draw-color').value;ctx.lineWidth=Number($('#message-draw-width').value)||4;ctx.beginPath();ctx.moveTo(last.x,last.y);ctx.lineTo(q.x,q.y);ctx.stroke();last=q;canvas.dataset.empty='false';e.preventDefault()};const end=()=>{drawing=false;last=null};
      canvas.addEventListener('pointerdown',start);canvas.addEventListener('pointermove',move);window.addEventListener('pointerup',end);
      $('#message-draw-clear').onclick=()=>{ctx.clearRect(0,0,canvas.width,canvas.height);canvas.dataset.empty='true'};
      $('#toggle-message-drawing').onclick=()=>{const panel=$('#message-drawing-panel');panel.hidden=!panel.hidden;$('#toggle-message-drawing').textContent=panel.hidden?'DRAW SOMETHING ↘':'HIDE DRAWING ↗'};
    }
    const form = $('#message-form');
    const feed = form.querySelector('button[type="submit"]');
    if (feed) feed.disabled = false;
    let saving = false;
    const nameInput=$('#message-name');
    nameInput?.addEventListener('input',()=>nameInput.setCustomValidity(''));
    form.onsubmit=async e=>{
      e.preventDefault();const message=$('#message-body').value.trim();if(!message||saving)return;
      const author=nameInput?.value.trim()||'';
      if(!author||author.length>40){nameInput.setCustomValidity('Please enter your name (up to 40 characters).');nameInput.reportValidity();return;}
      saving=true;
      if(feed) feed.disabled=true;
      $('#form-status').textContent='SAVING...';
      try{
        const file=$('#message-image')?.files?.[0];const media_url=file?await uploadGuestFile(file,'images'):'';const drawing_url=await uploadCanvas(canvas);
        const payload={name:author,message,is_private:$('#message-private')?.checked || false,media_url,drawing_url,text_style:cleanStyle({font:$('#message-font')?.value,size:$('#message-size')?.value,color:$('#message-color')?.value})};
        const{error}=await sb.from('guestbook_messages').insert(payload);if(error)throw error;
        e.target.reset();if(canvas){canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);canvas.dataset.empty='true'}
        form.dispatchEvent(new Event('guestbook-saved'));
        $('#form-status').textContent=payload.is_private?'PRIVATE NOTE SAVED.':'A NEW CAT FOOD DROPPED.';await render();setTimeout(()=>$('#form-status').textContent='',2200);
      }catch(err){$('#form-status').textContent='SAVE FAILED: '+err.message}finally{saving=false;if(feed)feed.disabled=false}
    };
    $('#message-dialog-close').onclick=()=>dialog.close();dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close()});dialog.addEventListener('close',()=>{++openMessageGeneration;resetMessageDialog()});
    $('#message-delete').onclick=async()=>{if(!await isAdmin())return;const id=$('#message-delete').dataset.id;if(!id||!confirm('Delete this message?'))return;const{error}=await sb.from('guestbook_messages').delete().eq('id',id);if(error){alert(error.message);return}dialog.close();await render()};
    const managerDialog=$('#message-manager-dialog');
    const managerRoot=$('#message-manager-list');
    let managerBusy=false;
    function managerError(err){const p=document.createElement('p');p.className='message-manager-error';p.setAttribute('role','alert');p.textContent=err?.message||'Could not update message.';managerRoot.prepend(p)}
    async function renderManager(){
      if(!await isAdmin()){managerRoot.replaceChildren();if(managerDialog.open)managerDialog.close();return false;}
      const xs=await fetchMessages(true);
      managerRoot.innerHTML=xs.length?xs.map(x=>`<div class="message-manager-row"><div><strong>${esc(x.name||'ANONYMOUS')}</strong> <small class="message-visibility" data-hidden="${x.is_private?'true':'false'}">${x.is_private?'PRIVATE':'PUBLIC'} · ${esc(new Date(x.created_at).toLocaleDateString())}</small><p>${esc(x.message||'')}</p></div><div class="message-manager-actions"><button type="button" data-visibility-message="${esc(x.id)}" data-next-private="${x.is_private?'false':'true'}">${x.is_private?'MAKE PUBLIC':'MAKE PRIVATE'}</button><button type="button" data-delete-message="${esc(x.id)}">DELETE</button></div></div>`).join(''):'<div class="message-manager-empty">NO MESSAGES YET.</div>';
      managerRoot.querySelectorAll('[data-visibility-message],[data-delete-message]').forEach(b=>b.onclick=async()=>{
        if(managerBusy||!await isAdmin())return;
        const id=b.dataset.visibilityMessage||b.dataset.deleteMessage;
        if(!id)return;
        const deleting=!!b.dataset.deleteMessage;
        if(deleting&&!confirm('Delete this message?'))return;
        managerBusy=true;managerRoot.querySelectorAll('button').forEach(el=>el.disabled=true);
        try{
          if(!await isAdmin())throw Error('Admin login required.');
          const query=deleting?sb.from('guestbook_messages').delete().eq('id',id):sb.from('guestbook_messages').update({is_private:b.dataset.nextPrivate==='true'}).eq('id',id);
          const {data,error}=await query.select('id').single();if(error)throw error;if(!data)throw Error('Message was not updated.');
          await render();await renderManager();
        }catch(err){managerError(err)}finally{managerBusy=false;managerRoot.querySelectorAll('button').forEach(el=>el.disabled=false)}
      });
      return true;
    }
    $('#message-manage').onclick=async()=>{if(!await isAdmin())return;try{if(await renderManager())managerDialog.showModal()}catch(err){alert(err.message||'Could not load messages.')}};
    $('#message-manager-close').onclick=()=>managerDialog.close();managerDialog.addEventListener('click',e=>{if(e.target===managerDialog)managerDialog.close()});
    document.addEventListener('suyoon-admin-state',e=>{if(!e.detail.admin){managerRoot.replaceChildren();if(managerDialog.open)managerDialog.close();++openMessageGeneration;resetMessageDialog();if(dialog.open)dialog.close();}});
    await render();
  }

  const applyTextStyle=(el,s={})=>{
    if(!el)return;
    el.className=el.className.split(' ').filter(x=>!x.startsWith('font-')&&!x.startsWith('size-')&&x!=='is-bold').concat(`font-${s.font||'sans'}`,`size-${s.size||'normal'}`,s.bold?'is-bold':'').join(' ');
    if(/^#[0-9a-f]{6}$/i.test(s.color||''))el.style.color=s.color;
    else el.style.removeProperty('color');
  };
  async function initProfile(){
    if(!$('#profile-name'))return;
    let profile=await loadContent('profile').catch(()=>null);
    const clampScale=v=>Math.max(10,Math.min(160,Number(v)||100));
    const render=()=>{
      if(!profile)return;
      $('#profile-name').textContent=profile.name||'';
      $('#profile-info').textContent=profile.info||'';
      $('#profile-statement').innerHTML=String(profile.statement||'').split('\n\n').map(x=>`<p>${esc(x)}</p>`).join('');
      if(profile.styles){applyTextStyle($('#profile-name'),profile.styles.name);applyTextStyle($('#profile-info'),profile.styles.info);applyTextStyle($('#profile-statement'),profile.styles.statement)}
      const img=$('#profile-image'),empty=$('#profile-photo-empty');
      if(profile.image){
        img.src=profile.image;img.hidden=false;if(empty)empty.hidden=true;
        const scale=clampScale(profile.photoScale ?? ({small:60,normal:85,large:100}[profile.photoSize]||100));
        img.style.setProperty('width',`${scale}%`,'important');img.style.setProperty('max-width','none','important');img.style.setProperty('max-height','none','important');img.style.setProperty('object-fit','contain','important');
      }else{img.hidden=true;if(empty)empty.hidden=false}
    };
    render();
    if(!$('#edit-button'))return;
    const syncScale=(fromNumber=false)=>{
      const r=$('#edit-photo-scale'),n=$('#edit-photo-scale-number');if(!r||!n)return;
      const v=clampScale(fromNumber?n.value:r.value);r.value=v;n.value=v;
    };
    $('#edit-photo-scale')?.addEventListener('input',()=>syncScale(false));
    $('#edit-photo-scale-number')?.addEventListener('input',()=>syncScale(true));
    const syncTextColor=(unit,fromHex=false)=>{
      const picker=$(`#${unit}-color`),hex=$(`#${unit}-color-hex`);if(!picker||!hex)return;
      if(fromHex){if(/^#[0-9a-f]{6}$/i.test(hex.value))picker.value=hex.value}
      else hex.value=picker.value.toUpperCase();
    };
    ['name','info','statement'].forEach(unit=>{
      $(`#${unit}-color`)?.addEventListener('input',()=>syncTextColor(unit,false));
      $(`#${unit}-color-hex`)?.addEventListener('input',()=>syncTextColor(unit,true));
    });
    $('#edit-button').onclick=()=>{
      profile=profile||{name:'',info:'',statement:'',image:'',photoScale:100,styles:{}};
      $('#edit-name').value=profile.name||'';$('#edit-info').value=profile.info||'';$('#edit-statement').value=profile.statement||'';
      const scale=clampScale(profile.photoScale ?? ({small:60,normal:85,large:100}[profile.photoSize]||100));
      if($('#edit-photo-scale'))$('#edit-photo-scale').value=scale;if($('#edit-photo-scale-number'))$('#edit-photo-scale-number').value=scale;
      ['name','info','statement'].forEach(u=>{const st=profile.styles?.[u]||{font:'sans',size:'normal',bold:false,color:'#161616'},color=/^#[0-9a-f]{6}$/i.test(st.color||'')?st.color:'#161616';if($(`#${u}-font`))$(`#${u}-font`).value=st.font;if($(`#${u}-size`))$(`#${u}-size`).value=st.size;if($(`#${u}-bold`))$(`#${u}-bold`).checked=!!st.bold;if($(`#${u}-color`))$(`#${u}-color`).value=color;if($(`#${u}-color-hex`))$(`#${u}-color-hex`).value=color.toUpperCase()});
      $('#editor').showModal();
    };
    $('#save-profile').onclick=async()=>{
      if(!await isAdmin())return;
      try{
        let image=profile?.image||'';const file=$('#edit-image').files?.[0];if(file)image=await uploadPublic(file,'profile');
        profile={name:$('#edit-name').value,info:$('#edit-info').value,statement:$('#edit-statement').value,photoScale:clampScale($('#edit-photo-scale-number')?.value||100),image,styles:{}};
        ['name','info','statement'].forEach(u=>{const entered=$(`#${u}-color-hex`)?.value||'',color=/^#[0-9a-f]{6}$/i.test(entered)?entered.toUpperCase():($(`#${u}-color`)?.value||'#161616').toUpperCase();profile.styles[u]={font:$(`#${u}-font`)?.value||'sans',size:$(`#${u}-size`)?.value||'normal',bold:!!$(`#${u}-bold`)?.checked,color}});
        await saveContent('profile',profile);render();$('#editor').close();
      }catch(err){alert('SAVE FAILED: '+err.message)}
    };
  }

  async function initCovers(){
    if(!$('#cover-photo'))return;let covers=await loadContent('covers').catch(()=>null)||{};
    const set=(img,src,empty)=>{if(src){img.src=src;img.hidden=false;if(empty)empty.hidden=true}else{img.removeAttribute('src');img.hidden=true;if(empty)empty.hidden=false}};
    const render=()=>{set($('#cover-photo'),covers.photo,$('#cover-photo-empty'));set($('#cover-drawing'),covers.drawing,$('#cover-drawing-empty'));set($('#photo-cover-preview'),covers.photo,null);set($('#drawing-cover-preview'),covers.drawing,null)};render();
    $('#edit-covers').onclick=()=>{$('#cover-editor').hidden=false;render();$('#cover-editor').scrollIntoView({behavior:'smooth'})};$('#close-cover-editor').onclick=()=>$('#cover-editor').hidden=true;
    $('#save-covers').onclick=async()=>{if(!await isAdmin())return;try{const pf=$('#photo-cover-file').files?.[0],df=$('#drawing-cover-file').files?.[0];if(pf)covers.photo=await uploadPublic(pf,'covers');if(df)covers.drawing=await uploadPublic(df,'covers');await saveContent('covers',covers);render();$('#cover-editor').hidden=true;$('#cover-status').textContent='SAVED TO SUPABASE'}catch(err){alert('SAVE FAILED: '+err.message)}};
    $('#reset-covers').onclick=async()=>{if(!await isAdmin()||!confirm('Remove both cover images?'))return;covers={};await saveContent('covers',covers);render()};
  }

  async function init(){
    try{
      authUI();await refreshAdminState();
      await Promise.allSettled([initGuestbook(),initProfile(),initCovers()]);
    } catch (error) {
      console.error('Supabase site initialization failed', error);
    } finally {
      if(!readyResolved){readyResolved=true;readyResolve(false)}
      siteReadyResolve?.(true);
      // Storage restoration can finish just after the first render. These
      // short rechecks allow the editor to unlock without a hard refresh.
      authRetryTimers.forEach(clearTimeout);
      authRetryTimers=[1200,3200].map(delay=>setTimeout(()=>scheduleAdminRefresh(),delay));
    }
  }
  // Supabase serializes auth events internally. Defer the UI refresh so it
  // never starts another Auth request inside the auth-state callback.
  sb.auth.onAuthStateChange((_,session)=>{
    cachedSession=session||null;
    cachedUser=session?.user||null;
    scheduleAdminRefresh();
  });
  addEventListener('focus', scheduleAdminRefresh, { passive:true });
  addEventListener('pageshow', scheduleAdminRefresh, { passive:true });
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
