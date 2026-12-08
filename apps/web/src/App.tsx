import { useEffect, useMemo, useState } from "react";

type User = { id: string; telegramId?: string | null; firstName?: string; username?: string; phone?: string | null; role: string; adminCredential?: { username: string; enabled: boolean } | null };
type Tournament = { id: string; title: string; description?: string; startsAt: string; endsAt?: string | null; capacity: number; registered: number; available: number; status: string };
type Registration = { id: string; tournamentId: string; phone?: string | null; user?: User; tournament: Tournament; createdAt: string };
declare global { interface Window { Telegram?: { WebApp?: { initData?: string; ready: () => void; expand: () => void } } } }
const API = "";
const roles = ["ADMIN", "STAFF", "USER"] as const;
const date = (s:string) => new Date(s).toLocaleString("ru-RU",{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Moscow"});
const toMoscowInput = (s?:string|null) => s ? new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(s)).replace(" ","T") : "";
const fromMoscowInput = (s:string) => new Date(`${s}:00+03:00`).toISOString();
const statusLabel = (status:string) => status === "OPEN" ? "Регистрация открыта" : status === "CLOSED" ? "Регистрация закрыта" : status === "CANCELLED" ? "Отменён" : "Завершён";
const countdownParts = (startsAt:string, now:number) => {
  const diff = Math.max(0, new Date(startsAt).getTime() - now);
  const total = Math.floor(diff / 1000);
  return { days: Math.floor(total / 86400), hours: Math.floor((total % 86400) / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60, started: diff === 0 };
};
const pad2 = (n:number) => String(n).padStart(2, "0");
export default function App() {
  const [tournaments,setTournaments] = useState<Tournament[]>([]);
  const [clockNow,setClockNow] = useState(Date.now());
  const [token,setToken] = useState(sessionStorage.getItem("all82in_token") || "");
  const [adminToken,setAdminToken] = useState(sessionStorage.getItem("all82in_admin_token") || "");
  const [secretPanel,setSecretPanel] = useState(false);
  const [logoTaps,setLogoTaps] = useState(0);
  const [adminUsername,setAdminUsername] = useState("");
  const [adminPassword,setAdminPassword] = useState("");
  const [bootstrapSecret,setBootstrapSecret] = useState("");
  const [user,setUser] = useState<User|null>(null);
  const [adminUser,setAdminUser] = useState<User|null>(null);
  const [message,setMessage] = useState("");
  const [tab,setTab] = useState("tournaments");
  const [mine,setMine] = useState<Registration[]>([]);
  const [adminRows,setAdminRows] = useState<Registration[]>([]);
  const [adminTournaments,setAdminTournaments] = useState<Tournament[]>([]);
  const [archivedTournaments,setArchivedTournaments] = useState<Tournament[]>([]);
  const [expandedArchiveId,setExpandedArchiveId] = useState("");
  const [expandedAdminTournamentId,setExpandedAdminTournamentId] = useState("");
  const [registrationTournament,setRegistrationTournament] = useState<Tournament|null>(null);
  const [registrationPhone,setRegistrationPhone] = useState("");
  const [users,setUsers] = useState<User[]>([]);
  const [busy,setBusy] = useState(false);
  const [title,setTitle] = useState("");
  const [description,setDescription] = useState("");
  const [startsAt,setStartsAt] = useState("");
  const [endsAt,setEndsAt] = useState("");
  const [capacity,setCapacity] = useState("30");
  const [editing,setEditing] = useState("");
  const [editStatus,setEditStatus] = useState("OPEN");

  async function loadTournaments() {
    try { const r=await fetch(`${API}/api/tournaments`); if(!r.ok) throw new Error("Не удалось загрузить турниры"); setTournaments(await r.json()); }
    catch(e:any) { setMessage(e.message); }
  }
  function clearPlayerSession() {
    sessionStorage.removeItem("all82in_token");
    setToken("");
    setUser(null);
    setMine([]);
  }
  function clearAdminSession() {
    sessionStorage.removeItem("all82in_admin_token");
    setAdminToken("");
    setAdminUser(null);
  }
  async function authWithTelegram() {
    const initData = window.Telegram?.WebApp?.initData || "";
    if (!initData) { setMessage("Откройте приложение через Telegram, чтобы войти и записаться на турнир."); return; }
    try {
      const r=await fetch(`${API}/api/auth/telegram`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({initData})});
      const d=await r.json();
      if(!r.ok || !d.token) throw new Error(d.error || "Не удалось войти через Telegram");
      sessionStorage.setItem("all82in_token",d.token); setToken(d.token); setUser(d.user); setMessage("");
    } catch(e:any) { clearPlayerSession(); setMessage(e.message || "Ошибка авторизации Telegram"); }
  }
  async function request(url:string,method="GET",body?:any) {
    const protectedAdmin = url.startsWith("/api/admin/") && !["/api/admin/login","/api/admin/bootstrap"].includes(url);
    const activeToken = protectedAdmin ? adminToken : token;
    if(!activeToken) throw new Error(protectedAdmin ? "Войдите в административную панель." : "Откройте приложение через Telegram для авторизации.");
    const r=await fetch(`${API}${url}`,{method,headers:{"Authorization":`Bearer ${activeToken}`,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const d=await r.json().catch(()=>({}));
    if(r.status===401 && protectedAdmin) { clearAdminSession(); throw new Error("Административная сессия завершена. Войдите повторно."); }
    if(r.status===401 && !protectedAdmin) { clearPlayerSession(); throw new Error("Сессия истекла. Повторно откройте приложение в Telegram."); }
    if(!r.ok) throw new Error(d.error || "Ошибка запроса");
    return d;
  }
  async function loadMine() { try { setMine(await request("/api/my/registrations")); } catch(e:any) { setMessage(e.message); } }
  async function loadAdmin() { try { const [r,u,t,a]=await Promise.all([request("/api/admin/registrations"),request("/api/admin/users"),request("/api/admin/tournaments"),request("/api/admin/tournaments/archive")]); setAdminRows(r); setUsers(u); setAdminTournaments(t); setArchivedTournaments(a); } catch(e:any) { setMessage(e.message); } }
  useEffect(() => {
    const clock = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(clock);
  }, []);
  useEffect(() => {
    window.Telegram?.WebApp?.ready(); window.Telegram?.WebApp?.expand();
    loadTournaments();
    if (window.Telegram?.WebApp?.initData) authWithTelegram();
    else if (token) fetch("/api/me",{headers:{Authorization:`Bearer ${token}`}}).then(r=>r.ok?r.json():Promise.reject()).then(d=>setUser(d.user)).catch(()=>clearPlayerSession());
    if (adminToken) fetch("/api/me",{headers:{Authorization:`Bearer ${adminToken}`}}).then(r=>r.ok?r.json():Promise.reject()).then(d=>{if(d.adminSession){setAdminUser(d.user);}else{clearAdminSession();}}).catch(()=>clearAdminSession());
  },[]);
  const isAdmin = !!adminToken && !!adminUser && ["OWNER","ADMIN","STAFF"].includes(adminUser.role);
  const isOwner = adminUser?.role === "OWNER";
  useEffect(() => { if (isAdmin) loadAdmin(); }, [isAdmin]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      loadTournaments();
      if (isAdmin) loadAdmin();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isAdmin]);
  const openCount = useMemo(()=>tournaments.filter(t=>t.status==="OPEN").length,[tournaments]);
  function openRegistration(t:Tournament) { setRegistrationTournament(t); setRegistrationPhone(user?.phone || ""); }
  async function register(e:React.FormEvent) {
    e.preventDefault(); if (!registrationTournament) return;
    setBusy(true);
    try {
      await request(`/api/tournaments/${registrationTournament.id}/register`,"POST",{phone:registrationPhone});
      setRegistrationTournament(null); setRegistrationPhone(""); setMessage("Вы зарегистрированы! Контактный номер сохранён.");
      await loadTournaments(); await loadMine(); if(isAdmin) await loadAdmin();
    } catch(e:any) { setMessage(e.message); } finally { setBusy(false); }
  }
  async function cancel(id:string) { setBusy(true); try { await request(`/api/tournaments/${id}/register`,"DELETE"); setMessage("Регистрация отменена"); await loadTournaments(); await loadMine(); } catch(e:any) { setMessage(e.message); } finally { setBusy(false); } }
  function resetForm(){setTitle("");setDescription("");setStartsAt("");setEndsAt("");setCapacity("30");setEditing("");setEditStatus("OPEN");}
  async function saveTournament(e:React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      if (!startsAt || !endsAt) throw new Error("Укажите время начала и окончания турнира.");
      const startIso = fromMoscowInput(startsAt);
      const endIso = fromMoscowInput(endsAt);
      if (new Date(endIso) <= new Date(startIso)) throw new Error("Время окончания должно быть позже времени начала.");
      const body={title,description,startsAt:startIso,endsAt:endIso,capacity:Number(capacity)};
      if(editing) await request(`/api/admin/tournaments/${editing}`,"PATCH",{...body,status:editStatus});
      else await request("/api/admin/tournaments","POST",body);
      resetForm(); await loadTournaments(); await loadAdmin(); setMessage("Турнир сохранён.");
    } catch(e:any) { setMessage(e.message); } finally { setBusy(false); }
  }
  function beginEdit(t:Tournament){setEditing(t.id);setTitle(t.title);setDescription(t.description||"");setStartsAt(toMoscowInput(t.startsAt));setEndsAt(toMoscowInput(t.endsAt));setCapacity(String(t.capacity));setEditStatus(t.status);setTab("admin");}
  async function deleteTournament(t:Tournament){
    const confirmed = window.confirm(`Удалить турнир «${t.title}»? Вместе с ним будут безвозвратно удалены все регистрации участников. Это действие нельзя отменить.`);
    if(!confirmed)return;
    setBusy(true);
    try {
      await request(`/api/admin/tournaments/${t.id}`,"DELETE");
      if(editing===t.id)resetForm();
      await loadTournaments(); await loadAdmin();
      setMessage(`Турнир «${t.title}» и его регистрации удалены.`);
    } catch(e:any) { setMessage(e.message); } finally { setBusy(false); }
  }
  async function setRole(id:string,role:string){try{await request(`/api/admin/users/${id}/role`,"PATCH",{role});await loadAdmin();setMessage("Роль обновлена.");}catch(e:any){setMessage(e.message);}}
  async function adminLogin(e:React.FormEvent){
    e.preventDefault();
    try {
      const r=await fetch(`${API}/api/admin/login`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:adminUsername,password:adminPassword})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok || !d.token) throw new Error(d.error || "Не удалось войти в админку");
      sessionStorage.setItem("all82in_admin_token",d.token);setAdminToken(d.token);setAdminUser(d.user);setSecretPanel(false);setAdminPassword("");setTab("admin");setMessage("Вход в управление выполнен.");
    } catch(e:any) { setMessage(e.message || "Ошибка входа в админку"); }
  }
  async function bootstrapOwner(e:React.FormEvent){
    e.preventDefault();
    try {
      const r=await fetch(`${API}/api/admin/bootstrap`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret:bootstrapSecret,username:adminUsername,password:adminPassword})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(d.error || "Не удалось выполнить первичную настройку");
      setBootstrapSecret("");setMessage("Первичный владелец назначен. Теперь войдите с созданными логином и паролем. Затем удалите OWNER_BOOTSTRAP_SECRET в Render.");
    } catch(e:any) { setMessage(e.message || "Ошибка первичной настройки"); }
  }
  async function logoutAdmin(){try{await request("/api/admin/logout","POST");}catch{}clearAdminSession();setTab("tournaments");setMessage("Вы вышли из управления.");}
  async function configureCredentials(id:string){const username=window.prompt("Логин для администратора (4–32 символа):");if(!username)return;const password=window.prompt("Новый пароль (не менее 12 символов):");if(!password)return;try{await request(`/api/admin/users/${id}/credentials`,"POST",{username,password});await loadAdmin();setMessage("Доступ в админку настроен.");}catch(e:any){setMessage(e.message);}}
  async function transferOwner(id:string){if(!window.confirm("Передать этому пользователю владение клубом? Ваши административные сессии будут завершены."))return;try{await request("/api/admin/transfer-owner","POST",{userId:id});await logoutAdmin();setMessage("Владение передано.");}catch(e:any){setMessage(e.message);}}
  async function removeRegistration(id:string){try{await request(`/api/admin/registrations/${id}`,"DELETE");await loadAdmin();await loadTournaments();}catch(e:any){setMessage(e.message);}}
  async function addRegistration(tournamentId:string,telegramId:string,phone:string){try{await request("/api/admin/registrations","POST",{tournamentId,telegramId,phone});await loadAdmin();await loadTournaments();setMessage("Участник добавлен.");}catch(e:any){setMessage(e.message);}}
  return <main className="shell">
    <header><div className="brandmark" onClick={()=>{const n=logoTaps+1;setLogoTaps(n);if(n>=10){setSecretPanel(true);setLogoTaps(0);}}} title="ALL 82 in">82</div><div><div className="brand">ALL 82 in</div><div className="sub">POKER CLUB · SIMFEROPOL</div></div><span className="status">CLUB</span></header>
    <section className="hero"><p className="eyebrow">WELCOME TO THE TABLE</p><h1>Игра начинается<br/><em>с регистрации.</em></h1><p className="intro">Расписание турниров, регистрация участников и сервис клуба ALL 82 in.</p></section>
    {secretPanel && <section className="cards"><article className="tournament"><div className="line"><span className="eyebrow">PRIVATE ACCESS</span><button className="secondary compact" onClick={()=>setSecretPanel(false)}>Закрыть</button></div><h2>Вход в управление</h2><p>Общий доступ клуба: войти может любой пользователь Telegram, знающий логин и пароль администратора. Привязка к Telegram ID не требуется.</p><form className="adminForm" onSubmit={adminLogin}><label>Логин<input required autoComplete="username" value={adminUsername} onChange={e=>setAdminUsername(e.target.value)}/></label><label>Пароль<input required type="password" autoComplete="current-password" value={adminPassword} onChange={e=>setAdminPassword(e.target.value)}/></label><button className="primary">Войти</button></form>{!token&&<p>Для входа в админку Telegram-авторизация не требуется. Используйте общий логин и пароль клуба.</p>}<details><summary>Первичная настройка владельца</summary><p>Используйте только один раз. После настройки удалите OWNER_BOOTSTRAP_SECRET из переменных окружения сервера.</p><form className="adminForm" onSubmit={bootstrapOwner}><label>Одноразовый секрет<input required type="password" value={bootstrapSecret} onChange={e=>setBootstrapSecret(e.target.value)}/></label><label>Логин владельца<input required value={adminUsername} onChange={e=>setAdminUsername(e.target.value)}/></label><label>Пароль владельца<input required type="password" value={adminPassword} onChange={e=>setAdminPassword(e.target.value)}/></label><button className="primary">Назначить владельцем</button></form></details></article></section>}
    <nav>
      <button className={tab==="tournaments"?"active":""} onClick={()=>setTab("tournaments")}>Турниры <small>{openCount}</small></button>
      <button className={tab==="mine"?"active":""} onClick={()=>{setTab("mine");loadMine();}}>Мои регистрации</button>
      <button className={tab==="profile"?"active":""} onClick={()=>setTab("profile")}>Профиль</button>
      <button className={tab==="concierge"?"active":""} onClick={()=>setTab("concierge")}>Консьерж</button>
      {isAdmin && <button className={tab==="admin"?"active":""} onClick={()=>{setTab("admin");loadAdmin();}}>Управление</button>}
    </nav>
    {message && <div className="notice"><span>{message}</span><button onClick={()=>setMessage("")}>×</button></div>}
    {registrationTournament && <div className="modalBackdrop" role="presentation"><article className="registrationModal" role="dialog" aria-modal="true" aria-labelledby="registration-title"><div className="line"><span className="eyebrow">TOURNAMENT REGISTRATION</span><button type="button" className="secondary compact" onClick={()=>setRegistrationTournament(null)}>Закрыть</button></div><h2 id="registration-title">{registrationTournament.title}</h2><p>Для завершения регистрации укажите контактный номер телефона. Администрация клуба сможет связаться с вами по вопросам турнира.</p><form className="adminForm" onSubmit={register}><label>Номер телефона *<input type="tel" required autoComplete="tel" inputMode="tel" pattern="[+]?[0-9 ().-]{10,24}" value={registrationPhone} onChange={e=>setRegistrationPhone(e.target.value)} placeholder="+7 999 123-45-67" /></label><small className="formHint">Укажите номер с кодом страны, например +7 999 123-45-67.</small><div className="actions"><button className="primary" disabled={busy}>Подтвердить регистрацию</button><button type="button" className="secondary" disabled={busy} onClick={()=>setRegistrationTournament(null)}>Отмена</button></div></form></article></div>}
    {tab==="tournaments" && <section className="cards">{tournaments.length===0?<div className="empty">Пока нет опубликованных турниров. Следите за расписанием клуба.</div>:tournaments.map(t=><article className="tournament" key={t.id}>
      <div className="line"><span className="eyebrow">TOURNAMENT</span><span className="pill">{t.status==="OPEN"?"Регистрация открыта":t.status==="CANCELLED"?"Отменён":t.status==="FINISHED"?"Завершён":"Регистрация закрыта"}</span></div>
      <h2>{t.title}</h2><p>{t.description||"Турнир клуба ALL 82 in"}</p>
      {new Date(t.startsAt).getTime() > clockNow ? (() => { const c = countdownParts(t.startsAt, clockNow); return <div className="countdown" aria-live="off"><span className="countdown-label">ДО НАЧАЛА ТУРНИРА</span><div className="countdown-values"><div><strong>{c.days}</strong><small>дней</small></div><b>:</b><div><strong>{pad2(c.hours)}</strong><small>часов</small></div><b>:</b><div><strong>{pad2(c.minutes)}</strong><small>минут</small></div><b>:</b><div><strong>{pad2(c.seconds)}</strong><small>секунд</small></div></div></div>; })() : <div className="countdown countdown-started"><span className="countdown-label">ТУРНИР УЖЕ НАЧАЛСЯ</span></div>}
      <div className="meta"><span>Начало: {date(t.startsAt)}<br/>Окончание: {t.endsAt?date(t.endsAt):"не задано"}</span><span>{t.available} свободно / {t.capacity} мест</span></div>
      <button className="primary" disabled={busy||!token||t.status!=="OPEN"||t.available<=0} onClick={()=>openRegistration(t)}>{!token?"Войдите через Telegram":t.available<=0?"Свободных мест нет":t.status!=="OPEN"?"Регистрация закрыта":"Зарегистрироваться"}</button>
      {isAdmin&&<button className="secondary" onClick={()=>beginEdit(t)}>Изменить турнир</button>}
    </article>)}</section>}
    {tab==="mine" && <section className="cards">{!token?<div className="empty">Откройте Mini App через Telegram, чтобы увидеть свои регистрации.</div>:mine.length===0?<div className="empty">У вас пока нет регистраций.</div>:mine.map(r=><article className="tournament" key={r.id}><span className="eyebrow">ВАША РЕГИСТРАЦИЯ</span><h2>{r.tournament.title}</h2><p>{date(r.tournament.startsAt)}</p><button className="secondary" disabled={busy} onClick={()=>cancel(r.tournamentId)}>Отменить регистрацию</button></article>)}</section>}
    {tab==="profile" && <section className="cards"><article className="tournament"><span className="eyebrow">MEMBER PROFILE</span><h2>{user?.firstName||"Участник ALL 82 in"}</h2><p>{user?.username?`@${user.username}`:"Профиль участника клуба"}</p><div className="meta"><span>Статус доступа</span><strong>{user?.role||"Не авторизован"}</strong></div>{!user&&<button className="primary" onClick={authWithTelegram}>Войти через Telegram</button>}</article></section>}
    {tab==="concierge" && <section className="cards"><article className="tournament"><span className="eyebrow">CLUB CONCIERGE</span><h2>Мы на связи</h2><p>По вопросам турниров, регистрации и посещения клуба обратитесь к администрации ALL 82 in.</p><div className="conciergeContacts"><a className="conciergeContact" href="https://yandex.ru/maps/?text=%D0%B3.%20%D0%A1%D0%B8%D0%BC%D1%84%D0%B5%D1%80%D0%BE%D0%BF%D0%BE%D0%BB%D1%8C%2C%20%D1%83%D0%BB.%20%D0%90%D1%8D%D1%80%D0%BE%D1%84%D0%BB%D0%BE%D1%82%D1%81%D0%BA%D0%B0%D1%8F%2C%2012" target="_blank" rel="noreferrer"><span className="conciergeContactIcon">⌖</span><span><small>АДРЕС КЛУБА</small><strong>г. Симферополь,<br/>ул. Аэрофлотская, 12</strong><em>Открыть на карте ↗</em></span></a><a className="conciergeContact" href="tel:+79783430383"><span className="conciergeContactIcon">☎</span><span><small>ТЕЛЕФОН</small><strong>+7 (978) 343-03-83</strong><em>Позвонить в клуб</em></span></a></div></article></section>}
    {tab==="admin" && isAdmin && <section className="cards">
      <article className="tournament"><div className="line"><span className="eyebrow">ADMINISTRATION</span><span className="pill">{adminUser?.role}</span></div><h2>{editing?"Редактирование турнира":"Новый турнир"}</h2>
        <form onSubmit={saveTournament} className="adminForm"><label>Название<input required value={title} onChange={e=>setTitle(e.target.value)} placeholder="Например, вечерний турнир"/></label><label>Описание<textarea value={description} onChange={e=>setDescription(e.target.value)} placeholder="Формат и дополнительная информация"/></label><label>Дата и время начала (Москва)<input required type="datetime-local" value={startsAt} onChange={e=>setStartsAt(e.target.value)}/></label><label>Дата и время окончания (Москва)<input required type="datetime-local" min={startsAt||undefined} value={endsAt} onChange={e=>setEndsAt(e.target.value)}/></label><label>Количество мест<input required min="1" type="number" value={capacity} onChange={e=>setCapacity(e.target.value)}/></label>{editing&&<label>Статус<select value={editStatus} onChange={e=>setEditStatus(e.target.value)}><option value="OPEN">Регистрация открыта</option><option value="CLOSED">Закрыта</option><option value="CANCELLED">Отменён</option><option value="FINISHED">Завершён</option></select></label>}<div className="actions"><button className="primary" disabled={busy}>{editing?"Сохранить изменения":"Опубликовать турнир"}</button>{editing&&<button type="button" className="secondary" onClick={resetForm}>Отмена</button>}</div></form>
      </article>
      <article className="tournament"><span className="eyebrow">TOURNAMENTS</span><h2>Текущие турниры</h2>{adminTournaments.length===0?<p>Нет активных или ожидающих турниров.</p>:adminTournaments.map(t=>{const participants=adminRows.filter(r=>r.tournamentId===t.id);return <div className="archiveItem" key={t.id}><div className="adminRow"><div><strong>{t.title}</strong><small>{statusLabel(t.status)}<br/>Начало: {date(t.startsAt)}<br/>Окончание: {t.endsAt?date(t.endsAt):"не задано — укажите при редактировании"}<br/>Участников: {t.registered} / {t.capacity}</small></div><div className="actions"><button className="secondary compact" onClick={()=>setExpandedAdminTournamentId(expandedAdminTournamentId===t.id?"":t.id)}>{expandedAdminTournamentId===t.id?"Скрыть":"Участники"} ({t.registered})</button><button className="secondary compact" onClick={()=>beginEdit(t)}>Изменить</button><button className="danger compact" disabled={busy} onClick={()=>deleteTournament(t)}>Удалить</button></div></div>{expandedAdminTournamentId===t.id&&<div className="archiveParticipants">{participants.length===0?<small>Регистраций пока нет.</small>:participants.map(r=><div className="adminRow" key={r.id}><div><strong>{r.user?.firstName||"Участник"}</strong><small>{r.user?.username?`@${r.user.username} · `:""}Telegram ID: {r.user?.telegramId||"—"}<br/>Телефон: {r.phone||"Не указан (старая регистрация)"}</small></div><div className="actions">{(r.phone)&&<a className="phoneLink" href={`tel:${r.phone}`}>Позвонить</a>}<button className="secondary compact" onClick={()=>removeRegistration(r.id)}>Снять</button></div></div>)}</div>}</div>})}</article>
      <article className="tournament"><span className="eyebrow">ARCHIVE</span><h2>Архив турниров</h2>{archivedTournaments.length===0?<p>Завершённых турниров пока нет.</p>:archivedTournaments.map(t=><div className="archiveItem" key={t.id}><div className="adminRow"><div><strong>{t.title}</strong><small>Завершён · {t.endsAt?date(t.endsAt):date(t.startsAt)}<br/>Участников: {t.registered} / {t.capacity}</small></div><button className="secondary compact" onClick={()=>setExpandedArchiveId(expandedArchiveId===t.id?"":t.id)}>{expandedArchiveId===t.id?"Скрыть участников":"Участники"}</button></div>{expandedArchiveId===t.id&&<div className="archiveParticipants">{adminRows.filter(r=>r.tournamentId===t.id).length===0?<small>Регистраций не было.</small>:adminRows.filter(r=>r.tournamentId===t.id).map(r=><div className="adminRow" key={r.id}><div><strong>{r.user?.firstName||"Участник"}</strong><small>{r.user?.username?`@${r.user.username} · `:""}{r.user?.telegramId||""}<br/>Телефон: {r.phone||"Не указан (старая регистрация)"}</small></div>{(r.phone)&&<a className="phoneLink" href={`tel:${r.phone}`}>Позвонить</a>}</div>)}</div>}</div>)}</article>
      <article className="tournament"><span className="eyebrow">PARTICIPANTS</span><h2>Регистрации</h2>{adminRows.length===0?<p>Пока нет регистраций.</p>:adminRows.map(r=><div className="adminRow" key={r.id}><div><strong>{r.user?.firstName||"Участник"}</strong><small>{r.tournament.title} · Telegram ID: {r.user?.telegramId}<br/>Телефон: {r.phone||"Не указан (старая регистрация)"}</small></div><div className="actions">{(r.phone)&&<a className="phoneLink" href={`tel:${r.phone}`}>Позвонить</a>}<button className="secondary compact" onClick={()=>removeRegistration(r.id)}>Снять</button></div></div>)}</article>
      <article className="tournament"><span className="eyebrow">MEMBERS</span><h2>Роли пользователей</h2>{!isOwner?<p>Изменять роли может только владелец клуба.</p>:users.map(u=><div className="adminRow" key={u.id}><div><strong>{u.firstName||"Участник"}</strong><small>{u.username?`@${u.username} · `:""}{u.telegramId}<br/>{u.adminCredential?.username?`Админ-логин: ${u.adminCredential.username}`:"Нет админ-доступа"}</small></div><div className="actions"><select value={u.role} disabled={u.role==="OWNER"} onChange={e=>setRole(u.id,e.target.value)}>{[u.role,...roles].filter((v,i,a)=>a.indexOf(v)===i).map(role=><option key={role}>{role}</option>)}</select>{u.role!=="USER"&&<button className="secondary compact" onClick={()=>configureCredentials(u.id)}>Доступ</button>}{u.role!=="OWNER"&&u.adminCredential?.enabled&&<button className="secondary compact" onClick={()=>transferOwner(u.id)}>Передать OWNER</button>}</div></div>)}</article>
      <article className="tournament"><span className="eyebrow">MANUAL REGISTRATION</span><h2>Добавить участника</h2><ManualAdd tournaments={tournaments} onAdd={addRegistration}/></article>
    </section>}
    {isAdmin && <div className="adminLogout"><button className="secondary" onClick={logoutAdmin}>Выйти из управления</button></div>}
    <footer>ALL 82 in <span>·</span> Симферополь</footer>
  </main>;
}
function ManualAdd({tournaments,onAdd}:{tournaments:Tournament[];onAdd:(t:string,id:string,phone:string)=>void}) {
 const [t,setT]=useState(""); const [id,setId]=useState(""); const [phone,setPhone]=useState("");
 return <form className="adminForm" onSubmit={e=>{e.preventDefault();onAdd(t,id,phone);}}><label>Турнир<select required value={t} onChange={e=>setT(e.target.value)}><option value="">Выберите турнир</option>{tournaments.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label><label>Telegram ID участника<input required value={id} onChange={e=>setId(e.target.value)} placeholder="Числовой Telegram ID"/></label><label>Номер телефона *<input type="tel" required autoComplete="tel" inputMode="tel" pattern="[+]?[0-9 ().-]{10,24}" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+7 999 123-45-67"/></label><button className="primary">Добавить регистрацию</button></form>;
}
