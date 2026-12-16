import SwiftUI
import WebKit
import MediaPlayer
import MusicKit
import CoreLocation
import MapKit

@main
struct DriverApp: App {
    var body: some Scene { WindowGroup { DriverRoot() } }
}

struct DriverRoot: View {
    @AppStorage("server") private var address = "https://zypkc.com"
    @State private var url: URL?
    @State private var warning = ""
    var body: some View {
        if let url {
            VStack(spacing: 0) {
                HStack {
                    Button("Disconnect") { self.url = nil }
                    Spacer()
                    Text(url.host ?? "").font(.caption)
                }.padding(.horizontal)
                DriverPanel(url: url)
            }
        } else {
            NavigationStack {
                Form {
                    Section("Driver server") {
                        TextField("Server URL", text: $address)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled().keyboardType(.URL)
                        Text("Use the private test server shown by the Wi-Fi launcher. Only connect to your own server. The public domain requires deployment.")
                        Button("Connect") {
                            let base = address.components(separatedBy: "/#").first ?? address
                            guard let parts = URLComponents(string: base),
                                  let host = parts.host, parts.user == nil, parts.password == nil,
                                  parts.scheme == "https" && host == "zypkc.com" ||
                                  parts.scheme == "http" && (host.hasSuffix(".local") || Self.isPrivate(host)),
                                  let target = URL(string: "/#driver", relativeTo: parts.url)?.absoluteURL
                            else { warning = "Use zypkc.com over HTTPS or a private network address."; return }
                            url = target
                        }
                        Text(warning).foregroundStyle(.red)
                    }
                    Section("Music") {
                        Button("Allow Apple Music access") {
                            Task {
                                let status = await MusicAuthorization.request()
                                warning = status == .authorized ? "Music enabled" : "Access unavailable"
                            }
                        }
                    }
                }.navigationTitle("ZYPKC Driver")
            }
        }
    }
    static func isPrivate(_ host: String) -> Bool {
        let octets = host.split(separator: ".").compactMap { UInt8($0) }
        guard octets.count == 4 else { return false }
        return octets[0] == 10 || octets[0] == 192 && octets[1] == 168 ||
               octets[0] == 172 && (16...31).contains(octets[1])
    }
}

struct DriverPanel: UIViewRepresentable {
    let url: URL
    func makeCoordinator() -> Bridge { Bridge(url) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "player")
        config.userContentController.add(context.coordinator, name: "location")
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        context.coordinator.web = web
        web.load(URLRequest(url: url))
        return web
    }
    func updateUIView(_ web: WKWebView, context: Context) {}
    static func dismantleUIView(_ web: WKWebView, coordinator: Bridge) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "player")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "location")
        coordinator.finish()
    }
}

@MainActor
final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, CLLocationManagerDelegate {
    let gps = CLLocationManager()
    var sharing = ""
    let origin: URL
    weak var web: WKWebView?
    let personal = MPMusicPlayerController.systemMusicPlayer
    let guest = MPMusicPlayerController.applicationMusicPlayer
    var epoch = "", request = ""
    var resumePersonal = false, heard = false, paused = false
    init(_ url: URL) {
        origin = url
        super.init()
        gps.delegate = self
        gps.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        gps.distanceFilter = 20
        guest.beginGeneratingPlaybackNotifications()
        NotificationCenter.default.addObserver(self, selector: #selector(changed),
            name: .MPMusicPlayerControllerPlaybackStateDidChange, object: guest)
    }
    func finish() {
        gps.stopUpdatingLocation()
        NotificationCenter.default.removeObserver(self)
        guest.endGeneratingPlaybackNotifications()
        reset()
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard !sharing.isEmpty else { return }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: manager.startUpdatingLocation()
        case .notDetermined: manager.requestWhenInUseAuthorization()
        default:
            web?.evaluateJavaScript("notify('Allow location in Settings to share your trip.')")
        }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        web?.evaluateJavaScript("notify('GPS unavailable.')")
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard !sharing.isEmpty, let location = locations.last,
              location.horizontalAccuracy >= 0, location.horizontalAccuracy <= 75,
              abs(location.timestamp.timeIntervalSinceNow) < 20 else { return }
        web?.callAsyncJavaScript("window.driverPosition(id,lat,lng)",
            arguments: ["id":sharing,"lat":location.coordinate.latitude,"lng":location.coordinate.longitude],
            in: nil, in: .page, completionHandler: nil)
    }
    func reset() {
        request = ""
        heard = false
        guest.stop()
        if resumePersonal { personal.play() }
        resumePersonal = false
    }
    func same(_ url: URL?) -> Bool {
        url?.scheme == origin.scheme && url?.host == origin.host && url?.port == origin.port
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame != nil && same(action.request.url) { decisionHandler(.allow); return }
        if let link = action.request.url, link.scheme == "https", action.navigationType == .linkActivated {
            UIApplication.shared.open(link)
        }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard let vc = webView.window?.rootViewController else { completionHandler(false); return }
        let alert = UIAlertController(title: "ZYPKC", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "Confirm", style: .default) { _ in completionHandler(true) })
        vc.present(alert, animated: true)
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "location" {
            guard message.frameInfo.isMainFrame, same(message.frameInfo.request.url),
                  let ride = message.body as? String else { return }
            sharing = ride
            if sharing.isEmpty { gps.stopUpdatingLocation() }
            else { locationManagerDidChangeAuthorization(gps) }
            return
        }
        guard message.frameInfo.isMainFrame, same(message.frameInfo.request.url),
              let body = message.body as? [String:Any], let ride = body["epoch"] as? String,
              let song = body["id"] as? String, let token = body["qid"] as? String else { return }
        if epoch != ride { reset(); epoch = ride }
        guard !song.isEmpty else { request = ""; heard = false; guest.stop(); return }
        guard UInt64(song) != nil, MusicAuthorization.currentStatus == .authorized else { return }
        paused = body["paused"] as? Bool ?? false
        if request != token {
            if personal.playbackState == .playing { personal.pause(); resumePersonal = true }
            heard = false
            request = token
            guest.setQueue(with: [song])
            guest.repeatMode = .none
        }
        if paused { guest.pause() } else { guest.play() }
    }
    @objc func changed() {
        if guest.playbackState == .playing { heard = true }
        guard heard, !paused, guest.playbackState == .stopped, !request.isEmpty else { return }
        let token = request
        heard = false
        web?.callAsyncJavaScript("window.trackEnded(token)", arguments: ["token":token],
                                 in: nil, in: .page, completionHandler: nil)
    }
}
