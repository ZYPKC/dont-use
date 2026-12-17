import SwiftUI
import WebKit

enum CheckoutResult { case succeeded, failed, canceled }

struct CardForm: View {
    let key: String
    let secret: String
    let rider: String
    let amount: String?
    let finish: (CheckoutResult) -> Void
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            CheckoutPage(form: self, submitting: $submitting)
                .navigationTitle(amount == nil ? "Add Card" : "Charge Card")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { finish(.canceled) }.disabled(submitting)
                    }
                }
        }
    }
}

private struct CheckoutPage: UIViewRepresentable {
    static let url = URL(string: "https://zypkc.com/customer-checkout")!
    let form: CardForm
    @Binding var submitting: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "checkout")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.load(URLRequest(url: Self.url, cachePolicy: .reloadIgnoringLocalCacheData))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.closed = true
        view.configuration.userContentController.removeScriptMessageHandler(forName: "checkout")
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let page: CheckoutPage
        var closed = false
        init(_ page: CheckoutPage) { self.page = page }
        func end(_ result: CheckoutResult) {
            guard !closed else { return }
            closed = true
            page.form.finish(result)
        }
        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let allowed = action.targetFrame?.isMainFrame == false || action.request.url == CheckoutPage.url
            decisionHandler(allowed ? .allow : .cancel)
        }
        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            guard !closed, view.url == CheckoutPage.url else { end(.failed); return }
            let f = page.form
            view.callAsyncJavaScript("return window.beginCheckout(pk, secret, rider, amount)",
                arguments: ["pk": f.key, "secret": f.secret, "rider": f.rider, "amount": f.amount ?? ""],
                in: nil, in: .page) { [weak self] result in
                    if case .failure = result { self?.end(.failed) }
                }
        }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard !closed, message.frameInfo.isMainFrame, message.webView?.url == CheckoutPage.url,
                  message.frameInfo.securityOrigin.host == "zypkc.com",
                  message.frameInfo.securityOrigin.protocol == "https" else { return }
            switch message.body as? String {
            case "busy": page.submitting = true
            case "ready": page.submitting = false
            case "succeeded": end(.succeeded)
            default: break
            }
        }
        func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { end(.failed) }
        func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { end(.failed) }
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { end(.failed) }
    }
}
