import {contacts} from "@/lib/content";
import Link from "next/link";
export default function Footer(){return <footer className="bg-[#030303] py-10 text-sm text-mute"><div className="wrap">
<p className="mb-2 font-bold text-white">Tavoryn</p><p className="mb-3">Smarter Restaurant Management. Better Hospitality.</p>
<p className="mb-3 flex flex-wrap gap-4 text-white">{[["/","Home"],["/features","Features"],["/food-safety","Food Safety"],["/pricing","Pricing"],["/pilot","Pilot Programme"],["/faq","FAQ"],["/about","About"],["/contact","Contact"],["/privacy","Privacy Policy"],["/terms","Terms of Service"]].map(([h,l])=><Link key={h} href={h}>{l}</Link>)}</p>
<p className="mb-3">{contacts.slice(0,2).map(([l,e],i)=><span key={e}>{i>0&&" · "}{l}: <a className="text-white underline" href={"mailto:"+e}>{e}</a></span>)}</p><p>&copy; 2026 Tavoryn.</p></div></footer>}
