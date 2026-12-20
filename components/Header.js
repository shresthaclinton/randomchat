"use client";
import Link from "next/link";import {useState} from "react";import {usePathname} from "next/navigation";
const links=[["/","Home"],["/features","Features"],["/food-safety","Food Safety"],["/pricing","Pricing"],["/pilot","Pilot Programme"],["/about","About"],["/contact","Contact"]];
export default function Header(){const [o,setO]=useState(false);const p=usePathname();
const L=({h,l})=><Link href={h} onClick={()=>setO(false)} className={"whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold hover:text-white "+(p===h?"bg-white/10 text-white":"text-mute")}>{l}</Link>;
return <header className="sticky top-0 z-30 bg-[#070506]/70 backdrop-blur"><div className="wrap relative flex h-20 items-center justify-between gap-3">
<Link href="/" aria-label="Tavoryn home"><img src="/logo.png" alt="Tavoryn" className="h-10 w-auto md:h-14"/></Link>
<nav aria-label="Main" className="hidden rounded-full border border-white/10 bg-white/5 p-1.5 lg:flex">{links.map(([h,l])=><L key={h} h={h} l={l}/>)}</nav>
<div className="hidden items-center gap-3 lg:flex"><div className="hidden xl:block"><Link href="/contact" className="btn-dark">Book a Demo</Link></div><Link href="/contact" className="btn-g !px-5 !py-2 text-sm">Discuss a Pilot</Link></div>
<button className="rounded-lg border border-white/15 px-3 py-2 text-sm font-semibold lg:hidden" aria-expanded={o} aria-controls="nv" onClick={()=>setO(!o)}>Menu</button>
{o&&<nav id="nv" aria-label="Mobile" className="absolute left-0 right-0 top-20 flex flex-col gap-1 border-y border-white/10 bg-[#120b0f] p-4 lg:hidden">{links.map(([h,l])=><L key={h} h={h} l={l}/>)}<Link href="/contact" onClick={()=>setO(false)} className="btn-g mt-2 text-center">Discuss a Pilot</Link></nav>}</div></header>}
