# ZYPKC driver and rider

## Live service

The public service uses `hosted/` and the SwiftUI app uses `ios/NativeDriver.swift` and `ios/Dispatch.swift`. Riders open https://zypkc.com/scan for music or https://zypkc.com/book for single, return and recurring rides. Driver access at https://zypkc.com/driver requires the private driver code. The iPhone app plays audio. The browser provides remote controls.

**Approval charges real money.** A rider must consent and complete Stripe card setup. The embedded card fields stay on ZYPKC. Reopen My ride requests in the same browser if setup is interrupted. The server verifies the SetupIntent directly with Stripe. Card approval charges the first fare and tip immediately. Later rides in an approved series are due on their Central pickup date. Cash requests need a backup card. Record the cash at arrival before starting. Approving a cash ride leaves the backup card uncharged. If payment is uncertain, check Stripe and the ride status before taking any other payment. Check refund settlement in Stripe. Keep credentials outside Git.

The hosted build uses a staging directory containing the hosted sources, web/brent.png, web/style.css and the Sites project manifest at .openai/hosting.json with D1 bound to DB. Run node build.cjs in staging. Apply the numbered drizzle migrations in order on initial provisioning. Set DRIVER_DIGEST, APPLE_AUTH and STRIPE_SECRET as runtime secrets. Also supply STRIPE_PUBLIC and MAPS_WEB for the publishable key and origin-limited browser maps token. Renew the Apple JWT before expiry. Use the manual Ad Hoc GitHub workflow for the registered iPhones.

## Version 4.0, build 4 source

- Open the signed app on a provisioned phone. Enter the private driver code and grant Apple Music and location access. Start service once. The retired headrest site redirects to /scan using ops/qr-redirect.cjs. Page loads never join. Guests tap Join music to connect. End Ride disconnects guests and invalidates the prior page's join token. Complete a scheduled trip from its ride details.
- Use Schedule → Schedule a ride or Customers → Schedule a ride, then Estimate Fare → Schedule Ride. Direct scheduling never sends a payment link or bills a card automatically. At pickup create a payment QR and check Stripe payment, or record cash on an eligible direct trip. A driver-entered ride has no backup card for a cancellation. Drivers and riders can type a few address characters and tap an Apple Maps result. Saved Home and Work are available from the rider profile.
- The rider may create an account using a private sign-in code. Anyone with the code can view that rider's data. Keep it in a password manager. Phone and email are unverified. Messages appear in ride details. Text messages are disabled.
- The driver can set a standing two-way price in ride details. It applies to future trips using the same rider identity and address strings. A value of zero returns to mileage pricing.
- The Windows task ZYPKC approved pickup day billing runs ops/midnight.cjs at midnight Central, using the local driver code. Keep this PC signed in, connected, and awake. The signed app also checks for due rides when active. If both are offline, billing can be late. Review the schedule and Stripe records after an outage. Running the script with --check only checks Stripe connectivity.
- Rider GPS access expires after 60 seconds without an update and is limited to an active pickup or ride. The Apple Maps link opens the latest position. Grant location permission on the phone.
- Automatic waiting, toll and no-show adjustments, verified contacts, card management and automatic receipts for cash are outstanding. Policy drafts describe planned features. Review the drafts against live behavior before publication.

## Local preview only

This is a local prototype for one driver. It includes a mobile rider site, a driver dashboard, a shared SQLite backend and iOS source. Use fictional data only. Nothing here publishes to zypkc.com, sends SMS, bills customers or submits an Apple build.

## Run on this Windows computer

1. Double-click **Start ZYPKC.cmd**. Keep its console open. The driver PIN appears in the console and in the private local file data/driver-pin.txt.
2. At [Driver](http://127.0.0.1:4317/#driver), sign in and choose Start service. A page opened before the server is ready may need a refresh.
3. In an InPrivate window open [Rider](http://127.0.0.1:4317/) or [Guest music](http://127.0.0.1:4317/#join). Use separate browser sessions for separate identities. The driver tab plays short generated melodies. Browser polling takes about three seconds.
4. To test a booking, sign up with fictional information and copy the two preview codes shown on screen. Open Account and select an approved test card. Create a ride, estimate it, agree to the simulated charges and submit. Use the driver window to approve, head to pickup, mark arrival, start and end. Try a declined card to test recovery. The rider can save a receipt from ride details.
5. **Test on WiFi.cmd** runs a separate optional HTTP preview on port 4318 for devices on the same trusted private network. It listens on all interfaces. Never expose this port to the internet. Use only with fictional records. Verify the printed private IP is the Wi-Fi adapter. The QR is temporary. Do not print for customers. The regular launcher binds only to this computer.

From a fresh checkout use Node 24 LTS, npm ci, npm test and npm start. Run npm run browser with Microsoft Edge installed. The browser test writes screenshots under .tools. Stop an interactive server with Ctrl+C. Reopen the launcher to display the current PIN for an already running server.

## What is simulated

- Verification codes are displayed to the person entering the contact details. Anyone with a phone number can impersonate its test account. Never use production records. The PIN, sessions, location and test database stay on disk under data. Blocking is account-based. Clearing cookies bypasses guest disconnection on a permanent QR.
- Trip estimates default to entered test mileage, two minutes per mile and 20 minutes between different addresses plus the separate ten-minute buffer. Current GPS estimates use an approximation between location samples. Navigation opens Apple Maps. The rider gets a location link. Continuous background tracking and an embedded route map are outstanding.
- Payment entries, cash, charges and refunds are ledger simulations. The server handles scheduled entries while running. The preview has on-screen alerts, messages and downloadable receipts. Stripe, SMS, real email verification, emailed receipts, telephone greeting and APNs delivery are outstanding. There is no outbound payment or messaging switch.
- Optional process environment settings are MUSIC_TOKEN for a current Apple Music developer token, MAPS_ACCESS_TOKEN for a current Apple Maps Server API access token and TIP_URL for the external HTTPS tip link. No secrets are supplied. These Apple paths are untested. There is no automatic token renewal. Keep tokens out of the web folder, Git, chat and screenshots.
- Times are Central. Repeat patterns use weekly intervals, selected weekdays, skip dates and extra dates with custom times. The return time picker handles same-day returns. For other dates enter a separate request. Normal route conflict checks apply before submission. The preview does not provide an availability calendar or predict traffic. Quotes depend on test inputs and must not be relied on for billing.

## iPhone Ad Hoc project

The driver app and Ad Hoc export use `com.zypkcr-d.driver` from `ios/project.yml`. On a Mac with Xcode and XcodeGen, check that your team has MusicKit enabled for that identifier and that the target phone is registered. Review automatic signing before running `TEAM_ID=your_team bash export.sh` from the `ios` folder. The script uses Xcode release-testing export and writes to ios/build/AdHoc. It does not upload to the App Store. See [Apple Ad Hoc provisioning](https://developer.apple.com/help/account/provisioning-profiles/create-an-ad-hoc-provisioning-profile/).

The signed native build targets the public service. Verify Apple Music authorization, audio handoff, background behavior and CarPlay on the registered phone.

See [requirements and review](docs/Requirements.md), [rider terms](docs/Rider-policies.md), [privacy and consent](docs/Privacy-and-consent.md) and the [internal handbook](docs/Driver-handbook.md).
