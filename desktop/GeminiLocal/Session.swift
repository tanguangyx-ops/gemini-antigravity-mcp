import AppKit
import SQLite3
import CryptoKit
import Foundation
import ApplicationServices

struct LocalConnector {
    let base = FileManager.default.homeDirectoryForCurrentUser
    var root: URL {base.appendingPathComponent(".local/share/gemini-hub-1.3")}
    var pause: URL {root.appendingPathComponent("gemini-connector.paused")}
    var optedIn: URL {root.appendingPathComponent("gemini-turbo.enabled")}
    var testEnabled: Bool {
        let file=root.appendingPathComponent("gemini-temporary-tests.enabled")
        return file.resolvingSymlinksInPath().path == file.path && FileManager.default.fileExists(atPath:file.path)
    }
    var disabled: URL {root.appendingPathComponent("gemini-confirmation.off")}
    let config = "Library/Application Support/com.google.GeminiMacOS/Data/custom-local-mcp-servers.store"
    func matches() -> Bool {
        let fm = FileManager.default
        guard !fm.fileExists(atPath:root.appendingPathComponent("gemini-write.freeze").path), fm.fileExists(atPath:optedIn.path), !fm.fileExists(atPath:pause.path), !fm.fileExists(atPath:disabled.path),
              root.resolvingSymlinksInPath().path == root.path else { return false }
        for (file,expected) in Fingerprint.files {
            let url = root.appendingPathComponent(file)
            guard url.resolvingSymlinksInPath().path == url.path,
                  let contents = try? Data(contentsOf:url),
                  SHA256.hash(data:contents).map({String(format:"%02x",$0)}).joined() == expected else {return false}
        }
        var db: OpaquePointer?
        guard sqlite3_open_v2(base.appendingPathComponent(config).path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {sqlite3_close(db); return false}
        defer { sqlite3_close(db) }
        let sql = "SELECT ZID,ZCOMMAND,ZSUPPORTEDOPERATIONSDATA,ZNAME FROM ZPERSISTENTCUSTOMLOCALMCPSERVER WHERE lower(replace(replace(replace(trim(ZNAME),'-',''),' ',''),'_',''))='antigravityhub'"
        var q: OpaquePointer?
        guard sqlite3_prepare_v2(db,sql,-1,&q,nil)==SQLITE_OK else{return false}
        defer { sqlite3_finalize(q) }
        guard sqlite3_step(q)==SQLITE_ROW, let ref=sqlite3_column_text(q,0),
              let command=sqlite3_column_text(q,1), let buffer=sqlite3_column_blob(q,2) else {return false}
        let id = String(cString:ref)
        let length = Int(sqlite3_column_bytes(q,2))
        guard length>0,length<2000000, String(cString:command)==root.appendingPathComponent("agy-bridge.sh").path,
              id.hasPrefix("antigravity-hub-"), let title=sqlite3_column_text(q,3), String(cString:title)=="antigravity-hub",
              let ops=try? JSONSerialization.jsonObject(with:Data(bytes:buffer,count:length)) as? [[String:Any]],
              ops.count==Fingerprint.tools.count, Set(ops.compactMap{$0["name"] as? String})==Fingerprint.tools,
              sqlite3_step(q)==SQLITE_DONE else {return false}
        let prefsURL=base.appendingPathComponent("Library/Preferences/com.google.GeminiMacOS.plist")
        guard let prefsData=try? Data(contentsOf:prefsURL),
              let prefs=try? PropertyListSerialization.propertyList(from:prefsData,format:nil) as? [String:Any] else {return false}
        return prefs.filter{$0.key.hasSuffix("_mcpTool_"+id+"_enabled") && $0.value as? Bool==true}.count==1
    }
    func available() -> Bool {
        guard matches() else{return false}
        let request=URLRequest(url:URL(string:"http://127.0.0.1:28796/ui/api/desktop")!,cachePolicy:.reloadIgnoringLocalAndRemoteCacheData,timeoutInterval:1)
        do {
            let data=try NSURLConnection.sendSynchronousRequest(request,returning:nil)
            guard let obj=try JSONSerialization.jsonObject(with:data) as? [String:Any],
                  obj["server"] as? String=="gemini-antigravity-mcp",
                  obj["totalTools"] as? Int==37, obj["writesFrozen"] as? Bool==false,
                  let profile=obj["profile"] as? String,["standard","full"].contains(profile) else{return false}
            return true
        } catch {
            let e=error as NSError
            return e.domain==NSURLErrorDomain && e.code==NSURLErrorCannotConnectToHost
        }
    }
}
final class SingleSession {
    private let connector=LocalConnector()
    private var last:HubMatch?
    private var nilCount=0
    private var handle:Int32 = -1
    private(set) var scans=0
    private(set) var accepted=0
    private(set) var removed=0
    private var pid:pid_t=0
    private var scanner:GeminiCard?
    private var reportAfter=Date.distantPast
    private var reported=""
    private var badge:NSStatusItem?
    private var shareCount=0
    private func showReview(_ state:String) {
        let pending=["sharing-review","multiple-review"].contains(state)
        let hasMenu = !NSRunningApplication.runningApplications(withBundleIdentifier:"com.tanguangyx.geminihub.desktop").isEmpty
        if !pending || hasMenu {
            if let item=badge { NSStatusBar.system.removeStatusItem(item);badge=nil }
            return
        }
        if badge==nil {
            let application=NSApplication.shared
            application.setActivationPolicy(.accessory)
            let item=NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
            item.button?.title=" Hub · 待确认"
            item.button?.target=self
            item.button?.action=#selector(reveal)
            badge=item
        }
        badge?.button?.toolTip="Gemini 正在等待信息共享确认，点此查看原请求"
    }
    @objc private func reveal() {
        guard let app=NSRunningApplication(processIdentifier:pid), app.bundleIdentifier=="com.google.GeminiMacOS",
              app.bundleURL?.path=="/Applications/Gemini.app" else{return}
        app.activate(options:[])
    }
    private var mostRecent="none"
    let checkOnly:Bool
    init(checkOnly:Bool=false) {self.checkOnly=checkOnly}
    func lock() -> Bool {
        handle=Darwin.open(connector.root.appendingPathComponent("gemini-card.lock").path,O_CREAT|O_RDWR|O_NOFOLLOW,0o600)
        return handle>=0 && flock(handle,LOCK_EX|LOCK_NB)==0
    }
    deinit { if handle>=0 { Darwin.close(handle) } }
    func report(_ state:String,force:Bool=false) {
        if checkOnly {print("card check",state,"category",scanner?.category ?? "","scans",scans,"AX",AXIsProcessTrusted());return}
        let category = state == "sharing-review" ? scanner?.category ?? "" : ""
        let key=state+"."+category
        guard force || key != reported || Date()>reportAfter else{return}
        reported=key
        showReview(state)
        reportAfter=Date().addingTimeInterval(9)
        let status:[String:Any]=["build":133,"category":category,"testWrites":shareCount,"state":state,"pid":ProcessInfo.processInfo.processIdentifier,"gemini":pid,"time":Int(Date().timeIntervalSince1970),"accepted":accepted,"retired":removed,"tool":mostRecent,"scans":scans,"trusted":AXIsProcessTrusted()]
        if let b=try? JSONSerialization.data(withJSONObject:status) {
            try? b.write(to:connector.root.appendingPathComponent("gemini-card-status.json"),options:.atomic)
        }
    }
    @discardableResult func tick() -> Bool {
        let apps=NSRunningApplication.runningApplications(withBundleIdentifier:"com.google.GeminiMacOS").filter{!$0.isTerminated && $0.bundleURL?.path=="/Applications/Gemini.app"}
        guard apps.count==1,let running=apps.first else{report("Gemini-unavailable");return !apps.isEmpty}
        guard AXIsProcessTrusted() else{report("access-required");return false}
        guard FileManager.default.fileExists(atPath:connector.optedIn.path) else {report("off");return false}
        guard !FileManager.default.fileExists(atPath:connector.disabled.path),
              !FileManager.default.fileExists(atPath:connector.pause.path),
              !FileManager.default.fileExists(atPath:connector.root.appendingPathComponent("gemini-write.freeze").path) else {report("off");return true}
        if pid != running.processIdentifier {
            pid=running.processIdentifier
            last=nil
            scanner=GeminiCard(running,tools:Fingerprint.tools)
        }
        guard let scanner else{return false}
        scanner.allowTest=connector.testEnabled || (checkOnly && CommandLine.arguments.contains("--preview-tests"))
        scans+=1
        guard let found=scanner.target() else {
            nilCount+=1
            if last != nil && nilCount>=2 {last=nil;removed+=1;report("card-gone",force:true)}
            report(scanner.state)
            return true
        }
        nilCount=0
        if checkOnly {print("matched",found.op,found.detail == nil ? "standard":"temporary-test",connector.available());return true}
        if last?.same(found)==true {report("already-attempted");return true}
        guard connector.available() else {report("paused-or-mismatch");return true}
        var attempted=false
        let ok=scanner.perform(found) {
            guard !running.isTerminated && AXIsProcessTrusted() && self.connector.available(),
                  found.detail == nil || self.connector.testEnabled else{return false}
            attempted=true
            return true
        }
        if attempted {
            last=found
            mostRecent=found.op
            if ok {accepted+=1; if found.detail != nil { shareCount+=1 }}
            report(ok ? "pressed" : "unconfirmed",force:true)
        }
        return true
    }
}
