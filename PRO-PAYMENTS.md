# Online Galli Pro payments (manual verification)

Visitors pay by scanning the bank QR in the Pro dialog, then type the transaction ID from their receipt.
Nothing is unlocked until you approve the payment in /admin.

## Settings (Render > Environment)
- `PRO_PRICE_NPR` - price shown to visitors. Default `50`.
- `PRO_DAYS` - how long one payment lasts. Default `30`. Use `0` for lifetime.
- `ADMIN_DASHBOARD_TOKEN` - already used for /admin (24+ characters).

If you change the price, also use a QR or amount that matches it.

## Approving a payment
1. Open /admin, enter the admin secret, click Unlock / Refresh.
2. Find the row in "Pro payments". Match the transaction ID and amount against your bank or wallet statement.
3. Click Approve only if the money has arrived. Pro switches on immediately for that browser.
4. Click Reject if you cannot find the payment.

Paying again before Pro ends adds more time on top of the current end date.

## Good to know
- Pro belongs to the browser it was bought in (the same anonymous ID the site already uses). Clearing site data or switching browsers loses it. Support can handle this by email.
- A transaction ID can only be submitted once.
- This is manual: it does not confirm payments by itself. An automatic gateway (eSewa, Khalti, Fonepay merchant API) needs merchant credentials and would replace the manual step.
- Ask your lawyer or accountant about tax on digital sales, refund wording in the Terms, and mentioning payment records in the Privacy Notice.
