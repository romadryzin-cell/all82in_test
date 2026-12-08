import { useEffect, useState } from "react";

type Tournament = { id: string; title: string; description?: string; startsAt: string; capacity: number; registered: number; available: number; status: string };
declare global { interface Window { Telegram?: { WebApp?: { initData?: string; ready: () => void; expand: () => void } } } }
const API = "";
export default function App() {
  const [tournaments,setTournaments] = useState<Tournament[]>([]);
  const [token,setToken] = useState(localStorage.getItem("all82in_token") || "");
  const [message,setMessage] = useState("Загружаем турниры…");
  const [tab,setTab] = useState("tournaments");
  const [mine,setMine] = useState<any[]>([]);
  useEffect(() => {
    window.Telegram?.WebApp?.ready(); window.Telegram?.WebApp?.expand();
    load();
    const initData = window.Telegram?.WebApp?.initData;
    if (initData && !token) fetch(`${API}/api/auth/telegram`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({initData})})
      .then(r=>r.json()).then(d=>{ if(d.token){localStorage.setItem("all82in_token",d.token);setToken(d.token);setMessage("Вы вошли через Telegram");} else setMessage(d.error || "Не удалось войти"); }).catch(()=>setMessage("Ошибка соединения"));
  },[]);
  async function load(){ try { const r=await fetch("/api/tournaments"); if(!r.ok) throw new Error(); setTournaments(await r.json()); setMessage(""); } catch { setMessage("Не удалось загрузить турниры. Проверьте подключение к серверу."); } }
  async function request(url:string,method="GET") { const r=await fetch(url,{method,headers:{Authorization:`Bearer ${token}`}}); const d=await r.json(); if(!r.ok) throw new Error(d.error || "Ошибка"); return d; }
  async function register(id:string){try{await request(`/api/tournaments/${id}/register`,"POST");setMessage("Вы зарегистрированы!");load();}catch(e:any){setMessage(e.message);}}
  async function cancel(id:string){try{await request(`/api/tournaments/${id}/register`,"DELETE");setMessage("Регистрация отменена");load();myRegistrations();}catch(e:any){setMessage(e.message);}}
  async function myRegistrations(){try{setMine(await request("/api/my/registrations"));}catch(e:any){setMessage(e.message);}}
  const date = (s:string) => new Date(s).toLocaleString("ru-RU",{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Moscow"});
  return <main className="shell">
    <header><div className="brandmark">82</div><div><div className="brand">ALL 82 in</div><div className="sub">POKER CLUB · SIMFEROPOL</div></div><span className="status">CLUB</span></header>
    <section className="hero"><p className="eyebrow">WELCOME TO THE TABLE</p><h1>Игра начинается<br/><em>с регистрации.</em></h1><p className="intro">Расписание турниров и регистрация участников клуба ALL 82 in.</p></section>
    <nav><button className={tab==="tournaments"?"active":""} onClick={()=>setTab("tournaments")}>Турниры</button><button className={tab==="mine"?"active":""} onClick={()=>{setTab("mine");myRegistrations();}}>Мои регистрации</button></nav>
    {message && <div className="notice">{message}</div>}
    {tab==="tournaments" ? <section className="cards">{tournaments.length===0 ? <div className="empty">Пока нет опубликованных турниров.</div> : tournaments.map(t=><article className="tournament" key={t.id}><div className="line"><span className="eyebrow">TOURNAMENT</span><span className="pill">{t.status==="OPEN"?"Регистрация открыта":"Регистрация закрыта"}</span></div><h2>{t.title}</h2><p>{t.description || "Турнир клуба ALL 82 in"}</p><div className="meta"><span>{date(t.startsAt)}</span><span>{t.available} мест из {t.capacity}</span></div><button className="primary" disabled={!token || t.status!=="OPEN" || t.available<=0} onClick={()=>register(t.id)}>{!token?"Откройте приложение в Telegram":t.available<=0?"Мест нет":"Зарегистрироваться"}</button></article>)}</section> : <section className="cards">{mine.length===0?<div className="empty">У вас пока нет регистраций.</div>:mine.map(r=><article className="tournament" key={r.id}><h2>{r.tournament.title}</h2><p>{date(r.tournament.startsAt)}</p><button className="secondary" onClick={()=>cancel(r.tournamentId)}>Отменить регистрацию</button></article>)}</section>}
    <footer>ALL 82 in <span>·</span> Симферополь</footer>
  </main>;
}
