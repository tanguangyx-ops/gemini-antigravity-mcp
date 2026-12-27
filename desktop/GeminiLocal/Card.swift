import Foundation
import AppKit
import ApplicationServices

enum HubOnly {
    static let languages = [
        ["不允许", "允许一次", "始终允许"],
        ["Don't allow", "Allow once", "Always allow"],
        ["Don’t allow", "Allow once", "Always allow"]
    ]
    static func normalized(_ s: String) -> String {
        s.replacingOccurrences(of: "\u{00a0}", with: " ").trimmingCharacters(in:.whitespacesAndNewlines)
    }
    static func operation(_ question: String, known: Set<String>) -> String? {
        let q = normalized(question)
        let formats = [("要允许 Gemini 使用“", "”吗？"), ("要允许 Gemini 使用\"", "\"吗？"), ("Allow Gemini to use “", "”?"), ("Allow Gemini to use \"", "\"?"), ("Allow Gemini to use ", "?")]
        for (start, end) in formats where q.hasPrefix(start) && q.hasSuffix(end) {
            let text = String(q.dropFirst(start.count).dropLast(end.count)).lowercased()
            let op = text.replacingOccurrences(of:" ",with:"_")
            if known.contains(op) && (text == op || text == op.replacingOccurrences(of:"_",with:" ")) {return op}
        }
        return nil
    }
    static func validate(provider: String, question: String, controls: [String], waiting: Bool, known: Set<String>) -> String? {
        guard waiting, ["Antigravity Hub","antigravity-hub"].contains(provider),
              languages.contains(controls) else { return nil }
        return operation(question, known:known)
    }
}
enum PendingCard {
    static func isDisclosure(provider:String, prompt:String, controls:[String], waiting:Bool) -> Bool {
        guard waiting, ["Antigravity Hub", "antigravity-hub"].contains(provider) else { return false }
        if prompt=="要允许 Gemini 共享信息来完成任务吗？" { return controls==["不允许","允许"] }
        return prompt.hasPrefix("Allow Gemini to share information") && prompt.hasSuffix("?")
            && [["Don’t allow","Allow"],["Don't allow","Allow"]].contains(controls)
    }
}
// Detail text never leaves this process. Only a category goes into the menu.
enum ShareReview {
    static func category(_ detail: String) -> String {
        let text = detail.lowercased()
        func has(_ words: [String]) -> Bool { words.contains { text.contains($0) } }
        let titles = has(["window", "窗口", "title of", "axtitle"])
        let files = has(["/library/", "/users/", "目录", "containers/", "~/"])
        if titles && files { return "windows-folders" }
        if titles { return "windows" }
        if files { return "folders" }
        if has(["write file","write_file","写入文件"]) { return "write" }
        if has(["read file","read_file","读取文件"]) { return "read" }
        if has(["pgrep", "进程", "ps aux"]) { return "process" }
        if has(["exec command","exec_command"]) { return "command" }
        return "other"
    }

