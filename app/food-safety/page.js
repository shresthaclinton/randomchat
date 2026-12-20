import Link from "next/link";import {foodSafety} from "@/lib/content";import FoodSafetyDashboard from "@/components/FoodSafetyDashboard";
export const metadata={title:"Food Safety & Compliance | Tavoryn",description:"Tavoryn is being developed to digitise routine food safety records, scheduled checks, corrective actions and reporting."};
const ul=a=><ul className="list-disc pl-5 text-mute">{a.map(i=><li key={i} className="my-1">{i}</li>)}</ul>;
export default function FoodSafety(){return <section className="sec"><div className="wrap">
<h1 className="h1">Food Safety &amp; Compliance</h1><p className="mt-3 text-xl font-semibold text-soft">Safer kitchens. Less paperwork. Complete visibility.</p>
<p className="lead mt-4 text-lg">Tavoryn is being developed to simplify food safety management through an integrated digital compliance system. It is designed to digitise routine food safety records, scheduled checks, corrective actions and reporting.</p>
<div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{foodSafety.highlights.map(h=><div key={h} className="card !p-4">{h}</div>)}</div>
<p className="lead mt-6">Designed to support Australian food safety processes while reducing paperwork and making daily kitchen checks easier to record, review and follow up.</p>
<p className="mt-3 rounded-xl bg-white/5 p-4 text-sm text-mute">Tavoryn supports food safety processes. It does not guarantee compliance or replace a food business’s legal responsibilities. Compliance depends on the business’s own practices, staff, records, procedures and applicable requirements.</p>
<h2 className="h2 mt-14">See it in action</h2><div className="grid gap-5"><FoodSafetyDashboard/></div>
<h2 className="h2 mt-14">Proposed release plan</h2><p className="lead mb-5">These lists are proposals, not a commitment to deliver every item in the initial release. Scope and timing are confirmed with pilot partners, and no delivery dates are given.</p>
<div className="grid gap-5 md:grid-cols-2"><div className="card"><span className="chip">Proposed Phase 1</span><div className="mt-3">{ul(foodSafety.phase1)}</div><p className="mt-3 text-sm text-mute">Phase 1 proposes manual digital entry of readings, with configured schedules, reminders, user attribution and timestamps.</p></div>
<div className="card"><span className="chip">Proposed Phase 2</span><div className="mt-3">{ul(foodSafety.phase2)}</div></div></div>
<div className="mt-10 flex flex-wrap gap-3"><Link href="/contact" className="btn">Discuss a Pilot</Link><Link href="/pricing" className="btn-o">View plans</Link><Link href="/faq" className="btn-o">Food safety FAQ</Link></div></div></section>}
