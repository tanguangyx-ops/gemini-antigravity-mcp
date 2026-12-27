import AppKit
import ApplicationServices
import GeminiReviewKit

@MainActor
final class MenuController: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let client: HubClient
    private let standalone: Standalone?
    private let copyPath = NSMenuItem()
    private var bridgeReady = false
    private var nativeBridge: Bool { standalone?.usesNativeBridge == true }
    private var launchError: String?
    let monitor = DesktopMonitor()
    private var button: NSStatusItem!
    private let menu = NSMenu()
    private let consoleItem = NSMenuItem()
    private let service = NSMenuItem()
    private let profile = NSMenuItem()
    private let session = NSMenuItem()
    private let alerts = NSMenuItem()
    private let requests = NSMenuItem()
    private let result = NSMenuItem()
    private let toggle = NSMenuItem()
    private let tests = NSMenuItem()
    private let binding = NSMenuItem()
    private let pause = NSMenuItem()
    private let period = NSMenuItem()
    private let access = NSMenuItem()
    private var showingMenu = false
    private var timer: Timer?
    private var state: HubStatus?
    private var report = DesktopReport()
    private var busy = false
    private var starting = false
    private var inspecting = false
    private var active = false
    private var revision = 0
    private var minutes = 0
    private var deadline: ContinuousClock.Instant?
    private var quitting = false
    private var note = "正在连接本机 Hub"
    private let choices = [(0,"不限时"), (15,"15 分钟"), (60,"1 小时"), (360,"6 小时"), (1440,"24 小时")]

    init(port: UInt16, ownService: Bool) {
        let local = ownService ? Standalone(port: port) : nil
        standalone = local
        client = HubClient(port: port, instance: local?.id)
    }

    private func item(_ slot: NSMenuItem, _ title: String, _ icon: String, _ action: Selector? = nil) {
        slot.title = title
        slot.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
        slot.target = self
        slot.action = action
        slot.isEnabled = action != nil
        menu.addItem(slot)
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        do { try standalone?.start() }
        catch Standalone.Problem.nodeMissing { launchError = "需要 Homebrew 或官网版 Node.js 18+" }
        catch { launchError = "独立 Hub 启动失败" }
        button = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        menu.autoenablesItems = false
        menu.delegate = self
        item(service, "Gemini Hub  1.3.0", "circle.hexagongrid")
        item(profile, "", "slider.horizontal.3")
        menu.addItem(.separator())
        item(toggle, "开启 Turbo", "bolt.fill", #selector(switchMode))
        item(tests, "临时测试文本自动确认", "doc.text", #selector(toggleTests))
        tests.isHidden = true
        item(period, "本次时长", "timer")
        period.isEnabled = true
        let durations = NSMenu()
        for (n, title) in choices {
            let option = NSMenuItem(title: title, action: #selector(choose(_:)), keyEquivalent: "")
            option.target = self
            option.tag = n
            durations.addItem(option)
        }
        period.submenu = durations
        item(pause, "暂停并冻结写入", "pause.circle", #selector(freeze))
        menu.addItem(.separator())
        item(session, "", "bubble.left.and.bubble.right")
        item(alerts, "", "flag")
        item(requests, "", "checkmark.circle")
        item(result, "", "terminal")
        item(binding, "绑定当前 Gemini 对话", "link", #selector(bindNow))
        item(access, "打开辅助功能设置…", "accessibility", #selector(settings))
        menu.addItem(.separator())
        if standalone != nil { item(copyPath, "复制本机 MCP 路径", "doc.on.doc", #selector(copyBridge)) }
        item(consoleItem, "打开本机控制台…", "safari", #selector(openConsole))
        item(NSMenuItem(), "退出 Gemini Hub 助手", "power", #selector(quit))
        button.menu = menu
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(suspend(_:)),
                                                         name: NSWorkspace.willSleepNotification, object: nil)
        let t = Timer(timeInterval: 0.6, target: self, selector: #selector(poll), userInfo: nil, repeats: true)
        RunLoop.main.add(t, forMode: .common)
        t.tolerance = 0.055
        timer = t
        render()
        poll()
    }

    func menuWillOpen(_ menu: NSMenu) {
        showingMenu = true
        poll()
    }

    func menuDidClose(_ menu: NSMenu) { showingMenu = false }

    private func render() {
        let freeze = state?.writesFrozen == true
        let connected = state != nil
        let symbol = freeze ? "pause.circle.fill" : active ? "bolt.circle.fill" : connected ? "circle.hexagongrid" : "bolt.slash"
        button.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Gemini Hub")
        button.button?.title = active ? (report.target == "未绑定" ? " Turbo ·" : " Turbo") : " Hub"
        button.button?.toolTip = "Gemini Hub 1.3.0 · " + note
        service.title = "Gemini Hub  1.3.0    " + (connected ? "在线" : "离线")
        if let s = state {
            profile.title = freeze ? "写入已冻结" : "\(s.activeTools) / \(s.totalTools) 工具   ·   \(s.profile)"
            if active { profile.title += "   ·   " + s.remainingText }
            result.title = "命令 " + s.commandResult + "   ·   后台 \(s.running) 项"
        } else { profile.title = note; result.title = "等待网关" }
        toggle.title = active ? "关闭 Turbo，恢复常规档" : "开启 Turbo · 全部本机工具"
        toggle.isEnabled = active || (connected && !freeze && !starting && state?.turbo.enabled != true)
        period.title = "本次时长    " + (choices.first { $0.0 == minutes }?.1 ?? "")
        period.isEnabled = !active && !starting
        for option in period.submenu?.items ?? [] { option.state = option.tag == minutes ? .on : .off }
        session.title = "绑定对话   " + report.target
        alerts.title = "待处理 \(report.waiting)   ·   未读 \(report.unread)   ·   已允许 \(report.count)"
        requests.title = active ? report.detail : connected ? note : "等待服务就绪"
        binding.isEnabled = active && AXIsProcessTrusted() && !starting
        access.isHidden = AXIsProcessTrusted()
        pause.title = freeze ? "解除写入冻结" : "一键暂停并冻结写入"
        pause.isEnabled = connected
        if nativeBridge {
            for row in [binding, session, alerts, period, result] { row.isHidden = true }
            let enabled = standalone.map { FileManager.default.fileExists(atPath:$0.turboFlag.path) } ?? false
            if let local=standalone {
                let opted=FileManager.default.fileExists(atPath:local.data.appendingPathComponent("gemini-temporary-tests.enabled").path)
                tests.isHidden=false
                tests.state=opted ? .on : .off
                tests.isEnabled=opted || (enabled && !freeze && connected)
            }
            toggle.title = enabled ? "关闭 Gemini 工具自动确认" : "开启 Turbo · 自动选择始终允许…"
            toggle.isEnabled = enabled || (connected && !freeze)
            access.isHidden = !enabled || AXIsProcessTrusted()
            if let local = standalone {
                pause.title = FileManager.default.fileExists(atPath:local.freezeFlag.path) || freeze ? "解除写入冻结" : "一键暂停并冻结写入"
            }
            let mode = freeze ? "已冻结写入" : (state?.profile == "readonly" ? "只读" : "37 项工具，按需启动")
            profile.title = "Gemini.app · " + mode
            requests.title = "使用 Gemini 已保存的工具权限"
            if let file = standalone?.data.appendingPathComponent("gemini-card-status.json"),
               let bytes = try? Data(contentsOf: file),
               let status = try? JSONSerialization.jsonObject(with:bytes) as? [String:Any],
               let stamp = status["time"] as? Int, abs(Date().timeIntervalSince1970 - Double(stamp)) < 25 {
                switch status["state"] as? String {
                case "sharing-review":
                    let labels = ["windows-folders":"窗口标题和目录","windows":"窗口信息","folders":"本机目录","write":"文件写入","read":"文件读取","process":"进程信息","command":"命令参数"]
                    requests.title = (labels[status["category"] as? String ?? ""] ?? "信息共享") + "待确认，请在 Gemini 核对"
                    button.button?.title = " Hub · 待确认"
                case "multiple-review":
                    requests.title = "有多张确认卡，请在 Gemini 核对"
                    button.button?.title = " Hub · 待确认"
                case "waiting-for-input": requests.title = "Gemini 正在等待输入"
                case "access-required": requests.title = "请检查辅助功能授权"
                case "paused-or-mismatch", "off": requests.title = "本机工具确认已暂停"
                default: break
                }
            }
            button.button?.toolTip = profile.title
        }
        copyPath.isEnabled = connected && bridgeReady
        consoleItem.isEnabled = connected
    }

    private func disarm() {
        revision += 1
        active = false
        deadline = nil
        monitor.cancel()
        report = DesktopReport()
        busy = false
        starting = false
        inspecting = false
    }
    @objc private func poll() {
        if let deadline, ContinuousClock.now >= deadline { stop(); return }
        guard !quitting, !busy else { return }
        if let local = standalone, !local.isRunning {
            if active || starting { disarm() }
            state = nil
            note = launchError ?? "独立服务未启动，请检查端口 28796 和 Node.js"
            render()
            return
        }
        update(active ? "renew" : nil)
    }
    private func update(_ action: String?, bind: Bool = false, freeze: Bool? = nil) {
        busy = true
        starting = action == "start"
        let serial = revision
        let started = ContinuousClock.now
        Task {
            guard serial == revision else { return }
            defer { if serial == revision { busy = false; starting = false; render() } }
            do {
                let status: HubStatus
                if let freeze { status = try await client.freeze(freeze) }
                else { status = try await client.status(action: action, minutes: minutes) }
                guard serial == revision else { return }
                if let local = standalone, !bridgeReady {
                    try local.prepareBridge()
                    bridgeReady = true
                }
                state = status
                if action == "start" {
                    active = status.turbo.enabled
                    deadline = minutes > 0 ? started + .seconds(minutes * 60) : nil
                }
                if active && (!status.turbo.enabled || status.writesFrozen) {
                    disarm()
                    note = "Turbo 已停止"
                    render()
                    return
                }
                note = status.writesFrozen ? "已暂停，已启动的命令继续运行" :
                    (active ? "Turbo 运行中" : status.turbo.enabled ? "另一助手正在运行" : "常规档 · 自动审批关闭")
                // Heartbeats must remain independent of slow Accessibility reads.
                if !nativeBridge && !inspecting && (active || showingMenu) {
                    inspecting = true
                    let permit = active
                    let until = min(deadline ?? started + .seconds(2), started + .seconds(2))
                    Task {
                        guard serial == revision else { return }
                        let current = await monitor.inspect(bind: bind, permit: permit, until: until)
                        guard serial == revision else { return }
                        report = current
                        inspecting = false
                        render()
                    }
                }
            } catch {
                guard serial == revision else { return }
                disarm()
                state = nil
                if case HubClient.Failure.incompatible = error { note = "请使用 Hub 1.3.x" }
                else if case HubClient.Failure.ended = error { note = "Turbo 已停止或已到期" }
                else { note = "本机 Hub 未连接" }
                render()
            }
        }
    }
    @objc private func choose(_ sender: NSMenuItem) { if !active { minutes = sender.tag; render() } }
    @objc private func toggleTests() {
        guard nativeBridge, let local=standalone else {return}
        let file=local.data.appendingPathComponent("gemini-temporary-tests.enabled")
        let enable = !FileManager.default.fileExists(atPath:file.path)
        if enable {
            let alert=NSAlert()
            alert.messageText="允许本机 Hub 新建测试文本？"
            alert.informativeText="仅限 Turbo 下在 /tmp 直接新建文件名含 test 的 .txt。Gemini 可能省略正文，助手会对符合条件的单次共享卡选择允许。不会覆盖现有文件。"
            alert.addButton(withTitle:"取消")
            alert.addButton(withTitle:"开启")
            guard alert.runModal() == .alertSecondButtonReturn else{return}
        }
        do {try local.setFlag(file,enabled:enable)}
        catch {NSAlert(error:error).runModal()}
        render()
    }
    @objc private func switchMode() {
        if let local = standalone, nativeBridge {
            let enable = !FileManager.default.fileExists(atPath:local.turboFlag.path)
            if enable {
                let alert = NSAlert()
                alert.messageText = "允许 Gemini Hub 自动确认本机工具？"
                alert.informativeText = "只在 Gemini.app 中识别 antigravity-hub 的 37 项工具。将选择“始终允许”，包括命令、写入和删除。信息共享仍由你核对。关闭代点后，已保存的授权需在 Gemini 中撤销。"
                alert.addButton(withTitle:"取消")
                alert.addButton(withTitle:"开启 Turbo")
                guard alert.runModal() == .alertSecondButtonReturn else {return}
            }
            do {
                try local.setFlag(local.turboFlag,enabled:enable)
                if enable { local.startHelper() }
            } catch { NSAlert(error:error).runModal() }
            render()
            return
        }
        if active { stop(); return }
        guard state != nil, state?.writesFrozen == false, !starting, state?.turbo.enabled == false else { return }
        disarm()
        update("start", bind: true)
        render()
    }
    private func stop() { disarm(); note = "已关闭代点"; render(); update("stop") }
    @objc private func suspend(_ notification: Notification) { if active || starting { stop() } }
    @objc private func freeze() {
        var freeze = state?.writesFrozen != true
        if let local = standalone, nativeBridge {
            if FileManager.default.fileExists(atPath:local.freezeFlag.path) { freeze = false }
            do { try local.setFlag(local.freezeFlag,enabled:freeze) }
            catch { NSAlert(error:error).runModal(); return }
            if !freeze { local.startHelper() }
        }
        disarm()
        render()
        update(nil, freeze: freeze)
    }
    @objc private func bindNow() {
        guard active else { return }
        revision += 1
        inspecting = false
        monitor.cancel()
        update("renew", bind: true)
    }
    @objc private func copyBridge() {
        guard bridgeReady, let url = standalone?.bridge else { return }
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        if pasteboard.setString(url.path, forType: .string) {
            copyPath.title = "路径已复制"
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.copyPath.title = "复制本机 MCP 路径" }
        }
    }
    @objc private func openConsole() { if state != nil { NSWorkspace.shared.open(client.console) } }
    @objc private func settings() {
        if let settings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(settings)
        }
    }
    @objc private func quit() {
        quitting = true
        timer?.invalidate()
        let stopNeeded = active || starting
        disarm()
        Task {
            if stopNeeded { _ = try? await client.status(action: "stop") }
            NSApp.terminate(nil)
        }
    }
    func applicationWillTerminate(_ notification: Notification) {
        monitor.cancel()
        standalone?.finish()
    }
}

@main
enum GeminiHubApp {
    @MainActor
    static func main() {
        let args = CommandLine.arguments
        let ownService = !args.contains("--port")
        var port: UInt16 = 28796
        if let idx = args.firstIndex(of: "--port") {
            guard args.indices.contains(idx + 1), let p = UInt16(args[idx + 1]), p > 0 else { exit(2) }
            port = p
        }
        if args.contains("--install-local") {
            do { let tool = Standalone(); try tool.installLocal(); print(tool.bridge.path); exit(0) }
            catch { print("未安装，请核对原有连接和目录权限"); exit(1) }
        }
        if args.contains("--standalone-check") {
            let selected = port
            guard selected >= 30000 else { exit(2) }
            Task.detached {
                do { try await Standalone.smoke(port: selected); exit(0) }
                catch { print("Standalone check failed · " + String(describing: error)); exit(1) }
            }
            dispatchMain()
        }
        if args.contains("--status") {
            let client = HubClient(port: port)
            Task.detached {
                do {
                    let s = try await client.status()
                    print("Gemini Hub \(s.version) · \(s.activeTools)/\(s.totalTools) · Turbo \(s.remainingText) · \(s.commandResult)")
                    exit(0)
                } catch { print("Hub 1.3.x 未连接"); exit(1) }
            }
            dispatchMain()
        }
        let application = NSApplication.shared
        let controller = MenuController(port: port, ownService: ownService)
        application.delegate = controller
        withExtendedLifetime(controller) { application.run() }
    }
}
