import Link from "next/link";
export const metadata={title:"Pilot Programme | Tavoryn",description:"Tavoryn is inviting selected hospitality businesses to discuss joining its pilot programme."};
const ul=a=><ul className="list-disc pl-5 text-mute">{a.map(i=><li key={i} className="my-1">{i}</li>)}</ul>;
export default function Pilot(){return <section className="sec"><div className="wrap">
<h1 className="h1">Help shape the future of hospitality management with Tavoryn.</h1>
<p className="lead mt-4 text-lg">Tavoryn is preparing its initial platform release and is inviting selected hospitality businesses to discuss participation in the pilot programme. Pilot discussions help assess operational needs, test agreed workflows and gather practical feedback.</p>
<div className="my-6"><Link href="/contact" className="btn">Discuss Becoming a Pilot Partner</Link></div>
<div className="grid gap-5 md:grid-cols-2">
<div className="card"><h3 className="mb-2 font-bold">Who the pilot is for</h3><p className="text-mute">Independent restaurants, cafés and takeaways suitable for the agreed Phase 1 scope.</p></div>
<div className="card"><h3 className="mb-2 font-bold">What happens</h3>{ul(["An initial discussion","A requirements review","Agreed setup","A trial period","Feedback"])}</div>
<div className="card"><h3 className="mb-2 font-bold">What pilot partners receive</h3>{ul(["Guided onboarding","Access to agreed Phase 1 workflows","Direct feedback with the Tavoryn team","Pilot support","The opportunity to influence future development"])}<p className="mt-2 text-sm text-mute">Availability, duration, supported workflows and any pilot pricing are agreed individually and confirmed in writing.</p></div>
<div className="card"><h3 className="mb-2 font-bold">What we ask in return</h3>{ul(["A named point of contact","Time for onboarding","Regular, practical feedback","Agreed testing participation"])}</div></div>
<p className="mt-6 rounded-xl bg-white/5 p-4 text-sm text-mute">The pilot is not a promise that every feature or plan is ready today. Food safety workflows are included in pilot demonstrations only when they have been implemented and tested for the pilot.</p>
<div className="mt-8 flex flex-wrap gap-3"><Link href="/contact" className="btn">Discuss Becoming a Pilot Partner</Link><Link href="/faq" className="btn-o">Read the FAQ</Link></div></div></section>}
