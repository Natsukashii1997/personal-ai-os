// NXT AIOS：本机工作台的原生窗口壳（照牛马之家 NiumaHome.swift、CarvoMOTO 工作台 CarvoMOTO.swift 改）。
// 地址、服务脚本、node 路径和 PATH 取 Info.plist 的 NXTURL / NXTServer / NXTNode / NXTPath / NXTLabel，由 scripts/build-mac-app.sh 写入。
// 打开时先探 /api/health：
//   1. 已有服务（launchd 常驻任务 cn.personal-ai-os.workbench，或开发时手动起的）就直接用；
//   2. 不通且 launchd 装着这个任务，就 kickstart 它（不另起第二个进程，同一份数据只能有一个服务在写）；
//   3. launchd 没装，才由本应用直接拉起 node workbench/server.mjs，日志写到 ~/Library/Logs/NXT AIOS/workbench.log。
// 退出应用不关服务。本站链接留在窗口内；外部链接、新窗口交给默认浏览器；补齐 alert/confirm/prompt、文件选择和下载。
// 菜单「重新载入」显式设 target = self，否则会被 WKWebView 自己的 reload: 接走（agent-kit G-17）。
import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let info = Bundle.main.infoDictionary ?? [:]
    lazy var home = URL(string: info["NXTURL"] as? String ?? "http://127.0.0.1:4317/")!
    lazy var label = info["NXTLabel"] as? String ?? "cn.personal-ai-os.workbench"
    lazy var log = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/NXT AIOS/workbench.log")
    var window: NSWindow!
    var web: WKWebView!
    var downloads: [ObjectIdentifier: URL] = [:]
    var connecting = false

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "NXT AIOS"
        window.minSize = NSSize(width: 1280, height: 720)
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("NXTAIOSMain")
        window.makeKeyAndOrderFront(nil)
        web.loadHTMLString(page("正在连接本机工作台…", "第一次打开可能会问是否允许访问「文稿」文件夹，请选择允许。"), baseURL: nil)
        NSApp.activate(ignoringOtherApps: true)
        connect()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    // 服务不在就先 kickstart launchd 任务，仍不在且 launchd 没装才自己拉起；最多等 15 秒
    func connect() {
        if connecting { return }
        connecting = true
        DispatchQueue.global().async {
            var ok = self.alive()
            if !ok {
                if self.launchdLoaded() { self.kickstart() } else { self.startServer() }
                for _ in 0..<60 { if self.alive() { ok = true; break }; Thread.sleep(forTimeInterval: 0.25) }
            }
            DispatchQueue.main.async {
                self.connecting = false
                ok ? self.goHome(nil) : self.showDown()
            }
        }
    }

    // 服务在不在：GET /api/health 回 200。回环地址不走系统代理（G-19：代理会把没监听的端口回成 502）
    func alive() -> Bool {
        var req = URLRequest(url: home.appendingPathComponent("api/health"))
        req.timeoutInterval = 1
        let conf = URLSessionConfiguration.ephemeral
        conf.connectionProxyDictionary = [:]
        let session = URLSession(configuration: conf)
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        session.dataTask(with: req) { _, resp, _ in
            ok = (resp as? HTTPURLResponse)?.statusCode == 200
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 2)
        session.invalidateAndCancel()
        return ok
    }

    func launchctl(_ args: [String]) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return -1 }
        p.waitUntilExit()
        return p.terminationStatus
    }

    var service: String { "gui/\(getuid())/\(label)" }
    func launchdLoaded() -> Bool { launchctl(["print", service]) == 0 }
    func kickstart() {
        note("launchd 任务 \(label) 没响应，执行 launchctl kickstart")
        _ = launchctl(["kickstart", service])
    }

    func note(_ text: String) {
        let fm = FileManager.default
        try? fm.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !fm.fileExists(atPath: log.path) { fm.createFile(atPath: log.path, contents: nil) }
        guard let out = try? FileHandle(forWritingTo: log) else { return }
        out.seekToEndOfFile()
        out.write("\n== \(Date()) \(text) ==\n".data(using: .utf8)!)
        try? out.close()
    }

    func startServer() {
        guard let node = info["NXTNode"] as? String, let server = info["NXTServer"] as? String else { return }
        note("launchd 没装 \(label)，由 NXT AIOS 直接拉起 \(server)")
        guard let out = try? FileHandle(forWritingTo: log) else { return }
        out.seekToEndOfFile()
        let repo = URL(fileURLWithPath: server).deletingLastPathComponent().deletingLastPathComponent()
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = info["NXTPath"] as? String ?? "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
        env["WORKBENCH_PORT"] = String(home.port ?? 4317)
        for key in ["NO_PROXY", "no_proxy"] { env[key] = "localhost,127.0.0.1,::1" }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [server]
        p.currentDirectoryURL = repo
        p.environment = env
        p.standardOutput = out
        p.standardError = out
        do { try p.run() } catch { note("拉起失败：\(error.localizedDescription)") }
    }

    func page(_ title: String, _ body: String) -> String {
        """
        <meta charset="utf-8"><body style="font:15px -apple-system;padding:48px;color:#0D0E10;background:#EDEEF1">
        <h2>\(title)</h2><p>\(body)</p></body>
        """
    }

    func showDown() {
        web.loadHTMLString(page("连不上本机工作台",
            "\(home.absoluteString) 没有响应。可能是 node 没有起来，或没有允许访问「文稿」文件夹。<br>"
            + "检查：<code>bash scripts/workbench-service.sh status</code>；日志：\(log.path)。按 ⌘R 重试。"), baseURL: nil)
    }

    @objc func reloadPage(_ sender: Any?) {
        if web.url == nil || web.url?.scheme == "about" { connect() } else { web.reload() }
    }

    @objc func goHome(_ sender: Any?) { web.load(URLRequest(url: home)) }

    @objc func openInBrowser(_ sender: Any?) { NSWorkspace.shared.open(web.url?.scheme == "http" ? web.url! : home) }

    func buildMenu() {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let item = NSMenuItem(), menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            item.submenu = menu
            main.addItem(item)
        }
        func mi(_ title: String, _ action: Selector?, _ key: String, _ mods: NSEvent.ModifierFlags = .command, own: Bool = false) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = mods
            if own { item.target = self }
            return item
        }
        add("NXT AIOS", [mi("隐藏 NXT AIOS", #selector(NSApplication.hide(_:)), "h"), .separator(),
                         mi("退出 NXT AIOS", #selector(NSApplication.terminate(_:)), "q")])
        add("编辑", [mi("撤销", Selector(("undo:")), "z"), mi("重做", Selector(("redo:")), "z", [.command, .shift]), .separator(),
                   mi("剪切", #selector(NSText.cut(_:)), "x"), mi("拷贝", #selector(NSText.copy(_:)), "c"),
                   mi("粘贴", #selector(NSText.paste(_:)), "v"), mi("全选", #selector(NSText.selectAll(_:)), "a")])
        add("显示", [mi("重新载入", #selector(reloadPage(_:)), "r", own: true),
                   mi("回到首页", #selector(goHome(_:)), "h", [.command, .shift], own: true),
                   mi("在浏览器中打开", #selector(openInBrowser(_:)), "o", [.command, .shift], own: true)])
        add("窗口", [mi("最小化", #selector(NSWindow.miniaturize(_:)), "m"), mi("关闭", #selector(NSWindow.performClose(_:)), "w")])
        NSApp.mainMenu = main
    }

    func isLocal(_ url: URL?) -> Bool {
        guard let url else { return true }
        if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return true }
        return url.host == home.host && url.port == home.port
    }

    // 导航：本站留在窗口内，其余交给默认浏览器
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if !isLocal(action.request.url) {
            NSWorkspace.shared.open(action.request.url!)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(disposition.lowercased().hasPrefix("attachment") || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    // 服务中途停了：给出说明，而不是白屏
    func webView(_ webView: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError error: Error) { showDown() }

    // target=_blank / window.open：本站在当前窗口打开，外部交给默认浏览器
    func webView(_ webView: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if isLocal(url) { webView.load(action.request) } else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    // 下载：存到「下载」文件夹，重名自动加序号，完成后在访达中显示
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        let base = (suggestedFilename as NSString).deletingPathExtension, ext = (suggestedFilename as NSString).pathExtension
        var target = dir.appendingPathComponent(suggestedFilename), n = 1
        while FileManager.default.fileExists(atPath: target.path) {
            n += 1
            target = dir.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
        }
        downloads[ObjectIdentifier(download)] = target
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let url = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
        let alert = NSAlert(error: error)
        alert.runModal()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
