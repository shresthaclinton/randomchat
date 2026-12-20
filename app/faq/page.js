import Link from "next/link";import {faqs,roadmap} from "@/lib/content";
export const metadata={title:"FAQ and roadmap | Tavoryn"};
export default function FAQ(){return <section className="sec"><div className="wrap">
<h1 className="h1">FAQ and roadmap</h1><p className="lead mt-3 text-lg">Answers to common questions about Tavoryn and its pilot programme.</p>
<div className="mt-8 grid gap-3">{faqs.map(([q,a])=><details key={q} className="card !p-4"><summary className="cursor-pointer font-semibold">{q}</summary><p className="mt-3 text-mute">{a}</p></details>)}</div>
<h2 className="h2 mt-14">Product roadmap</h2><p className="lead mb-5">Capabilities are grouped as proposed Phase 1, proposed Phase 2 and future. These are proposals, not commitments, and no delivery dates are given.</p>
<div className="grid gap-5 md:grid-cols-3">{roadmap.map(([t,items])=><div key={t} className="card"><span className="chip">{t}</span><ul className="mt-3 list-disc pl-5 text-mute">{items.map(i=><li key={i} className="my-1">{i}</li>)}</ul></div>)}</div>
<div className="mt-8"><Link href="/contact" className="btn">Ask us a question</Link></div></div></section>}