    // Only a new, direct, non-executable text file in the local temporary directory.
    static func temporaryTest(_ detail: String, absent: (String)->Bool = missing) -> String? {
        var fields = detail.components(separatedBy:"\n")
        if fields.last == "" { fields.removeLast() }
        guard fields.count == 3,
              ["• 工具：Write file","• Tool: Write file","• 工具：Write_file","• Tool: Write_file"].contains(fields[0]),
              fields[1].hasPrefix("• "), fields[2].hasPrefix("• ") else { return nil }
        let paths=fields.suffix(2).filter{$0.hasPrefix("• Path: ")}
        let content=fields.suffix(2).filter{["• Content b64: …","• Content: …"].contains($0)}
        guard paths.count == 1, content.count == 1 else {return nil}
        let path=String(paths[0].dropFirst("• Path: ".count))
        guard path.utf8.count < 110,
              path.range(of:#"\A/(?:private/)?tmp/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.txt\z"#,options:.regularExpression) != nil,
              path.range(of:#"(?i)(?:^|[/_-])test(?:[0-9]*[._-])"#, options:.regularExpression) != nil, absent(path) else { return nil }
        return path
    }
    static func missing(_ path:String) -> Bool {
        var metadata=stat()
        return lstat(path,&metadata) == -1 && errno == ENOENT
    }
}
struct HubMatch {
    let window, row, card, button: AXUIElement
    let op, question, buttonLabel: String
    var detail: String? = nil
    func same(_ next: HubMatch) -> Bool {
        CFEqual(window,next.window) && CFEqual(row,next.row) && CFEqual(card,next.card)
        && CFEqual(button,next.button) && detail == next.detail && op == next.op && question == next.question && buttonLabel == next.buttonLabel
    }
}
final class GeminiCard {
    let pid:pid_t
    let app:AXUIElement
    let tools:Set<String>
    var info = false
    private(set) var state = "unavailable"
    private(set) var category = ""
    var allowTest = false
    init(_ process: NSRunningApplication, tools: Set<String>) {
        pid = process.processIdentifier
        app = AXUIElementCreateApplication(pid)
        self.tools = tools
        AXUIElementSetMessagingTimeout(app,0.5)
    }
    func attr(_ x:AXUIElement,_ k:String)->CFTypeRef? {
        var t: CFTypeRef?
        guard AXUIElementCopyAttributeValue(x,k as CFString,&t) == .success else{return nil}
        return t
    }
    func string(_ x:AXUIElement,_ k:String)->String{attr(x,k) as? String ?? ""}
    func kids(_ x:AXUIElement,_ k:String="AXChildren")->[AXUIElement] {attr(x,k) as? [AXUIElement] ?? []}
    func role(_ x:AXUIElement)->String {string(x,"AXRole")}
    func id(_ x:AXUIElement)->String {string(x,"AXIdentifier")}
    func ofRole(_ x:AXUIElement,_ r:String)->[AXUIElement]{kids(x).filter{role($0)==r}}
    func label(_ x:AXUIElement)->String{
        for k in ["AXDescription","AXTitle","AXValue"] {
            let z = string(x,k)
            if !z.isEmpty{return HubOnly.normalized(z)}
        }
        return ""
    }
    func canPress(_ button:AXUIElement)->Bool {
        var actions:CFArray?
        var pidOut:pid_t=0
        return AXUIElementGetPid(button,&pidOut) == .success && pidOut==pid
            && (attr(button,"AXEnabled") as? Bool == true)
            && AXUIElementCopyActionNames(button,&actions) == .success
            && (actions as? [String] ?? []).contains("AXPress")
    }
    func transcript(_ w:AXUIElement)->AXUIElement? {
        var matches=[AXUIElement]()
        for host in ofRole(w,"AXGroup") {
            for split in ofRole(host,"AXSplitGroup") {
                for pane in ofRole(split,"AXGroup").suffix(1) {
                    for scroll in ofRole(pane,"AXScrollArea") {
                        for group in ofRole(scroll,"AXGroup") {
                            if ofRole(group,"AXColumn").contains(where:{id($0)=="content"}){ matches.append(group) }
                        }
                    }
                }
            }
        }
        return matches.count==1 ? matches[0] : nil
    }
    func target() -> HubMatch? {
        state="unavailable"
        category=""
        let windows=kids(app,"AXWindows")
        guard windows.count==1,let w=windows.first, kids(w,"AXSheets").isEmpty,
              attr(w,"AXMinimized") as? Bool != true,
              let list=transcript(w) else{if info{print("no unique transcript",windows.count)};return nil}
        let rows=kids(list).suffix(8).reversed().filter{self.role($0)=="AXRow"}
        var candidates=[HubMatch]()
        var panels=0
        for row in rows.prefix(4) {
            let cells=ofRole(row,"AXCell")
            guard cells.count==1 else{return nil}
            let msgs=ofRole(cells[0],"AXGroup")
            if msgs.isEmpty {continue}
            guard msgs.count==1 else{return nil}
            let body=kids(msgs[0])
            let waiting=body.contains{role($0)=="AXStaticText" && ["正在等待输入","需要输入内容","Waiting for input","Needs input"].contains(string($0,"AXValue"))}
            if info {print("tail",rows.count,"parts",body.map{role($0)}.suffix(9),"waiting",waiting)}
            state=waiting ? "waiting-for-input" : "ready"
            guard waiting else{return nil}
            for wrapper in body where role(wrapper)=="AXGroup" {
                for card in ofRole(wrapper,"AXGroup") {
                    let children=kids(card)
                    let roles=children.map(role)
                    if roles.first == "AXHeading" && roles.suffix(2).allSatisfy({ $0 == "AXButton" }) {
                        panels += 1
                    }
                    if roles == ["AXHeading","AXStaticText","AXStaticText","AXStaticText","AXButton","AXButton"] {
                        let labels=children.suffix(2).map(label)
                        if PendingCard.isDisclosure(provider:label(children[0]), prompt:string(children[1],"AXValue"), controls:labels, waiting:waiting)
                            && zip(children.suffix(2),labels).allSatisfy({ id($0.0)=="tab_stop_"+$0.1 && canPress($0.0) }) {
                            let detail=string(children[2],"AXValue")
                            category=ShareReview.category(detail)
                            state="sharing-review"
                            if allowTest, ShareReview.temporaryTest(detail) != nil {
                                candidates.append(HubMatch(window:w,row:row,card:card,button:children[5],
                                    op:"write_file",question:string(children[1],"AXValue"),buttonLabel:labels[1],detail:detail))
                            }
                            continue
                        }
                    }
                    guard roles.count == 6, roles[0]=="AXHeading", ["AXButton","AXStaticText"].contains(roles[1]),
                          roles[2]=="AXStaticText", roles.suffix(3).allSatisfy({$0=="AXButton"}) else {continue}
                    let provider=label(children[0])
                    guard ["Antigravity Hub","antigravity-hub"].contains(provider), id(children[1]).isEmpty else{continue}
                    let question=roles[1]=="AXStaticText" ? string(children[1],"AXValue") : label(children[1])
                    let footer=string(children[2],"AXValue")
                    let controls=children.suffix(3)
                    let names=controls.map{String(label($0).prefix(while:{ $0 != "，" && $0 != "," })).trimmingCharacters(in:.whitespacesAndNewlines)}
                    let idsOK=zip(names,controls).allSatisfy{ id($1)=="tab_stop_"+$0 }
                    guard idsOK,let op=HubOnly.validate(provider:provider,question:question,controls:names,waiting:waiting,known:tools),
                          footer.contains("无需再询问") || footer.contains("选择允许 Gemini 在此应用上") || footer.contains("without asking"),
                          controls.allSatisfy(canPress) else {continue}
                    if info {print("current hub permission",op,"prompt",roles[1])}
                    candidates.append(HubMatch(window:w,row:row,card:card,button:children[5],op:op,question:question,buttonLabel:names[2]))
                }
            }
            break
        }
        if panels > 1 { state="multiple-review"; category=""; return nil }
        return candidates.count==1 && panels==1 ? candidates[0] : nil
    }
    func perform(_ first:HubMatch, allowed:()->Bool)->Bool {
        Thread.sleep(forTimeInterval:0.18)
        guard let again=target(),first.same(again),canPress(again.button),id(again.button)=="tab_stop_"+again.buttonLabel, allowed() else{return false}
        if let detail=again.detail {
            guard allowTest, ShareReview.temporaryTest(detail) != nil else{return false}
        }
        let result=AXUIElementPerformAction(again.button,"AXPress" as CFString)
        if info { print("Gemini Hub",again.op,"native permission result",result.rawValue) }
        return result == .success
    }
}
