# ZYPKC rider communications

The published service at zypkc.com reads TWILIO_ACCOUNT, TWILIO_AUTH, TWILIO_SERVICE, TWILIO_CAMPAIGN, TWILIO_FROM, RESEND_API_KEY and RESEND_FROM from Sites secrets. Keep values out of the app, repository and logs.

## Activation and delivery

The service reads the selected Twilio campaign before dispatch. Only VERIFIED on the matching non-test campaign permits transmission. Events checked during registration are marked unregistered and skipped. New eligible events can send on the next check. The verification check by itself does not send a text.

The optional booking checkbox covers the selected number for that booking and any included legs. Driver-entered trips without recorded consent do not authorize texts. STOP suppresses delivery. START can restore a previous subscription, but it cannot create booking consent. Twilio handles the provider's default keyword responses. The number routes incoming SMS by POST to https://zypkc.com/twilio/inbound and outgoing messages request delivery updates at https://zypkc.com/twilio/status. Both endpoints check Twilio signatures.

Replies are assigned to the latest accepted, sent or delivered outbound ride for the number within 30 days. Review the ride when a number has multiple trips. Unmatched inbound messages stay in sms_received without a trip. Incoming SMS is shown to the driver and excluded from the rider web conversation. Driver replies use the ride's existing message action. The web conversation still works without SMS.

When connected, the driver app calls the due operation about once a minute. It checks approved rides for a reminder between 30 and 5 minutes before pickup and handles notification retries. Keep the driver app running for these checks. Immediate messages use the ride change itself. Delivery attempts with uncertain outcomes are marked unknown to avoid automatically duplicating a possible send. Use the provider logs to investigate.

## Email

Resend sends a receipt for newly recorded payments with a rider email address, including cash and external payments. A refund or cancellation can generate a separate notice. No new charge is created by email. Temporary email failures retry using the original idempotency key during a 23-hour window.

## Checks

Run `node --test tests/*.test.js` with Node 24. Tests use simulated providers. The authenticated messagingHealth operation checks database access, live campaign status and presence of sender settings. It does not send a message or charge a payment.
