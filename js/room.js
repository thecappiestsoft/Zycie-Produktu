/* Gra na własnych telefonach (dodatek): plansza zostaje na wspólnym ekranie, a drużyna głosuje nad swoim ruchem na telefonach.
   Telefon tylko prosi o ruch; o wszystkim decyduje wspólny ekran, który używa zwykłych funkcji gry.
   Bez otwartego pokoju ten plik z niczym się nie łączy. Połączenie: js/core/kapi-room.js (kopia modułu CappyRoom, nie zmieniać tutaj). */
"use strict";
const Room=(()=>{
  const KR=window.CappyRoom, HASH=location.hash, GONE=["ended","kicked","left","replaced"], VOTE=["answer","opt","bin"];
  let host=null, guest=null, opening=false, msg="", dlgKind="";
  let seq=Date.now(), key="", ref=null, votes={}, queued=false;   // wspólny ekran
  let last="", tab="ruch", mine=false, busy=false, hostLang="";    // telefon

  /* ---------- wspólne ---------- */
  function opts(){
    const q=new URLSearchParams(location.search), o={app:"zycieprodukt",lang,nicks:"generated"};
    if(!/^https?:$/.test(location.protocol)) o.joinUrl="https://app.cappysoft.pl/Zycie-Produktu/";
    if(/^\d+$/.test(q.get("broker")||"")){ o.brokers=["ws://127.0.0.1:"+q.get("broker")]; o.rtc=false; }  // testy: tools/room-test.js
    if(q.has("local")) o.local=true;                                                                        // karty jednej przeglądarki, bez internetu
    return o;
  }
  const problem=()=>KR?KR.support():"unsupported";
  const say=t=>{ msg=t||""; document.querySelectorAll("[data-roommsg]").forEach(e=>{e.textContent=msg;}); };
  const err=e=>say(KR?KR.errorText(e,lang):"CappyRoom");
  /** Dane z sieci trafiają do szablonów HTML, więc znaki, które mogłyby otworzyć znacznik albo atrybut, zamieniamy na zwykłe cudzysłowy. */
  const plain=s=>s.replace(/[<>"]/g,c=>({"<":"‹",">":"›",'"':"”"}[c]));
  const safe=o=>typeof o==="string"?plain(o):Array.isArray(o)?o.map(safe):o&&typeof o==="object"?Object.fromEntries(Object.entries(o).map(([k,v])=>[plain(k),safe(v)])):o;
  function windowed(kind,title,fill){
    const d=document.createElement("dialog"); d.className="room-dlg";
    d.innerHTML=`<div class="dlg-head"><h2>${title}</h2><button class="btn small" type="button">${tr("Zamknij","Close")}</button></div><div class="dlg-body"><div class="kr"></div></div>`;
    document.body.append(d); const ui=fill(d.querySelector(".kr"),d); dlgKind=kind;
    d.querySelector(".btn").onclick=()=>d.close(); d.onclose=()=>{ ui.destroy(); d.remove(); dlgKind=""; }; d.showModal();
  }

  /* ---------- wspólny ekran ---------- */
  const seatOf=p=>{ const m=/^t([0-4])$/.exec(p&&p.team||""); return m?+m[1]:-1; };
  const team=i=>host?host.people.filter(p=>p.online&&!p.pilot&&seatOf(p)===i):[];
  const phones=n=>lang==="en"?`${n} ${n===1?"phone":"phones"}`:`${n} ${n===1?"telefon":n%10>1&&n%10<5&&(n%100<12||n%100>14)?"telefony":"telefonów"}`;
  function showCode(){
    if(!host) return open();
    windowed("code",tr("Dołącz telefonem","Join with a phone"),(el,d)=>{
      const a=KR.ui.host(el,host,{lang}), x=document.createElement("details");
      x.innerHTML=`<summary>${tr("Osoby i drużyny","People and teams")}</summary><div class="kr"></div>`; d.querySelector(".dlg-body").append(x);
      const b=KR.ui.people(x.querySelector(".kr"),host,{lang,teams:true}); return {destroy(){a.destroy();b.destroy();}};
    });
  }
  async function open(){
    if(opening) return; if(problem()) return err(problem()); opening=true; say(tr("Otwieram pokój…","Opening the room…"));
    try{ useHost(await KR.create(opts())); say(""); showCode(); }catch(e){ err(e); } opening=false;
  }
  function useHost(h){
    host=h; h.on("people status",()=>{ settle(); bar(); publish(); }); h.on("message",ask);
    h.on("end",()=>{ host=null; votes={}; document.querySelectorAll(".room-dlg").forEach(d=>d.close()); render(); });
    if(!S && h.hostData && h.hostData.play && saved){ S=saved; } render();
  }
  function teams(){
    const list=(S?S.players:setup.players).map((p,i)=>({id:"t"+i,name:(p.name||"").trim()||`${tr("Gracz","Player")} ${i+1}`,color:COLORS[i]}));
    if(JSON.stringify(host.teams.map(t=>[t.id,t.name]))!==JSON.stringify(list.map(t=>[t.id,t.name]))) host.setTeams(list,"auto");
  }
  /** Nowy krok gry unieważnia głosy oddane w poprzednim. */
  function step(){
    const t=S&&S.tp, k=S?[S.phase,S.turnNo,t&&t.stage,t&&t.sub,t&&t.done,t&&t.binAnswered].join():"";
    if(k!==key||ref!==S){ key=k; ref=S; seq++; votes={}; }
  }
  /** Co drużyna może teraz wybrać. Zwraca funkcję wykonującą ruch albo null. */
  function move(a,v){
    const t=S&&S.phase==="play"&&S.tp; if(!t) return null; const p=S.players[S.cur];
    if(a==="answer") return t.sub==="quiz"&&t.order.includes(v)?()=>act_answer(v):null;
    if(a==="bin") return t.sub==="bin"&&!t.binAnswered&&t.binOrder.includes(v)?()=>act_bin(v):null;
    if(a==="drawevent") return t.sub==="draw"?act_drawevent:null;
    if(a==="endturn") return t.done?endTurn:null;
    if(a==="opt"){ if(t.done||["quiz","draw","bin"].includes(t.sub)) return null; const o=optsFor(t.stage,p).find(x=>x.id===v); return o&&!o.disabled?()=>act_opt(v):null; }
    return null;
  }
  function ask(m){
    const d=m.data&&typeof m.data==="object"?m.data:{}; if(m.type!=="act") return m.reject("invalid"); step();
    if(!S||S.phase!=="play"||seatOf(m.person)!==S.cur||d.q!==seq) return m.reject("closed");
    const run=move(d.a,d.v); if(!run) return m.reject("invalid"); m.reply(true);
    if(!VOTE.includes(d.a)) return run();
    votes[m.person.id]={a:d.a,v:d.v}; settle(); bar(); publish();
  }
  const tally=()=>{ const on=host&&S&&S.phase==="play"?team(S.cur):[]; return {of:on.length,n:on.filter(p=>votes[p.id]).length}; };
  /** Gdy zagłosowały wszystkie telefony drużyny (albo klasa kończy głosowanie), wygrywa większość, a remis rozstrzyga los. */
  function settle(now){
    step(); const t=tally(), all=Object.values(votes); if(!all.length||!(now||t.of&&t.n>=t.of)) return;
    const c=new Map(); all.forEach(x=>{ const k=JSON.stringify([x.a,x.v]); c.set(k,(c.get(k)||0)+1); });
    const top=Math.max(...c.values()), best=[...c].filter(x=>x[1]===top), [a,v]=JSON.parse(best[Math.floor(Math.random()*best.length)][0]), run=move(a,v);
    votes={}; if(run) run();
  }
  function barHTML(){
    if(!host||!S||S.phase!=="play"||!S.tp) return ""; const t=tally(), vote=!S.tp.done&&S.tp.sub!=="draw";
    if(!t.of) return tr("Ta drużyna nie ma teraz telefonu. Decydujcie na tym ekranie.","This team has no phone right now. Decide on this screen.");
    if(!vote) return tr("Dalej prowadzi telefon drużyny albo ten ekran.","Continue on the team's phone or on this screen.");
    return `<b>${tr("Głosy drużyny","Team votes")}: ${t.n}/${t.of}</b>${t.n?` <button class="btn small" type="button" data-act="roomnow">${tr("Rozstrzygnij teraz","Decide now")}</button>`:""} <span>${tr("Kliknięcie karty tutaj decyduje za drużynę.","Clicking a card here decides for the team.")}</span>`;
  }
  function bar(){ const e=document.getElementById("votebar"); if(e) e.innerHTML=host?barHTML():guestBar(); const b=document.querySelector("[data-act=roomcode] .n"); if(b&&host) b.textContent=host.online; seats(); }
  function seats(){ document.querySelectorAll("[data-seat]").forEach(e=>{ e.textContent=host?phones(team(+e.dataset.seat).length):""; }); }

  function publish(){ if(!host||queued) return; queued=true; queueMicrotask(()=>{ queued=false; if(host) send(); }); }
  function send(){
    step(); teams(); host.setHostData(S?{play:1}:null); if(!S) return host.setState({lang,seq,g:null});
    const used=new Set(S.players.map(p=>p.productId)), g=Object.assign({},S,{customSnap:(S.customSnap||[]).filter(c=>used.has(c.id)),log:S.log.slice(0,10)}), t=tally();
    host.setState({lang,seq,g,n:t.n,of:t.of});
    for(const p of host.people){ const v=votes[p.id]; host.setData(p.id,{seq,seat:seatOf(p),a:v?v.a:null,v:v?v.v:null}); }
  }

  /* ---------- telefon ---------- */
  const seat=()=>guest&&guest.data&&Number.isInteger(guest.data.seat)?guest.data.seat:-1;
  const over=()=>GONE.includes(guest.status);
  const myTurn=()=>!!S&&S.phase==="play"&&S.cur===seat();
  function showJoin(){ if(problem()) return err(problem()); windowed("join",tr("Mam kod pokoju","I have a room code"),(el,d)=>KR.ui.join(el,opts(),{lang,onJoin:r=>{ d.close(); useGuest(r); }})); }
  function useGuest(r){ guest=r; S=null; last=""; document.body.classList.add("is-guest"); r.on("state data status end",compose); compose(); render(); }
  function compose(){
    const s=guest.state||{}, k=over()?"over":JSON.stringify([s.seq,s.g,seat()]);
    if(s.lang&&s.lang!==hostLang){ hostLang=s.lang; if(["pl","en"].includes(s.lang)&&s.lang!==lang){ lang=s.lang; last=""; } }
    if(k===last) return decorate(); last=k;
    const old=S; S=over()||!s.g?null:safe(s.g); const my=myTurn();
    if(my&&!mine||S&&(!old||old.phase!==S.phase)){ tab="ruch"; if(my&&navigator.vibrate) try{ navigator.vibrate(120); }catch(e){} }
    const step2=!old||!S||old.phase!==S.phase||old.turnNo!==S.turnNo||(old.tp||{}).sub!==(S.tp||{}).sub||(old.tp||{}).done!==(S.tp||{}).done;
    mine=my; const y=scrollY; render(); scrollTo(0,step2&&tab==="ruch"?0:y);
  }
  function request(a,v){
    if(busy||!S) return; busy=true; say(""); document.body.classList.add("is-busy"); const done=()=>{ busy=false; document.body.classList.remove("is-busy"); };
    guest.send("act",{a,v,q:(guest.state||{}).seq}).then(done,e=>{ done(); say(e&&e.detail==="closed"||e&&e.code==="closed"?tr("Ten krok już się skończył.","That step is already over."):KR.errorText(e,lang)); });
  }
  function guestBar(){
    const s=guest.state||{}, d=guest.data||{}; if(!S||S.phase!=="play") return "";
    if(!myTurn()) return tr("To ruch innej drużyny. Możesz przejrzeć swój produkt i planszę.","It is another team's turn. You can look at your product and the board.");
    if(S.tp.done||S.tp.sub==="draw") return ""; const n=+s.n||0, of=+s.of||0, voted=d.seq===s.seq&&d.a!=null;
    return voted?`<b>${tr("Głos oddany.","Vote sent.")}</b> ${tr(`Zagłosowało ${n} z ${of}. Możesz jeszcze zmienić zdanie.`,`${n} of ${of} have voted. You can still change your mind.`)}`:of>1?tr("Wybierz kartę. Decyduje większość drużyny.","Pick a card. The team's majority decides."):"";
  }
  /** Po zwykłym narysowaniu tury: cudze przyciski gasną, a własny głos jest zaznaczony. */
  function decorate(){
    if(!guest||!S) return; const d=guest.data||{}, on=myTurn(), my=on&&d.seq===(guest.state||{}).seq?d:{};
    document.querySelectorAll(".turn-body [data-act]").forEach(b=>{ const a=b.dataset.act;
      if(!VOTE.includes(a)){ b.hidden=!on; return; } if(!on) b.disabled=true;
      b.classList.toggle("voted",a===my.a&&String(my.v)===(b.dataset.a??b.dataset.opt??b.dataset.k)); });
    bar();
  }
  function setTab(k){ tab=k; document.body.dataset.tab=k; document.querySelectorAll("[data-act=roomtab]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.t===k)); scrollTo(0,0); }
  function navHTML(){
    const X=[["ruch",tr("Ruch","Move")],["produkt",tr("Produkt","Product")],["gracze",tr("Gracze","Players")],["plansza",tr("Plansza","Board")]];
    return `<nav class="phnav" aria-label="${tr("Części gry","Parts of the game")}">${X.map(([k,l])=>`<button type="button" data-act="roomtab" data-t="${k}" aria-pressed="${tab===k}">${l}</button>`).join("")}</nav>`;
  }
  function waiting(){
    const o=over(), me=guest.me||{}, t=(guest.teams||[]).find(x=>x.id===me.team);
    view.innerHTML=`<section class="panel room-wait"><h2>${o?(guest.status==="replaced"?esc(KR.errorText("replaced",lang)):tr("Pokój jest zamknięty","The room is closed")):tr("Jesteś w pokoju","You are in the room")}</h2>
      ${o?"":`${t?`<p>${tr("Twoja drużyna","Your team")}: <b>${esc(t.name)}</b></p>`:""}<p>${tr("Gra zacznie się na wspólnym ekranie. Tutaj zobaczysz swój produkt i wybierzesz decyzje drużyny.","The game starts on the shared screen. Here you will see your product and choose your team's decisions.")}</p>`}
      <div><button class="btn" type="button" data-act="roomleave">${tr("Wyjdź z pokoju","Leave the room")}</button></div></section>`;
  }
  function leave(){ try{ guest.leave(); }catch(e){} history.replaceState(null,"",location.pathname+location.search); location.reload(); }

  /* ---------- miejsca w widokach gry ---------- */
  /** Pasek górny telefonu: drużyna i jedno menu zamiast rzędu przycisków. */
  function guestChrome(){
    if(!guest) return; const p=S&&S.players[seat()];
    document.getElementById("brandText").innerHTML=`<h1>${p?`<span class="dot" style="background:${p.color}"></span> ${esc(p.name)}`:tr("Życie Produktu","Product Life")}</h1>`;
    const top=document.getElementById("topActions"), opened=!!top.querySelector("details[open]"), more=top.innerHTML;
    top.innerHTML=`<details class="phmenu"${opened?" open":""}><summary class="btn small">Menu</summary><div>${more}<button class="btn small" type="button" data-act="roomleave">${tr("Wyjdź z pokoju","Leave the room")}</button></div></details>`;
  }
  /** Telefon zamiast render(): zwraca true, gdy narysował ekran sam. */
  function guestRender(){
    if(!guest) return false; const p=S&&S.players[seat()];
    document.body.dataset.tab=tab; document.body.dataset.phase=S&&p?S.phase:"lobby";
    if(!p){ waiting(); return true; }
    if(S.phase==="draw"){ view.innerHTML=`<div class="stack"><div><h2>${tr("Wasz produkt","Your product")}</h2><p class="muted">${tr("Liczby to żetony CO₂ za etapy. Zaraz zaczniecie grę na wspólnym ekranie.","The numbers are CO₂ tokens for each stage. The game is about to start on the shared screen.")}</p></div>${productCard(prodById(p.productId),p)}</div>`; return true; }
    if(S.phase==="end"){ renderEnd(); view.querySelectorAll(".endrow").forEach(e=>e.remove()); return true; }
    renderGame(); view.querySelector(".side").insertAdjacentHTML("beforeend",`<section class="myprod">${productCard(prodById(p.productId),p)}</section>`); view.insertAdjacentHTML("beforeend",navHTML()); decorate(); return true;
  }
  const turnBar=()=>host||guest?`<div class="votebar" id="votebar" role="status">${host?barHTML():guestBar()}</div>${guest?`<p class="msg err" data-roommsg>${esc(msg)}</p>`:""}`:"";
  const topHTML=()=>host?`<button class="btn small" type="button" data-act="roomcode">${tr("Telefony","Phones")}: <b>${esc(host.displayCode)}</b> · <span class="n">${host.online}</span></button>`:"";
  const setupHTML=()=>`<div class="field roomset"><label>${tr("Telefony (dodatek)","Phones (optional)")}</label>
    <p class="note">${tr("Plansza zostaje na tym ekranie, a każda drużyna głosuje nad swoim ruchem na telefonach. Do jednej drużyny może dołączyć kilka osób. Pokój potrzebuje internetu, nie wymaga kont ani nazwisk.","The board stays on this screen and each team votes on its move on phones. Several people can join one team. The room needs the internet; no accounts or surnames.")}</p>
    <div class="roomrow"><button class="btn small" type="button" data-act="roomcode">${host?`${tr("Pokaż kod","Show the code")}: ${esc(host.displayCode)}`:tr("Otwórz pokój","Open a room")}</button>${host?"":`<button class="btn small" type="button" data-act="roomjoin">${tr("Mam kod pokoju","I have a room code")}</button>`}</div>
    ${host?`<div class="roomrow">${setup.players.map((p,i)=>`<span class="badge"><span class="dot" style="background:${COLORS[i]}"></span> <span data-seat="${i}">${phones(team(i).length)}</span></span>`).join("")}</div>`:""}
    <p class="msg" role="status" data-roommsg>${esc(msg)}</p></div>`;
  /** Kliknięcie: true, gdy obsłużył je pokój (na telefonie żaden ruch nie trafia do lokalnej gry). */
  function click(a,b){
    if(a==="roomcode"){ showCode(); return true; } if(a==="roomjoin"){ showJoin(); return true; } if(a==="roomnow"){ settle(true); return true; }
    if(a==="roomtab"){ setTab(b.dataset.t); return true; } if(a==="roomleave"){ leave(); return true; }
    if(!guest||["lang","theme","rules","cards","closedlg"].includes(a)) return false;
    if(["answer","opt","bin","drawevent","endturn"].includes(a)) request(a,a==="answer"?+b.dataset.a:a==="opt"?b.dataset.opt:a==="bin"?b.dataset.k:null);
    return true;
  }
  async function boot(){
    if(problem()) return;
    try{ const h=await KR.resumeHost(opts()); if(h) return useHost(h); const g=await KR.resumeJoin(opts()); if(g) return useGuest(g); }catch(e){ err(e); }
    if(KR.parseJoin(HASH)){ history.replaceState(null,"",location.pathname+location.search+HASH); showJoin(); }
  }
  return {boot,publish,guestChrome,guestRender,turnBar,topHTML,setupHTML,click,
    get host(){return host;}, get guest(){return guest;}, get votes(){return votes;}, get seq(){return seq;}, seat};
})();
