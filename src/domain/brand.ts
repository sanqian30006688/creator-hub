// Who runs this site. Replace every value before you deploy it.
// The defaults are placeholders on reserved example.com names, and real Stripe
// payments stay off until `origin` is your own HTTPS address (see docs/DEPLOY.md).
export const brand = {
  // Header, page titles, mail, X reminders and the authenticator app.
  name: 'Creator Hub',
  // HTTPS origin of the signed-in site, no trailing slash. APP_ORIGIN must equal it for live payments.
  origin: 'https://app.example.com',
  // Sender of notification mail. Verify the domain with your mail provider first.
  mailFrom: 'notify@example.com',
  // Where buyers send billing questions and refund requests.
  billingEmail: 'billing@example.com',
  // The company that takes card payments, as registered on your Stripe account.
  merchant: 'Example Ltd',
  // Shown on card statements after the account's own descriptor. Latin letters, about 10 of them.
  statementSuffix: 'CREATOR HUB',
  // Tags every Stripe object this site creates, so other uses of the same account stay separate.
  stripeTag: 'creator_hub',
  // Issuer printed on the sample invoices. They are drafts, not tax documents.
  invoice: {
    seller: 'Example Company LLC',
    registration: '0000000',
    address: '',
  },
} as const
