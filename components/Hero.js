function Gear({className}){return <svg viewBox="0 0 100 100" className={className} aria-hidden="true"><g fill="currentColor"><circle cx="50" cy="50" r="28"/>{[0,45,90,135].map(a=><rect key={a} x="42" y="10" width="16" height="80" rx="4" transform={`rotate(${a} 50 50)`}/>)}</g><circle cx="50" cy="50" r="12" fill="#140d11"/></svg>}
function Tile({cls,children}){return <div aria-hidden="true" className={"pointer-events-none absolute hidden items-center justify-center rounded-3xl border border-white/10 bg-gradient-to-br from-[#3a3236] to-[#140d11] shadow-[0_20px_40px_rgba(0,0,0,.5)] lg:flex "+cls}>{children}</div>}
export function GearTiles(){return <>
<Tile cls="left-[3%] top-[26%] h-14 w-14 -rotate-12 text-white/50 opacity-60"><Gear className="h-7 w-7"/></Tile>
<Tile cls="left-[7%] top-[22%] h-20 w-20 -rotate-6 text-white/70"><svg viewBox="0 0 40 40" className="h-9 w-9" fill="none" stroke="currentColor" strokeWidth="2"><rect x="8" y="8" width="24" height="24" rx="4"/><path d="M14 16h12M14 20h12M14 24h7"/></svg></Tile>
<Tile cls="left-[12%] top-[17%] h-28 w-28 rotate-6 text-white/80"><Gear className="h-14 w-14"/></Tile>
<div aria-hidden="true" className="pointer-events-none absolute right-[-3%] top-[52%] hidden text-white/[.08] lg:block"><Gear className="h-40 w-40"/></div></>}
export function DashboardPeek(){return <div className="mx-auto mt-10 max-w-3xl">
<div role="img" aria-label="Dashboard concept with orders, kitchen, stock and staff tiles" className="grid h-60 overflow-hidden rounded-t-2xl border border-b-0 border-white/10 bg-[#140d11] text-left shadow-[0_0_90px_rgba(130,50,100,.22)] sm:grid-cols-[150px_1fr] md:h-72">
<aside className="hidden border-r border-white/10 p-3 text-xs sm:block"><div className="mb-4 flex items-center justify-between text-sm font-bold"><span>Tavoryn</span><span className="text-mute">≡</span></div>
{["Dashboard","POS","Kitchen","Inventory","Workforce"].map((t,i)=><div key={t} className={"mb-1 rounded-lg px-2 py-2 "+(i===0?"bg-white/10 text-white":"text-mute")}>{t}</div>)}</aside>
<div className="p-3 md:p-4"><div className="mb-4 flex items-center gap-2"><div className="flex-1 rounded-lg bg-white/10 px-3 py-1.5 text-xs text-mute">Search...</div><div className="rounded-lg bg-white/10 px-3 py-1.5 text-xs">Manager ▾</div></div>
<p className="mb-3 text-base font-semibold">Dashboard <span className="ml-1 text-[10px] font-normal text-mute">Home &gt; Dashboard</span></p>
<div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">{[["Orders","93"],["Kitchen","10"],["Stock items","1450"],["Staff","20"]].map(([a,b])=><div key={a} className="rounded-xl bg-white/5 p-3"><small className="text-[11px] text-mute">{a}</small><div className="text-xl font-bold text-soft">{b}</div></div>)}</div></div></div>
<p className="pt-2 text-center text-xs text-mute">Dashboard concept. Design preview, not live software.</p></div>}
