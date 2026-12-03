import AppKit
import SwiftUI
import WebKit

/// Events from Garmin's mobile sign-in page (thick-client mode) and our navigation fallbacks.
enum SignInEvent {
    case authenticated(ticket: String, serviceUrl: String?)
    case message(String)
    case cancelled
}

/// Hosts Garmin's own sign-in page. The page posts USER_AUTHENTICATED with a service ticket to
/// `window.webkit.messageHandlers.GMNEventHandler`; the password never passes through this app.
struct SignInWebView: NSViewRepresentable {
    let config: SSOConfig
    @Binding var progress: Double
    @Binding var loadFailed: Bool
    var reloadToken: Int
    let onEvent: (SignInEvent) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.userContentController.add(WeakScriptHandler(context.coordinator), name: config.messageHandlerName)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.setValue(false, forKey: "drawsBackground")
        context.coordinator.attach(webView)
        context.coordinator.load()
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.reloadToken != reloadToken {
            context.coordinator.reloadToken = reloadToken
            context.coordinator.load()
        }
    }

    static func dismantleNSView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: coordinator.parent.config.messageHandlerName)
        coordinator.detach()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var parent: SignInWebView
        var reloadToken: Int
        private weak var webView: WKWebView?
        private var progressObservation: NSKeyValueObservation?
        private var timeout: DispatchWorkItem?
        private var finished = false

        init(parent: SignInWebView) {
            self.parent = parent
            self.reloadToken = parent.reloadToken
        }

        func attach(_ webView: WKWebView) {
            self.webView = webView
            progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] view, _ in
                DispatchQueue.main.async { self?.parent.progress = view.estimatedProgress }
            }
        }

        func detach() {
            progressObservation = nil
            timeout?.cancel()
        }

        func load() {
            guard let url = URL(string: parent.config.signInUrl) else { return }
            parent.loadFailed = false
            webView?.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
            timeout?.cancel()
            let work = DispatchWorkItem { [weak self] in
                guard let self, let webView = self.webView, webView.isLoading || webView.url == nil else { return }
                webView.stopLoading()
                self.parent.loadFailed = true
            }
            timeout = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: work)
        }

        private func deliver(_ event: SignInEvent) {
            if case .authenticated = event {
                guard !finished else { return }
                finished = true
            }
            DispatchQueue.main.async { self.parent.onEvent(event) }
        }

        // MARK: Script messages

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            var body: [String: Any]?
            if let dictionary = message.body as? [String: Any] { body = dictionary }
            else if let text = message.body as? String, let data = text.data(using: .utf8) { body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] }
            guard let body, let type = body["eventType"] as? String else { return }
            let data = body["data"] as? [String: Any] ?? [:]
            switch type {
            case "USER_AUTHENTICATED":
                if let ticket = data["serviceTicket"] as? String, ticket.hasPrefix("ST-") {
                    deliver(.authenticated(ticket: ticket, serviceUrl: data["serviceUrl"] as? String))
                }
            case "COMMUNICATION":
                let communication = data["communication"] as? [String: Any] ?? [:]
                if let text = communication["message"] as? String, !text.isEmpty { deliver(.message(text)) }
            case "USER_EXIT":
                deliver(.cancelled)
            case "SESSION_EXPIRED":
                load()
            default:
                break
            }
        }

        // MARK: Navigation policy

        private func isAllowed(_ url: URL) -> Bool {
            guard let host = url.host else { return url.scheme == "about" || url.scheme == "data" || url.scheme == "blob" }
            let hostWithPort = url.port.map { "\(host):\($0)" } ?? host
            return parent.config.allowedHosts.contains { $0 == host || $0 == hostWithPort || host.hasSuffix(".\($0)") }
        }

        private func ticket(from url: URL) -> String? {
            guard url.absoluteString.hasPrefix(parent.config.serviceUrl) else { return nil }
            return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == parent.config.ticketQueryParameter }?.value
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
            if let ticket = ticket(from: url) {
                deliver(.authenticated(ticket: ticket, serviceUrl: parent.config.serviceUrl))
                return decisionHandler(.cancel)
            }
            let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true
            // Embedded frames (e.g. CAPTCHA) and Garmin's own hosts load inside the window.
            if !isMainFrame || isAllowed(url) { return decisionHandler(.allow) }
            // Help, privacy and account links the user clicks open in their browser; anything else is blocked.
            if url.scheme == "https" && navigationAction.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = navigationAction.request.url, url.scheme == "https" { NSWorkspace.shared.open(url) }
            return nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            timeout?.cancel()
            if ProcessInfo.processInfo.environment["GARMIN_MCP_UI_AUTOTEST"] == "signin" {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                    webView.evaluateJavaScript("document.getElementById('signin') && document.getElementById('signin').click()")
                }
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

        private func failed(_ error: Error) {
            let code = (error as NSError).code
            if code == NSURLErrorCancelled || code == 102 { return } // cancelled or "frame load interrupted" after our policy decision
            timeout?.cancel()
            DispatchQueue.main.async { self.parent.loadFailed = true }
        }
    }
}

/// Breaks the retain cycle between WKUserContentController and the coordinator.
private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

enum SignInStorage {
    /// Forget Garmin's sign-in cookies ("trust this browser") when the user signs out.
    @MainActor static func clear() async {
        let store = WKWebsiteDataStore.default()
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
}
