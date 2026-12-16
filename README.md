# ZYPKC driver and rider preview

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

The SwiftUI client hosts the driver screen and bridges Apple Music playback and foreground GPS. Use the trusted private test server address for the prototype. Test local transport restrictions, permissions, audio session handoff, long-running use, music authorization, queue completion and CarPlay on the device. Apple signing, device testing, icons, reliable background behavior and a downloadable signed IPA are unfinished.

See [requirements and review](docs/Requirements.md), [rider terms](docs/Rider-policies.md), [privacy and consent](docs/Privacy-and-consent.md) and the [internal handbook](docs/Driver-handbook.md).
