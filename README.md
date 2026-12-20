# Tavoryn marketing website
Next.js (App Router, JavaScript) + Tailwind CSS. Public presentation site only: no logins, checkout or app features.

## Run
npm install && npm run dev   (http://localhost:3000)   |   npm run build && npm start

## Edit content
- Pricing, plan features, feature groups and status labels: `lib/content.js`
- Page copy: `app/*/page.js`. Mockups: `components/Mockup.js` (replace with Figma exports; keep "concept" captions).
- Colours and fonts: `tailwind.config.js`, `app/globals.css`, font link in `app/layout.js`.

## Enquiry form
`app/api/enquiry/route.js` validates, uses a honeypot for spam, and emails via Resend. Copy `.env.example` to `.env.local` and set the keys. Without them, enquiries only print to the server log. Still to confirm with the client: recipient mailbox, lead storage and access, acknowledgement email, failure handling.

## Open items before publishing
Approved logo/fonts, enquiry email, privacy/terms text, Phase 1 feature list, pricing approval, multi-location wording, analytics choice. Deploy on client-owned hosting (e.g. Vercel) and domain.
